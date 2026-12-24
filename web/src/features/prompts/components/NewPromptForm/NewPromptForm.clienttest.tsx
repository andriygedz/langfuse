import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ChatMessageRole, ChatMessageType, PromptType } from "@langfuse/shared";

import { setWindowState } from "@/src/features/playground/page/storage/windowStorage";
import { NewPromptForm } from "./NewPromptForm";

vi.stubGlobal(
  "ResizeObserver",
  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

Element.prototype.scrollIntoView = () => {};

// jsdom has no layout, which CodeMirror measures.
Range.prototype.getClientRects = () => [] as unknown as DOMRectList;

vi.mock("next/router", () => ({
  default: { push: vi.fn() },
  useRouter: () => ({ query: {} }),
}));
vi.mock("use-query-params", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useQueryParam: (name: string) => [
    name === "loadPlaygroundCache" ? "true" : undefined,
    vi.fn(),
  ],
}));
vi.mock("@/src/features/posthog-analytics/usePostHogClientCapture", () => ({
  usePostHogClientCapture: () => vi.fn(),
}));
vi.mock("@/src/hooks/useProjectIdFromURL", () => ({
  default: () => "project-1",
}));
vi.mock("@/src/utils/api", () => ({
  reportTrpcErrorWithoutToast: vi.fn(),
  reportNonTrpcError: vi.fn(),
  api: {
    useUtils: () => ({}),
    prompts: {
      create: { useMutation: () => ({ mutateAsync: vi.fn() }) },
      filterOptions: { useQuery: () => ({ data: undefined }) },
      getPromptLinkOptions: {
        useQuery: () => ({
          data: ["jinja2", "langfuse"].map((templateFormat) => ({
            name: `${templateFormat}-prompt`,
            templateFormat,
            versions: [1],
            labels: ["latest"],
          })),
        }),
      },
    },
  },
}));

const cachedMessage = {
  type: ChatMessageType.System as const,
  role: ChatMessageRole.System as const,
  content: "{% for item in items %}{{ item }}{% endfor %}",
};

describe("NewPromptForm template format", () => {
  beforeEach(() => {
    sessionStorage.clear();
    setWindowState("", {
      messages: [
        cachedMessage,
        {
          type: ChatMessageType.ToolResult,
          role: ChatMessageRole.Tool,
          content: "{{ secret }}",
          toolCallId: "call-1",
        },
      ],
      templateFormat: "jinja2",
    });
  });

  it("takes the format and variables from the Playground", async () => {
    render(<NewPromptForm />);

    const select = screen.getByLabelText("Template format");
    await waitFor(() => expect(select).toHaveTextContent("Jinja2"));
    expect(select).toBeEnabled();
    const variablesLabel = await screen.findByText(
      "The following variables are available:",
    );
    expect(variablesLabel.nextElementSibling).toHaveTextContent(/^items$/);
  });

  it("offers only references of the selected format", async () => {
    render(<NewPromptForm />);
    await waitFor(() =>
      expect(screen.getByLabelText("Template format")).toHaveTextContent(
        "Jinja2",
      ),
    );

    fireEvent.click(screen.getByText("Add prompt reference"));
    fireEvent.keyDown(await screen.findByLabelText("Prompt name"), {
      key: "Enter",
    });

    expect(
      await screen.findByRole("option", { name: "jinja2-prompt" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "langfuse-prompt" }),
    ).not.toBeInTheDocument();
  });

  it("shows a chat template error on blur and drops it when the format changes", async () => {
    setWindowState("", {
      messages: [{ ...cachedMessage, content: "Hi {% if a %}" }],
      templateFormat: "jinja2",
    });
    const { container } = render(<NewPromptForm />);
    const select = screen.getByLabelText("Template format");
    await waitFor(() => expect(select).toHaveTextContent("Jinja2"));
    const editor = await waitFor(() => {
      const content = container.querySelector(".cm-content");
      expect(content).toHaveTextContent("Hi {% if a %}");
      return content!;
    });

    fireEvent.blur(editor);
    expect(await screen.findByText(/^Message 1: /)).toBeInTheDocument();

    fireEvent.keyDown(select, { key: "Enter" });
    fireEvent.click(
      await screen.findByRole("option", { name: "Langfuse variables" }),
    );

    await waitFor(() =>
      expect(screen.queryByText(/^Message 1: /)).not.toBeInTheDocument(),
    );
  });

  it("locks the format for new versions", () => {
    render(
      <NewPromptForm
        initialPrompt={{
          id: "prompt-1",
          name: "prompt",
          version: 1,
          createdAt: new Date(),
          updatedAt: new Date(),
          createdBy: "user",
          isActive: null,
          type: PromptType.Chat,
          tags: [],
          labels: [],
          prompt: [cachedMessage],
          config: {},
          projectId: "project-1",
          commitMessage: null,
          templateFormat: "jinja2",
        }}
      />,
    );

    expect(screen.getByLabelText("Template format")).toBeDisabled();
  });
});
