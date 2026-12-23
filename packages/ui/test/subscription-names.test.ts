// A subscription's one name on the Mac, where a line or a sheet is shared with the iPhone: the Mac
// gives its own, and without one each keeps the iPhone's.
import type { EngineLine, GatewayAccount } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { programNames, providerName } from "../src/bots/runs-on-words.ts";
import { moveSheet } from "../src/bots/works-on-words.ts";
import {
  addedLineWords,
  runsOnLineWords,
  runsOnUndoWords,
  subscriptionLineWords,
} from "../src/engine-lines.ts";
import { failedLine } from "../src/setup/FirstRun.tsx";

const account = (
  agent: string,
  id: string,
  label: string | null,
  plan?: string,
): GatewayAccount => ({
  id: `${agent}:${id}`,
  provider: agent,
  label,
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  title: label ?? agent,
  subscription: id,
  ...(plan === undefined ? {} : { plan }),
});
const OWN = account("claude", "claude", "Default", "max");
const WORK = account("claude", "s1", "Work", "team");
const CODEX = account("codex", "codex", "Default", "plus");
const ALL = [OWN, WORK, CODEX];
const named = programNames(ALL);
const nbsp = (words: string) => words.replaceAll(" · ", "\u00a0·\u00a0");

const own = {
  agent: "claude",
  subscriptionId: "claude",
  subscription: "Max",
  modelId: null,
  model: null,
  effort: null,
} as const;
const moved: Extract<EngineLine, { kind: "runs-on-changed" }> = {
  kind: "runs-on-changed",
  botId: "ada",
  changeId: "c1",
  bot: "Ada",
  from: { ...own, agent: "codex", subscriptionId: "codex", subscription: "Plus" },
  to: { ...own, subscriptionId: "s1", subscription: "Work", modelId: "opus", model: "Opus" },
  undone: false,
};
const ada = { id: "ada", name: "Ada" };

describe("a subscription's one name on the Mac", () => {
  it("#4656: a bot's move and its Undo name the program and the given name, never the plan", () => {
    expect(runsOnLineWords(moved, ada, false, named)).toBe(
      nbsp("Ada moved itself to Opus on Claude Code · Work."),
    );
    expect(runsOnUndoWords(moved, named)).toBe("Undo: back to Codex");
    expect(runsOnLineWords(moved, ada, true, named)).toBe("Putting back Codex…");
    expect(runsOnLineWords({ ...moved, undone: true }, ada, false, named)).toBe(
      "Ada moved back to Codex.",
    );
  });

  it("#4656: a move with no model chosen says whose model it now uses", () => {
    const to = { ...own, subscriptionId: "claude" };
    expect(runsOnLineWords({ ...moved, to }, ada, false, named)).toBe(
      "Ada moved itself to Claude Code, and now uses the model Claude Code picks.",
    );
    expect(runsOnLineWords({ ...moved, to }, { id: "bo", name: "Bo" }, false, named)).toBe(
      "Bo moved Ada to Claude Code, and Ada now uses the model Claude Code picks.",
    );
  });

  it("#4656: one added, removed, signed in or read again is named the same at a sentence's start and inside it", () => {
    const added = {
      kind: "subscription-added",
      subscriptionId: "s1",
      addId: "a1",
      agent: "claude",
      name: "Work",
      undone: false,
    } as const;
    expect(addedLineWords(added, "Ada", false, named)).toBe(nbsp("Ada added Claude Code · Work."));
    expect(addedLineWords({ ...added, undone: true }, "Ada", false, named)).toBe(
      nbsp("Claude Code · Work was removed."),
    );
    const checked = { kind: "subscription-checked", agent: "claude", models: 2 } as const;
    const line = (check: "signed-in" | "models", subscription: string) =>
      subscriptionLineWords({ ...checked, check, subscription }, "Ada", named);
    expect(line("signed-in", "Work")).toBe(
      nbsp("Claude Code · Work is signed in. 2 models available."),
    );
    expect(line("models", "Work")).toBe(
      nbsp("Ada read the models for Claude Code · Work again: 2 models listed."),
    );
    // The agent's own, by the word its plan or the app gave it.
    for (const word of ["Default", "Max"])
      expect(line("signed-in", word)).toBe("Claude Code is signed in. 2 models available.");
  });

  it("#4656: a name a person gave stays, though it is a plan's word", () => {
    const max = account("claude", "s2", "Max");
    expect(programNames([...ALL, max])("claude", "Max", "inside")).toBe(nbsp("Claude Code · Max"));
    // Its id tells it apart, also once it is gone.
    expect(named("claude", "Max", "inside", "s2")).toBe(nbsp("Claude Code · Max"));
    expect(named("claude", "Max", "inside", "claude")).toBe("Claude Code");
  });

  it("#4656: moving a bot back here lists each by that name; the iPhone's sheet keeps its own", () => {
    const names = (nameOf?: typeof providerName) =>
      moveSheet({
        bot: { id: "ada", name: "Ada", worksOn: "m1" },
        to: null,
        machines: [],
        accounts: { accounts: ALL, bindings: [] },
        connection: { computer: "this Mac", canManage: true },
        picked: undefined,
        ...(nameOf && { nameOf }),
      }).choices.map((each) => each.name);
    expect(names(providerName).toSorted()).toEqual(
      ["Claude Code", "Claude Code · Work", "Codex"].map(nbsp),
    );
    expect(names().toSorted()).toEqual(
      ["Your ChatGPT plan", "Your Claude plan · Max", "Your Claude plan · Work"].map(nbsp),
    );
  });

  it("#4656: a sign-in refused while another runs names a given name, and says nothing twice for the agent's own", () => {
    const bridge = { getState: () => ({ accounts: { accounts: ALL } }) } as unknown as Parameters<
      typeof failedLine
    >[0];
    const line = (subscription: string) =>
      failedLine(bridge, "claude", { result: "failed", reason: "signing-in", subscription });
    expect(line("s1")).toBe(nbsp("Claude Code · Work is already signing in. Finish that first."));
    expect(line("claude")).toBe("Claude Code is already signing in. Finish that first.");
  });
});
