import { ChatMessageType } from "../../server/llm/types";
import { JinjaBudget } from "./jinja/budget";
import { fail, JinjaTemplateError } from "./jinja/errors";
import { renderJinja } from "./jinja/evaluate";
import { parseJinja } from "./jinja/parse";
import { extractJinjaVariables } from "./jinja/variables";

const MAX_SOURCE_LENGTH = 1_000_000;

// Placeholders are filled with runtime messages, which are data and not templates.
function isAuthoredMessage(message: unknown): message is { content: string } {
  return (
    typeof message === "object" &&
    message !== null &&
    !("type" in message && message.type === ChatMessageType.Placeholder) &&
    "content" in message &&
    typeof message.content === "string"
  );
}

/** All templates of a prompt. Limits their total length, as parsing has a cost. */
function getTemplates(prompt: unknown): string[] {
  const messages = Array.isArray(prompt) ? prompt : [{ content: prompt }];
  const templates = messages
    .filter(isAuthoredMessage)
    .map(({ content }) => content);
  const length = templates.reduce((sum, { length }) => sum + length, 0);
  if (length > MAX_SOURCE_LENGTH)
    fail("Prompt is longer than 1,000,000 characters");
  return templates;
}

/** Root variable names of a Jinja2 prompt. Throws JinjaTemplateError. */
export function extractJinjaPromptVariables(prompt: unknown): string[] {
  const names = getTemplates(prompt).flatMap((template) =>
    extractJinjaVariables(parseJinja(template)),
  );
  return [...new Set(names)];
}

function getError(run: () => void): string | null {
  try {
    run();
    return null;
  } catch (error) {
    if (error instanceof JinjaTemplateError) return error.message;
    throw error;
  }
}

/** Why a prompt is not a supported Jinja2 template, or null if it is one. */
export function getJinjaPromptError(prompt: unknown): string | null {
  const lengthError = getError(() => getTemplates(prompt));
  if (lengthError !== null) return lengthError;
  if (typeof prompt === "string") return getError(() => parseJinja(prompt));
  if (!Array.isArray(prompt)) return null;
  for (const [index, message] of prompt.entries()) {
    if (!isAuthoredMessage(message)) continue;
    const error = getError(() => parseJinja(message.content));
    if (error !== null) return `Message ${index + 1}: ${error}`;
  }
  return null;
}

/**
 * Renders the authored messages of a chat prompt. Call it before placeholders
 * are expanded: their messages are data and must not be templated.
 */
export function renderJinjaMessages<T extends object>(
  messages: T[],
  variables: Record<string, unknown>,
): T[] {
  getTemplates(messages);
  const budget = new JinjaBudget();
  return messages.map((message) =>
    isAuthoredMessage(message)
      ? {
          ...message,
          content: renderJinja(parseJinja(message.content), variables, budget),
        }
      : message,
  );
}

export function renderJinjaText(
  template: string,
  variables: Record<string, unknown>,
): string {
  getTemplates(template);
  return renderJinja(parseJinja(template), variables, new JinjaBudget());
}

/**
 * Types a value entered as text, so that lists, objects, numbers and booleans
 * work in loops and conditions. Numbers that would not print back unchanged,
 * such as `007` or `1.0`, stay text.
 */
export function parseJinjaVariableInput(value: string): unknown {
  const text = value.trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return value;
  }
  if (typeof parsed === "string") return value;
  if (typeof parsed === "number" && String(parsed) !== text) return value;
  return parsed;
}
