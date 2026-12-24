import { render } from "@testing-library/react";
import { extractVariables } from "@langfuse/shared";
import { renderRichPromptContent } from "@/src/components/ui/PromptReferences";

describe("renderRichPromptContent", () => {
  it("preserves triple-brace prompt variable text in rich prompt rendering", () => {
    const { container } = render(
      <>{renderRichPromptContent("Use {{{placeholder}}} here")}</>,
    );

    expect(container.textContent).toBe("Use {{{placeholder}}} here");
  });

  it("marks filter expressions as invalid only outside of Jinja2 prompts", () => {
    const content = "{{ name | upper }}";
    const langfuse = render(<>{renderRichPromptContent(content)}</>);
    const jinja = render(<>{renderRichPromptContent(content, "jinja2")}</>);

    expect(langfuse.container.querySelector(".text-destructive")).toBeTruthy();
    expect(jinja.container.querySelector(".text-destructive")).toBeNull();
    expect(jinja.container.textContent).toBe(content);
  });

  it("extracts the inner variable from triple-brace prompt variables", () => {
    expect(extractVariables("Use {{{placeholder}}} here")).toEqual([
      "placeholder",
    ]);
  });
});
