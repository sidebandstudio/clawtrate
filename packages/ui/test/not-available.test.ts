// The one line for what the engine doesn't answer yet: its client's refusal, by its class's name or
// by its fixed sentence as the desktop's IPC and the web host deliver it, gives one grey line and no
// Try again; any other error is the screen's own.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FOREIGN_ANSWER, ForeignAnswerError } from "../src/at-menu.ts";
import { MenuFailed } from "../src/Composer.tsx";
import { ENGINE_NOT_AVAILABLE, isNotAvailable, notAvailable } from "../src/NotAvailable.tsx";
import { modelForm } from "../src/TaskModel.tsx";

/** The client's refusal as it is thrown: its own class's name and its sentence. */
function refusal(): Error {
  const error = new Error(ENGINE_NOT_AVAILABLE);
  error.name = "NotAvailable";
  return error;
}

const LINE =
  '<p class="not-available" data-testid="not-available">The file list isn&#x27;t available yet.</p>';

describe("the engine's not available line", () => {
  it("is one grey line for the client's NotAvailable, with no Try again", () => {
    const html = renderToStaticMarkup(notAvailable("The file list", refusal()));
    expect(html).toBe(LINE);
    expect(html).not.toContain("Try again");
  });

  it("is the same line for the refusal as the desktop's IPC delivers it", () => {
    // A plain Error, its class's name gone, the sentence after Electron's own words.
    const delivered = new Error(
      `Error invoking remote method 'clawtrate:command': NotAvailable: ${ENGINE_NOT_AVAILABLE}`,
    );
    expect(renderToStaticMarkup(notAvailable("The file list", delivered))).toBe(LINE);
    // The web host's socket gives the sentence alone.
    expect(isNotAvailable(new Error(ENGINE_NOT_AVAILABLE))).toBe(true);
  });

  it("leaves any other error to the screen", () => {
    expect(notAvailable("The file list", new Error("The gateway did not answer."))).toBeNull();
    expect(
      notAvailable(
        "The file list",
        new Error("Error invoking remote method 'clawtrate:command': Error: Not connected"),
      ),
    ).toBeNull();
    expect(notAvailable("The file list", ENGINE_NOT_AVAILABLE)).toBeNull();
    expect(notAvailable("The file list", undefined)).toBeNull();
  });
});

describe("the screens that use it", () => {
  it("tells screen readers of the composer menu's line, as its own error did", () => {
    const unavailable = renderToStaticMarkup(
      createElement(MenuFailed, { error: ENGINE_NOT_AVAILABLE, failure: refusal() }),
    );
    expect(unavailable).toBe(
      '<p class="composer-menu-note" role="alert">This menu isn&#x27;t available yet.</p>',
    );
    const other = renderToStaticMarkup(
      createElement(MenuFailed, { error: "No answer.", failure: new Error("No answer.") }),
    );
    expect(other).toContain('role="alert"');
    expect(other).not.toContain("available yet");
  });

  it("the composer menu says a backend's reason as before, and only that it couldn't load for an answer of another engine", () => {
    // A genuine failure keeps its reason, word for word.
    expect(
      renderToStaticMarkup(
        createElement(MenuFailed, { error: "No answer.", failure: new Error("No answer.") }),
      ),
    ).toBe(
      '<p class="composer-menu-note" role="alert">Couldn&#x27;t load the list: No answer.</p>',
    );
    // An answer of another engine: the plain line, its reason never shown.
    const foreign = new ForeignAnswerError();
    expect(foreign.message).toBe(FOREIGN_ANSWER);
    expect(
      renderToStaticMarkup(createElement(MenuFailed, { error: foreign.message, failure: foreign })),
    ).toBe('<p class="composer-menu-note" role="alert">Couldn&#x27;t load the list.</p>');
  });

  it("keeps a task's model and effort as facts when its models aren't listed", () => {
    expect(modelForm(true, { status: "error", failure: refusal() })).toBe("unavailable");
    expect(modelForm(true, { status: "error", failure: new Error("No answer.") })).toBe("selects");
    expect(modelForm(true, { status: "ready" })).toBe("selects");
    expect(modelForm(false, { status: "error", failure: refusal() })).toBe("facts");
  });
});
