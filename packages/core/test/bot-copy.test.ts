// Duplicating a bot (bot-copy.ts) against a gateway shaped as OpenClaw 2026.10.6
// and 2026.11.12 answer it (both the same here, by a run on each): `agents.create`
// makes the id from the name and refuses a taken one; `config.patch` merges and
// replaces the paths it is told to, held to `baseHash`; `agents.files.set` is held
// to `expectedHash` or `expectedMissing`; a new workspace has OpenClaw's
// first-run BOOTSTRAP.md. Bots, models and texts are made up.
import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
const STAMP = { gatewayId: "gateway-a", target: 1, connectedAt: 5 };

const JOB = "Plans the garden and keeps its notes.";

describe("F-048 the bridge's commands", () => {
  it("F-048 a copy names only what can be ticked, and a plan only the rows there are", () => {
    expect(() =>
      parseBridgeCommand({
        type: "duplicateBot",
        botId: "pip",
        stamp: STAMP,
        name: "x",
        copy: ["memory"],
      }),
    ).toThrow(/invalid copy/);
    expect(
      parseBridgeCommand({
        type: "duplicateBot",
        botId: "pip",
        stamp: STAMP,
        name: "x",
        copy: ["model", "model"],
        account: null,
        job: JOB,
      }),
    ).toEqual({
      type: "duplicateBot",
      botId: "pip",
      stamp: STAMP,
      name: "x",
      copy: ["model"],
      account: null,
      job: JOB,
    });
    // A copy always says what it is for.
    expect(() =>
      parseBridgeCommand({ type: "duplicateBot", botId: "pip", stamp: STAMP, name: "x", copy: [] }),
    ).toThrow(/invalid job/);
    const row = {
      key: "made",
      status: "written",
      requested: "x",
      start: null,
      observed: null,
      want: "listed",
      from: null,
    };
    expect(() =>
      parseBridgeCommand({
        type: "checkBotCopy",
        plan: { stamp: STAMP, sourceId: "pip", botId: "x", name: "x", rows: [row, row] },
      }),
    ).toThrow(/invalid rows/);
  });
});
