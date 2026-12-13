// The words of Settings, Machines (controls.md section 15): a machine's state
// as last seen, and an approvals file's levels as stored.
import { describe, expect, it } from "vitest";
import type { NodeFacts } from "@clawtrate/core";
import { levelsWords, nodeState } from "../src/machines/words.ts";

const node: NodeFacts = {
  id: "node-media-box",
  name: "media-box",
  connected: false,
  // Local times, so the words are the same in any time zone.
  lastSeenAt: new Date(2026, 10, 16, 17, 12).getTime(),
  lastSeenReason: "connect",
  approved: true,
  approvalsCommands: true,
  listsRun: false,
  paired: true,
};

describe("the machines' words", () => {
  it("F-157: a machine not connected says when it was last seen, with the gateway's reason", () => {
    expect(nodeState(node, new Date(2026, 10, 16, 17, 40).getTime())).toMatch(
      /^Not connected · Last seen Today 5:12\sPM \(connect\)$/,
    );
    expect(nodeState({ ...node, connected: true }, 0)).toBe("Connected");
  });

  it("F-156: a file's levels are a choice by name only when exactly that pair, and otherwise the pair as stored", () => {
    expect(levelsWords({ security: "allowlist", ask: "always" })).toBe("Ask every time");
    expect(levelsWords({ security: "full", ask: "always" })).toBe("security full, ask always");
    expect(levelsWords({ security: "deny", ask: "always" })).toBe("security deny, ask always");
    expect(levelsWords({ security: null, ask: "always" })).toBe("security not set, ask always");
    expect(levelsWords({ security: null, ask: null })).toBe("No levels set");
  });
});
