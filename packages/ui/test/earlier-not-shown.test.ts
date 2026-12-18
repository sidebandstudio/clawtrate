// A conversation whose history begins inside a run, the message that started it not read, says so
// in one line (#1670).

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  EARLIER_AT_PX,
  EARLIER_LOADING,
  EARLIER_NOT_SHOWN,
  EarlierNotShown,
  wantsEarlier,
} from "../src/Conversation.tsx";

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

describe("reaching the top of a conversation (#1670)", () => {
  const ready = { status: "ready" as const, hasMore: true };

  it("asks for the page before what is shown once the reader is near the top", () => {
    expect(wantsEarlier(ready, 0)).toBe(true);
    expect(wantsEarlier(ready, EARLIER_AT_PX - 1)).toBe(true);
    expect(wantsEarlier(ready, EARLIER_AT_PX)).toBe(false);
  });

  it("asks nothing of a conversation with nothing before it, one that keeps no more, or one not read", () => {
    expect(wantsEarlier({ ...ready, hasMore: false }, 0)).toBe(false);
    expect(wantsEarlier({ ...ready, earlierLimit: true }, 0)).toBe(false);
    expect(wantsEarlier({ ...ready, startsInRun: true }, 0)).toBe(false);
    expect(wantsEarlier({ ...ready, status: "loading" }, 0)).toBe(false);
    expect(wantsEarlier({ ...ready, status: "error" }, 0)).toBe(false);
  });

  it("says earlier messages are loading while they are, and that they aren't shown once no more is kept", () => {
    const loading = renderToStaticMarkup(
      createElement(EarlierNotShown, { transcript: {}, loading: true }),
    );
    expect(EARLIER_LOADING).toBe("Loading earlier messages…");
    expect(loading).toContain("Loading earlier messages…");
    expect(loading).toContain('role="status"');
    const kept = renderToStaticMarkup(
      createElement(EarlierNotShown, { transcript: { earlierLimit: true }, loading: true }),
    );
    expect(kept).toContain("Earlier messages aren&#x27;t shown here.");
    expect(kept).not.toContain("Loading");
  });
});
