// What a complete read with nothing for this chat does to what Repeat this brief already knew of
// the chat's routine: only that bot's observation, remembered before the read started, goes.

import { describe, expect, it } from "vitest";
import { afterAbsence } from "../src/brief/Repeat.tsx";

const known = { botId: "marlow", at: 3, id: "routine-b" };

describe("afterAbsence", () => {
  it("forgets what that bot's earlier reads showed, after a complete read", () => {
    expect(afterAbsence(known, { botId: "marlow", from: 3, omitted: 0 })).toBeNull();
    expect(afterAbsence(known, { botId: "marlow", from: 7, omitted: 0 })).toBeNull();
  });

  it("keeps it after a partial read", () => {
    expect(afterAbsence(known, { botId: "marlow", from: 3, omitted: 1 })).toBe(known);
  });

  it("keeps it after another bot's read", () => {
    expect(afterAbsence(known, { botId: "otto", from: 3, omitted: 0 })).toBe(known);
  });

  it("keeps a write remembered after the read started", () => {
    expect(afterAbsence(known, { botId: "marlow", from: 2, omitted: 0 })).toBe(known);
  });

  it("has nothing to forget when nothing is known", () => {
    expect(afterAbsence(null, { botId: "marlow", from: 0, omitted: 0 })).toBeNull();
  });
});
