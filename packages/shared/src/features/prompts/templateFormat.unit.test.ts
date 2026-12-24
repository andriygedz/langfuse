import { describe, expect, it } from "vitest";

import { JinjaTemplateError } from "./jinja/errors";
import {
  extractJinjaPromptVariables,
  getJinjaPromptError,
  parseJinjaVariableInput,
  renderJinjaMessages,
  renderJinjaText,
} from "./templateFormat";

const placeholder = { type: "placeholder", name: "history" };

describe("extractJinjaPromptVariables", () => {
  it("collects the names of all messages once", () => {
    expect(
      extractJinjaPromptVariables([
        { role: "system", content: "{% if tone %}{{ tone }}{% endif %}" },
        placeholder,
        { role: "user", content: '{{ tone }} {{ question|default("?") }}' },
        { role: "user", content: [{ type: "text", text: "{{ ignored }}" }] },
      ]),
    ).toEqual(["tone", "question"]);
  });

  it("reads a text prompt", () => {
    expect(extractJinjaPromptVariables("{{ user.name }}")).toEqual(["user"]);
  });

  it("throws for an invalid template", () => {
    expect(() => extractJinjaPromptVariables("{{ name")).toThrow(
      JinjaTemplateError,
    );
  });
});

describe("getJinjaPromptError", () => {
  it("accepts valid prompts", () => {
    expect(getJinjaPromptError("{{ name }}")).toBeNull();
    expect(
      getJinjaPromptError([placeholder, { role: "user", content: "Hi" }]),
    ).toBeNull();
  });

  it("describes the problem of a text prompt", () => {
    expect(getJinjaPromptError("{{ name|unknown }}")).toBe(
      "Unknown or unsupported filter: unknown",
    );
  });

  it("names the position of the failing chat message", () => {
    expect(
      getJinjaPromptError([
        { role: "system", content: "Hi" },
        placeholder,
        { role: "user", content: "{{ name|unknown }}" },
      ]),
    ).toBe("Message 3: Unknown or unsupported filter: unknown");
  });
});

describe("renderJinjaMessages", () => {
  it("renders authored content and keeps all other fields", () => {
    const messages = [{ id: "1", role: "user", content: "Hi {{ name }}" }];

    expect(renderJinjaMessages(messages, { name: "Ann" })).toEqual([
      { id: "1", role: "user", content: "Hi Ann" },
    ]);
    expect(messages[0].content).toBe("Hi {{ name }}");
  });

  it("never renders placeholder content", () => {
    const messages = [
      { ...placeholder, content: "{{ 7 * 7 }}" },
      { role: "user", content: "{{ history }}" },
    ];

    expect(renderJinjaMessages(messages, { history: "{{ 7 * 7 }}" })).toEqual([
      { ...placeholder, content: "{{ 7 * 7 }}" },
      { role: "user", content: "{{ 7 * 7 }}" },
    ]);
  });

  it("does not share assignments between messages", () => {
    const messages = [
      { role: "system", content: "{% set tone = 'formal' %}{{ tone }}" },
      { role: "user", content: "[{{ tone }}]" },
    ];

    expect(
      renderJinjaMessages(messages, {}).map(({ content }) => content),
    ).toEqual(["formal", "[]"]);
  });

  it("does not enumerate the variables for every message", () => {
    let enumerations = 0;
    const variables = new Proxy<Record<string, unknown>>(
      { name: "Ann" },
      {
        ownKeys: (target) => {
          enumerations++;
          return Reflect.ownKeys(target);
        },
      },
    );
    const messages = Array.from({ length: 3 }, () => ({
      role: "user",
      content: "{{ name }}",
    }));

    expect(renderJinjaMessages(messages, variables)[2].content).toBe("Ann");
    expect(enumerations).toBeLessThanOrEqual(1);
  });

  it("applies one set of limits to all messages", () => {
    const message = {
      role: "user",
      content: "{% for i in range(40000) %}{% endfor %}",
    };

    expect(renderJinjaMessages([message], {})).toHaveLength(1);
    expect(() => renderJinjaMessages([message, message, message], {})).toThrow(
      JinjaTemplateError,
    );
  });
});

describe("source length", () => {
  const content = " ".repeat(400_000);
  const message = { role: "user", content };
  const tooLong = "Prompt is longer than 1,000,000 characters";

  it("is limited for all authored messages together", () => {
    const messages = [message, message, { role: "user", content: "{{ name" }];
    expect(getJinjaPromptError(messages)).not.toBe(tooLong);

    messages.push(message);
    expect(getJinjaPromptError(messages)).toBe(tooLong);
    expect(() => extractJinjaPromptVariables(messages)).toThrow(tooLong);
    expect(() => renderJinjaMessages(messages, {})).toThrow(tooLong);
  });

  it("is limited for a text prompt", () => {
    const template = content.repeat(3);
    expect(getJinjaPromptError(template)).toBe(tooLong);
    expect(() => extractJinjaPromptVariables(template)).toThrow(tooLong);
    expect(() => renderJinjaText(template, {})).toThrow(tooLong);
  });

  it("does not count placeholders", () => {
    const history = { ...placeholder, content: content.repeat(3) };
    expect(getJinjaPromptError([history, message])).toBeNull();
  });
});

describe("renderJinjaText", () => {
  it("renders typed variables", () => {
    expect(
      renderJinjaText("{% if ok %}{{ xs|join(', ') }}{% endif %}", {
        ok: true,
        xs: [1, 2],
      }),
    ).toBe("1, 2");
  });
});

describe("parseJinjaVariableInput", () => {
  it.each<[string, unknown]>([
    [' ["a", 1] ', ["a", 1]],
    ['{"a": null}', { a: null }],
    ["true", true],
    ["false", false],
    ["null", null],
    ["42", 42],
    [" -1.5 ", -1.5],
    ["007", "007"],
    ["1.0", "1.0"],
    ["1e3", "1e3"],
    ["12345678901234567890", "12345678901234567890"],
    ['"quoted"', '"quoted"'],
    ["True", "True"],
    ["[broken", "[broken"],
    [" plain text ", " plain text "],
    ["", ""],
  ])("types %j as %j", (input, expected) => {
    expect(parseJinjaVariableInput(input)).toEqual(expected);
  });
});
