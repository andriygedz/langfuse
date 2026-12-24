import { describe, expect, it, vi } from "vitest";
import { LLMAdapter, type PromptContent } from "@langfuse/shared";
import { compileLangfuseMediaMessages } from "@langfuse/shared/src/server";
import { parseDatasetItemInput, replaceVariablesInPrompt } from "./utils";

const imageRef =
  "@@@langfuseMedia:type=image/jpeg|id=experiment-image|source=base64@@@";

describe("prompt experiment multimodal messages", () => {
  it("interpolates a dataset media reference and compiles it for provider egress", async () => {
    const originalMessages = replaceVariablesInPrompt(
      [{ role: "user", content: "Inspect {{image}}" }] as PromptContent,
      { image: imageRef },
      ["image"],
    );
    const resolveMedia = vi.fn().mockResolvedValue({
      url: "https://signed.example/experiment-image?signature=secret",
      mediaType: "image/jpeg",
    });

    const { providerMessages, traceMessages } =
      await compileLangfuseMediaMessages({
        projectId: "project-1",
        messages: originalMessages,
        adapter: LLMAdapter.OpenAI,
        transport: "url",
        resolveMedia,
      });

    expect(originalMessages[0].content).toBe(`Inspect ${imageRef}`);
    expect(providerMessages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Inspect " },
          {
            type: "file",
            data: new URL(
              "https://signed.example/experiment-image?signature=secret",
            ),
            mediaType: "image/jpeg",
          },
        ],
      },
    ]);
    expect(traceMessages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Inspect " },
          {
            type: "file",
            data: imageRef,
            mediaType: "image/jpeg",
          },
        ],
      },
    ]);
    expect(resolveMedia).toHaveBeenCalledWith({
      projectId: "project-1",
      mediaId: "experiment-image",
      mediaType: "image/jpeg",
    });
  });
});

describe("jinja2 prompt experiment messages", () => {
  it("renders loops and conditions on the original JSON values", () => {
    const variables = ["docs", "verbose", "count"];
    const input = parseDatasetItemInput(
      {
        docs: [{ title: "A" }, { title: "B" }],
        verbose: false,
        count: 0,
        unused: "x",
      },
      variables,
      "jinja2",
    );

    const [message] = replaceVariablesInPrompt(
      "{% for doc in docs %}{{ doc.title }};{% endfor %}{% if verbose %}long{% else %}short{% endif %} {{ count + 1 }}",
      input,
      variables,
      [],
      "jinja2",
    );

    expect(message.content).toBe("A;B;short 1");
  });

  it("renders messages that contain only statements", () => {
    const [message] = replaceVariablesInPrompt(
      [{ role: "user", content: "{% if verbose %}long{% endif %}" }],
      { verbose: true },
      ["verbose"],
      [],
      "jinja2",
    );

    expect(message.content).toBe("long");
  });

  it("does not template placeholder messages", () => {
    const messages = replaceVariablesInPrompt(
      [
        { role: "system", content: "Hello {{ name | upper }}" },
        { type: "placeholder", name: "history" },
      ] as PromptContent,
      { name: "Ada", history: [{ role: "user", content: "{{ 7 * 7 }}" }] },
      ["name", "history"],
      ["history"],
      "jinja2",
    );

    expect(messages.map(({ content }) => content)).toEqual([
      "Hello ADA",
      "{{ 7 * 7 }}",
    ]);
  });
});
