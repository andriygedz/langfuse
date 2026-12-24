import {
  type ChatMessage,
  ChatMessageType,
  type PlaceholderMessage,
} from "@langfuse/shared";

type PlaygroundMessage = ChatMessage | PlaceholderMessage;
type LiteralMark = { isLiteral: true };

/** Marks model output, so that the mark survives edits, role changes and reloads. */
export const markLiteral = <T extends PlaygroundMessage>(
  message: T,
): T & LiteralMark => ({ ...message, isLiteral: true });

export const hasLiteralMark = (message: PlaygroundMessage): boolean =>
  "isLiteral" in message && message.isLiteral === true;

export const withoutLiteralMark = <T extends PlaygroundMessage>(
  message: T,
): T => {
  const { isLiteral: _isLiteral, ...rest }: T & Partial<LiteralMark> = message;
  return rest as T;
};

/** Literal messages are data and not templates, although they may contain tags. */
export const isLiteralMessage = (message: PlaygroundMessage): boolean =>
  message.type === ChatMessageType.ToolResult ||
  message.type === ChatMessageType.AssistantToolCall ||
  hasLiteralMark(message);

// Jinja2 drops one newline at the end of a template, but not one before a closing tag.
// A raw block ends at the first endraw tag, so one in the text needs its own expression.
const escapeJinja = (text: string): string =>
  /\{[{%#]|[\r\n]$/.test(text)
    ? `{% raw %}${text.replace(/\{(?=%[-+]?\s*endraw)/g, "{% endraw %}{{ '{' }}{% raw %}")}{% endraw %}`
    : text;

/**
 * A saved prompt keeps only role and content, and every message in it is a
 * template. Escaping makes literal messages render back to their exact text.
 */
export const escapeLiteralMessages = (
  messages: PlaygroundMessage[],
): PlaygroundMessage[] =>
  messages.map((message) =>
    "content" in message &&
    typeof message.content === "string" &&
    isLiteralMessage(message)
      ? { ...message, content: escapeJinja(message.content) }
      : message,
  );
