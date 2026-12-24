import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Prompt, PromptType } from "@langfuse/shared";

import { getWindowState } from "../storage/windowStorage";
import { useJumpToPlayground } from "./JumpToPlaygroundDropdownMenuController";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/router", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/src/features/posthog-analytics/usePostHogClientCapture", () => ({
  usePostHogClientCapture: () => vi.fn(),
}));
vi.mock("@/src/hooks/useProjectIdFromURL", () => ({
  default: () => "project-1",
}));
vi.mock("@/src/utils/api", () => ({
  api: {
    llmApiKey: { effective: { useQuery: () => ({ data: undefined }) } },
  },
}));

const prompt: Prompt = {
  id: "prompt-1",
  name: "prompt",
  version: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
  createdBy: "user",
  isActive: null,
  type: PromptType.Text,
  tags: [],
  labels: [],
  prompt: "",
  config: {},
  projectId: "project-1",
  commitMessage: null,
  templateFormat: "jinja2",
};

describe("useJumpToPlayground", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.clearAllMocks();
  });

  it.each([
    { type: PromptType.Text, resolvedPrompt: "{{ a }}" },
    {
      type: PromptType.Chat,
      resolvedPrompt: [{ role: "user", content: "{{ a }}" }],
    },
  ])("carries the template format of a $type prompt", async (content) => {
    const { result } = renderHook(() =>
      useJumpToPlayground({
        source: "prompt",
        prompt: { ...prompt, ...content },
        analyticsEventName: "prompt_detail:test_in_playground_button_click",
      }),
    );

    act(() => result.current.handlePlaygroundAction("fresh"));
    await waitFor(() => expect(push).toHaveBeenCalled());

    expect(getWindowState("playground-prompt-prompt-1")?.templateFormat).toBe(
      "jinja2",
    );
  });
});
