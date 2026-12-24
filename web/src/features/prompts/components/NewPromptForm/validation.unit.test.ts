import { describe, expect, it } from "vitest";
import { PromptType } from "@langfuse/shared";

import { NewPromptFormSchema } from "./validation";

const values = {
  name: "prompt",
  isActive: false,
  config: "{}",
  type: PromptType.Text,
  textPrompt: "",
  chatPrompt: [],
  templateFormat: "jinja2",
};

describe("NewPromptFormSchema", () => {
  it("reports a Jinja2 syntax error on the field of the active prompt type", () => {
    const text = NewPromptFormSchema.safeParse({
      ...values,
      textPrompt: "{% if a %}",
    });
    const chat = NewPromptFormSchema.safeParse({
      ...values,
      type: PromptType.Chat,
      chatPrompt: [
        { role: "system", content: "{{ a | upper }}" },
        { role: "user", content: "{{ a" },
      ],
    });

    expect(text.error?.issues.map(({ path }) => path)).toEqual([
      ["textPrompt"],
    ]);
    expect(chat.error?.issues).toEqual([
      expect.objectContaining({
        path: ["chatPrompt"],
        message: expect.stringMatching(/^Message 2: /),
      }),
    ]);
  });

  it("does not parse Langfuse prompts as Jinja2", () => {
    const result = NewPromptFormSchema.safeParse({
      ...values,
      templateFormat: "langfuse",
      textPrompt: "{% if a %}",
    });

    expect(result.success).toBe(true);
  });
});
