import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PopoverTrigger } from "@/src/components/ui/popover";
import { LayerProvider } from "@/src/context/LayerContext/LayerContext";
import { getWindowState } from "../storage/windowStorage";
import { SaveToPromptButton } from "./SaveToPromptButton";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.stubGlobal(
  "ResizeObserver",
  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
Element.prototype.scrollIntoView = () => {};

vi.mock("next/router", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/src/features/posthog-analytics/usePostHogClientCapture", () => ({
  usePostHogClientCapture: () => vi.fn(),
}));
vi.mock("@/src/hooks/useProjectIdFromURL", () => ({
  default: () => "project-1",
}));
vi.mock("@/src/utils/api", () => ({
  api: {
    prompts: {
      allNames: {
        useQuery: () => ({
          data: [
            { id: "prompt-1", name: "existing", templateFormat: "jinja2" },
            { id: "prompt-2", name: "other", templateFormat: "langfuse" },
          ],
        }),
      },
    },
  },
}));
vi.mock("../context/PlaygroundProvider", () => ({
  usePlaygroundContext: () => ({
    modelParams: {},
    messages: [],
    output: "",
    promptVariables: [],
    templateFormat: "jinja2",
  }),
}));

describe("SaveToPromptButton", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.clearAllMocks();
    render(
      <LayerProvider>
        <SaveToPromptButton>
          <PopoverTrigger>Save</PopoverTrigger>
        </SaveToPromptButton>
      </LayerProvider>,
    );
    fireEvent.click(screen.getByText("Save"));
  });

  it("hands the template format to a new prompt", async () => {
    fireEvent.click(await screen.findByText("Save as new prompt"));

    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(getWindowState("")?.templateFormat).toBe("jinja2");
  });

  it("offers only prompts of the same template format", async () => {
    expect(await screen.findByText("existing")).toBeInTheDocument();
    expect(screen.queryByText("other")).not.toBeInTheDocument();
  });

  it("hands the template format to a new prompt version", async () => {
    fireEvent.click(await screen.findByText("existing"));
    fireEvent.click(screen.getByText("Save as new prompt version"));

    await waitFor(() => expect(push).toHaveBeenCalled());
    expect(getWindowState("")?.templateFormat).toBe("jinja2");
  });
});
