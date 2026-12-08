// The one line for what the engine doesn't answer yet: its client's refusal, told apart by its
// class's name, gives one grey line and no Try again; any other error is the screen's own.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { NOT_AVAILABLE, NotAvailable } from "../../engine-client/src/errors.ts";
import { isNotAvailable, notAvailable } from "../src/NotAvailable.tsx";

describe("the engine's not available line", () => {
  it("is one grey line for the client's NotAvailable, with no Try again", () => {
    const line = notAvailable("The file list", new NotAvailable());
    expect(line).not.toBeNull();
    const html = renderToStaticMarkup(line);
    expect(html).toBe(
      '<p class="not-available" data-testid="not-available">The file list isn&#x27;t available yet.</p>',
    );
    expect(html).not.toContain("Try again");
  });

  it("leaves any other error to the screen", () => {
    expect(notAvailable("The file list", new Error("The gateway did not answer."))).toBeNull();
    expect(notAvailable("The file list", "NotAvailable")).toBeNull();
    expect(notAvailable("The file list", undefined)).toBeNull();
  });

  it("reads the class's name, not the words", () => {
    // The same words under another name are some other error.
    expect(isNotAvailable(new Error(NOT_AVAILABLE))).toBe(false);
    const renamed = new Error("anything");
    renamed.name = "NotAvailable";
    expect(isNotAvailable(renamed)).toBe(true);
  });
});
