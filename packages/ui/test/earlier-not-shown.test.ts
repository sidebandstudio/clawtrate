// A conversation whose history begins inside a run, the message that started it not read, says so
// in one line (#1670).

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EARLIER_NOT_SHOWN, EarlierNotShown } from "../src/Conversation.tsx";

describe("the line over history that begins inside a run (#1670)", () => {
  it("says earlier messages aren't shown, in those words", () => {
    const html = renderToStaticMarkup(
      createElement(EarlierNotShown, { transcript: { startsInRun: true } }),
    );
    expect(EARLIER_NOT_SHOWN).toBe("Earlier messages aren't shown here.");
    expect(html).toContain("Earlier messages aren&#x27;t shown here.");
    expect(html).toContain('data-testid="earlier-not-shown"');
  });

  it("says nothing over history that begins where a run starts", () => {
    expect(renderToStaticMarkup(createElement(EarlierNotShown, { transcript: {} }))).toBe("");
  });
});
