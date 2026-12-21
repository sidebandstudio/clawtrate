// Check-ins read from the config by OpenClaw 2026.10.6's rules (docs/decisions.md, "Check-ins"):
// who checks in, each bot's cadence, and the patch a save writes.

import { describe, expect, it } from "vitest";
import { enforce } from "../src/bounds.ts";
import { stampOn } from "./client-harness.ts";
import { CHECK_INS, planCheckIn, readDefaults, readSettings } from "../src/index.ts";

/** The bots Clawtrate lists; the gateway also has "quill", which it does not. */
const BOTS = ["main", "marlow", "otto"];

describe("reading check-ins", () => {
  it("reads a bot's own setting and marks a prompt too long to keep", () => {
    const settings = readSettings(
      {
        config: {
          agents: {
            entries: {
              marlow: { heartbeat: { every: "24h", prompt: "x".repeat(5_000) } },
              otto: {},
            },
          },
        },
      },
      BOTS,
    );
    expect(settings).toHaveLength(1);
    expect(settings[0]).toMatchObject({ botId: "marlow", every: "24h", promptCut: true });
    expect(settings[0]!.prompt).toHaveLength(4_000);
  });

  it("finds who checks in through the default by the gateway's rules, from the config alone", () => {
    const config = (defaults: unknown, entries: unknown, more: Record<string, unknown> = {}) => ({
      config: { agents: { defaults: { heartbeat: defaults, ...more }, entries } },
    });
    const entries = { main: {}, marlow: {}, quill: {} };
    expect(readDefaults(config({ agentId: "Main" }, entries)).inherited).toEqual(["main"]);
    expect(readDefaults(config({ every: "90s" }, entries))).toMatchObject({
      inherited: ["main", "marlow", "quill"],
      every: "90s",
    });
    expect(readDefaults(config({}, { ...entries, marlow: { heartbeat: {} } })).inherited).toEqual(
      [],
    );
    // No default block: the ambient owner, which the gateway takes from `systemAgent`.
    expect(
      readDefaults(config(undefined, entries, { systemAgent: { agentId: "Marlow" } })),
    ).toMatchObject({ inherited: ["marlow"], every: "30m", prompt: null });
    // A sole bot owns it; with several and nothing naming one, nobody does.
    expect(readDefaults(config(undefined, { quill: {} })).inherited).toEqual(["quill"]);
    expect(readDefaults(config(undefined, entries)).inherited).toEqual([]);
  });
});

describe("F-201 the patch a save writes", () => {
  it("F-201: a prompt for a bot that does not check in keeps it off, and clearing a prompt removes it", () => {
    const config = {
      config: { agents: { entries: { otto: {}, main: { heartbeat: { prompt: "P" } } } } },
    };
    const was = { every: null, prompt: null };
    const stamp = stampOn("gw-1");
    expect(
      planCheckIn("otto", { stamp, every: null, prompt: "Q", was, kept: [] }, config),
    ).toMatchObject({
      patch: { agents: { entries: { otto: { heartbeat: { every: "0m", prompt: "Q" } } } } },
    });
    expect(
      planCheckIn(
        "main",
        { stamp, every: null, prompt: "", was: { every: null, prompt: "P" }, kept: [] },
        config,
      ),
    ).toMatchObject({ patch: { agents: { entries: { main: { heartbeat: { prompt: null } } } } } });
    expect(
      planCheckIn("otto", { stamp, every: null, prompt: null, was, kept: [] }, config),
    ).toEqual({ patch: null, own: {}, expect: [] });
  });
});

it("F-201: state retains a full edit-length prompt even when each code unit needs a JSON escape", () => {
  const prompt = "\u0001".repeat(4_000);
  const settings = [{ botId: "main", every: "30m", prompt, promptCut: false }];
  expect(enforce(CHECK_INS, { settings }).settings).toEqual(settings);
});
