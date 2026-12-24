import React from "react";
import { act, fireEvent, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatMessageRole, ChatMessageType, LLMAdapter } from "@langfuse/shared";

import { GenerationOutput } from "../components/GenerationOutput";
import { type PlaygroundCache } from "../types";
import { PlaygroundProvider, usePlaygroundContext } from "./PlaygroundProvider";

const { mockCapture, mockCache, mockSetModelParams } = vi.hoisted(() => ({
  mockCapture: vi.fn(),
  mockSetModelParams: vi.fn(),
  mockCache: {
    current: null as PlaygroundCache,
    set: vi.fn<(cache: PlaygroundCache) => void>(),
  },
}));

vi.mock("@/src/features/posthog-analytics/usePostHogClientCapture", () => ({
  usePostHogClientCapture: () => mockCapture,
}));

vi.mock("@/src/hooks/useProjectIdFromURL", () => ({
  default: () => "project-1",
}));

vi.mock(
  "@/src/components/ChatMessages/messageSearch/MessageSearchProvider",
  () => ({
    useSyncMessageSearchMessages: vi.fn(),
  }),
);

vi.mock("../hooks/usePlaygroundCache", () => ({
  default: () => ({
    playgroundCache: mockCache.current,
    setPlaygroundCache: mockCache.set,
  }),
}));

vi.mock("../hooks/useModelParams", () => ({
  useModelParams: () => ({
    modelParams: {
      provider: { value: "openai", enabled: true },
      adapter: { value: LLMAdapter.OpenAI, enabled: true },
      model: { value: "gpt-4.1", enabled: true },
      temperature: { value: 0, enabled: false },
      maxTemperature: { value: 2, enabled: false },
      max_tokens: { value: 4096, enabled: false },
      top_p: { value: 1, enabled: false },
      maxReasoningTokens: { value: 0, enabled: false },
      providerOptions: { value: {}, enabled: false },
    },
    setModelParams: mockSetModelParams,
    availableProviders: ["openai"],
    availableModels: ["gpt-4.1"],
    updateModelParamValue: vi.fn(),
    setModelParamEnabled: vi.fn(),
    providerModelCombinations: ["openai: gpt-4.1"],
  }),
}));

const createWrapper = (windowId: string) => {
  const Wrapper = ({ children }: { children: React.ReactNode }) => (
    <PlaygroundProvider windowId={windowId}>{children}</PlaygroundProvider>
  );
  return Wrapper;
};

describe("PlaygroundProvider inline run errors", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("stores provider errors per window and clears them on retry", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ message: "Incorrect API key provided" }),
          {
            status: 401,
            headers: { "Content-Type": "application/json" },
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ content: "Hello back" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    globalThis.fetch = fetchMock;

    const { result: windowA } = renderHook(() => usePlaygroundContext(), {
      wrapper: createWrapper("window-a"),
    });
    const { result: windowB } = renderHook(() => usePlaygroundContext(), {
      wrapper: createWrapper("window-b"),
    });

    expect(windowA.current.hasContent).toBe(false);

    act(() => {
      windowA.current.setMessages([
        {
          id: "msg-1",
          type: ChatMessageType.User,
          role: ChatMessageRole.User,
          content: "Say hello",
        },
      ]);
    });

    expect(windowA.current.hasContent).toBe(true);
    expect(windowB.current.hasContent).toBe(false);

    await act(async () => {
      await windowA.current.handleSubmit(false);
    });

    expect(windowA.current.outputError).toBe("Incorrect API key provided");
    expect(windowB.current.outputError).toBeNull();
    expect(mockCapture).toHaveBeenCalledTimes(1);
    expect(mockCapture).toHaveBeenCalledWith("playground:run_failed", {
      errorOrigin: "backend",
      errorCategory: "permission",
      httpStatus: 401,
      modelAdapter: LLMAdapter.OpenAI,
      isStreaming: false,
      toolCount: 0,
      isStructuredOutput: false,
    });

    await act(async () => {
      await windowA.current.handleSubmit(false);
    });

    expect(windowA.current.outputError).toBeNull();
    expect(windowA.current.output).toBe("Hello back");
  });

  it("shows an inline error when a streamed run finishes with an empty body", async () => {
    const encoder = new TextEncoder();
    const createStreamResponse = (chunks: string[]) =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (const chunk of chunks) {
              controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        },
      );

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(createStreamResponse([]))
      .mockResolvedValueOnce(createStreamResponse(["Streamed ", "reply"]));
    globalThis.fetch = fetchMock;

    const { result } = renderHook(() => usePlaygroundContext(), {
      wrapper: createWrapper("window-stream"),
    });

    act(() => {
      result.current.setMessages([
        {
          id: "msg-1",
          type: ChatMessageType.User,
          role: ChatMessageRole.User,
          content: "Say hello",
        },
      ]);
    });

    await act(async () => {
      await result.current.handleSubmit(true);
    });

    expect(result.current.outputError).toBe(
      "The model returned no output. Check the model settings, API key, or token limit, then retry.",
    );
    expect(mockCapture).toHaveBeenCalledTimes(1);
    expect(mockCapture).toHaveBeenCalledWith("playground:run_failed", {
      errorOrigin: "backend",
      errorCategory: "empty_stream",
      modelAdapter: LLMAdapter.OpenAI,
      isStreaming: true,
      toolCount: 0,
      isStructuredOutput: false,
    });

    await act(async () => {
      await result.current.handleSubmit(true);
    });

    expect(result.current.outputError).toBeNull();
    expect(result.current.output).toBe("Streamed reply");
  });
});

describe("PlaygroundProvider Jinja2 prompts", () => {
  const originalFetch = globalThis.fetch;

  const renderPlayground = (cache: PlaygroundCache) => {
    mockCache.current = cache;
    return renderHook(() => usePlaygroundContext(), {
      wrapper: createWrapper("window-jinja"),
    }).result;
  };

  const userMessage = (content: string) => ({
    id: "msg-1",
    type: ChatMessageType.User as const,
    role: ChatMessageRole.User as const,
    content,
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    mockCache.current = null;
  });

  it("renders authored messages with typed values and leaves placeholder messages as text", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ content: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock;

    const result = renderPlayground({
      messages: [
        userMessage(
          "{% for item in items %}[{{ item }}]{% endfor %} {{ tone | default('neutral') }}",
        ),
        { type: ChatMessageType.Placeholder, name: "history" },
      ],
      messagePlaceholders: [
        {
          name: "history",
          value: [userMessage("{{ 7 * 7 }} {{literal}}")],
          isUsed: true,
        },
      ],
      templateFormat: "jinja2",
    });

    act(() => {
      result.current.updatePromptVariableValue("items", '["a", "b"]');
    });
    await act(async () => {
      await result.current.handleSubmit(false);
    });

    expect(result.current.outputError).toBeNull();
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(
      body.messages.map((message: { content: string }) => message.content),
    ).toEqual(["[a][b] neutral", "{{ 7 * 7 }} {{literal}}"]);
  });

  it("sends tool results and added model output as text", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ content: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock;
    mockCache.current = {
      messages: [
        userMessage("{{ topic }}"),
        {
          type: ChatMessageType.ToolResult,
          role: ChatMessageRole.Tool,
          content: "{{ 7 * 7 }}",
          toolCallId: "call-1",
        },
      ],
      output: "Use ${{ secrets.TOKEN }} {% if x %}",
      templateFormat: "jinja2",
    };
    const { result } = renderHook(() => usePlaygroundContext(), {
      wrapper: ({ children }) => (
        <PlaygroundProvider windowId="window-literal">
          <GenerationOutput />
          {children}
        </PlaygroundProvider>
      ),
    });

    fireEvent.click(screen.getByTitle("Add as assistant message"));
    const reply = result.current.messages.at(-1)!;
    act(() => {
      result.current.updateMessage(
        ChatMessageType.AssistantText,
        reply.id,
        "content",
        "Edited ${{ secrets.TOKEN }} {% if x %}",
      );
    });
    act(() => {
      result.current.replaceMessage(reply.id, {
        type: ChatMessageType.User,
        role: ChatMessageRole.User,
        content: "Edited ${{ secrets.TOKEN }} {% if x %}",
      });
    });

    expect(result.current.promptVariables.map(({ name }) => name)).toEqual([
      "topic",
    ]);
    expect(mockCache.set.mock.lastCall?.[0]?.messages.at(-1)).toMatchObject({
      isLiteral: true,
    });

    act(() => {
      result.current.updatePromptVariableValue("topic", "CI");
    });
    await act(async () => {
      await result.current.handleSubmit(false);
    });

    expect(result.current.outputError).toBeNull();
    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.messages).toEqual([
      expect.objectContaining({ content: "CI" }),
      expect.objectContaining({ content: "{{ 7 * 7 }}" }),
      {
        id: reply.id,
        type: ChatMessageType.User,
        role: ChatMessageRole.User,
        content: "Edited ${{ secrets.TOKEN }} {% if x %}",
      },
    ]);
  });

  it("keeps the format in every cache write", async () => {
    globalThis.fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ content: "ok" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const result = renderPlayground({
      messages: [userMessage("Hi")],
      templateFormat: "jinja2",
    });

    await act(async () => {
      await result.current.handleSubmit(false);
    });

    const formats = mockCache.set.mock.calls.map(
      ([cache]) => cache?.templateFormat,
    );
    expect(formats.length).toBeGreaterThan(1);
    expect(new Set(formats)).toEqual(new Set(["jinja2"]));
  });

  it("keeps variable values while a tag is half-typed and reports the syntax error on run", async () => {
    const result = renderPlayground({
      messages: [userMessage("{{ user.name }}")],
      templateFormat: "jinja2",
    });
    act(() => {
      result.current.updatePromptVariableValue("user", '{"name": "Ada"}');
    });

    act(() => {
      result.current.setMessages([userMessage("{{ user.name }} {% if")]);
    });

    expect(result.current.promptVariables).toEqual([
      { name: "user", value: '{"name": "Ada"}', isUsed: true },
    ]);

    await act(async () => {
      await result.current.handleSubmit(false);
    });

    expect(result.current.outputError).toContain(
      "Couldn't render the Jinja2 template",
    );
    expect(mockCapture).toHaveBeenCalledWith(
      "playground:run_failed",
      expect.objectContaining({ errorCategory: "user_input" }),
    );
  });
});
