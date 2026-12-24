import { describe, expect, it } from "vitest";
import {
  ChatMessageRole,
  ChatMessageType,
  renderJinjaMessages,
} from "@langfuse/shared";

import { escapeLiteralMessages, markLiteral } from "./literalMessages";

describe("escapeLiteralMessages", () => {
  it.each([
    "no tags",
    "no tags\n",
    "no tags\n\n",
    "\n",
    "Use ${{ secrets.TOKEN }} here\n",
    "{% if x %} {# note #} {{{{ a }}}}",
    `{% raw %}{{ "a\\n" }}{% endraw %} and {%- endraw -%}{{ b }}`,
  ])("makes a saved reply render back to its exact text: %s", (content) => {
    const reply = markLiteral({
      type: ChatMessageType.AssistantText,
      role: ChatMessageRole.Assistant,
      content,
    });

    const saved = escapeLiteralMessages([reply]);

    expect(renderJinjaMessages(saved, {})).toEqual([reply]);
  });

  it("leaves authored messages as templates", () => {
    const messages = [
      {
        type: ChatMessageType.AssistantText as const,
        role: ChatMessageRole.Assistant as const,
        content: "{{ example }}",
      },
      { type: ChatMessageType.Placeholder as const, name: "history" },
    ];

    expect(escapeLiteralMessages(messages)).toEqual(messages);
  });
});
