// Retention is bounded by construction. These tests hold the construction to
// its claims: every retained field is declared with a bound (a field added
// without one does not compile), the totals are arithmetic over the named
// constants and are the ones `docs/decisions.md` states, and no input, of any
// size or shape, makes the enforced state larger than those totals. That
// `docs/decisions.md` states these totals is checked in the desktop app's
// tests, which can read files.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { MAX_SSH_NAME_CHARS } from "../src/ssh-machines.ts";
import {
  capId,
  enforce,
  jsonTextLength,
  object,
  text,
  worstCase,
  type Bound,
} from "../src/bounds.ts";
import {
  boundRoutineMade,
  MAX_ID_CHARS,
  MAX_ROUTINE_MADE_TEXT_CHARS,
  MAX_RUN_TEXT_CHARS,
  MAX_RUNNING_JOBS,
  MAX_TRACKED_TASKS,
  STATE,
  TRANSCRIPT,
  ROUTINES,
  enforceState,
  storedRunPrefix,
  WORST_STATE_CHARS,
  WORST_TASK_CHARS,
  APPROVAL,
  OUTGOING,
  QUESTION,
  RUN,
  STEP,
} from "../src/state-bounds.ts";
import { MAX_BOT_JOB_CHARS } from "../src/bot-job.ts";
import type { ClawtrateState, RoutineMade } from "../src/types.ts";
import { KNOWN_AGENTS, SUBSCRIPTION_NAME_MAX_CHARS } from "../../engine/src/wire/frames.ts";
import { ENGINE_ROW_TITLE_CHARS, engineRowTitle, type Step } from "../src/runs.ts";

describe("the totals", () => {
  it("are the same when computed by hand for a small schema", () => {
    const bound = object<{ a: string; b: string }>()({ a: text(10), b: text(4) });
    // {"a":<10>,"b":<4>}: braces, then per field its quoted name, a colon, the value and a comma.
    expect(worstCase(bound)).toBe(2 + (3 + 1 + 10 + 1) + (3 + 1 + 4 + 1));
    expect(JSON.stringify({ a: "12345678", b: "12" }).length).toBeLessThanOrEqual(worstCase(bound));
  });
});

it("#6698: ten files on each of 200 routines add only their ids to the state", () => {
  const plain = Array.from({ length: 200 }, (_, r) => ({ id: `routine-${r}`, name: "Stock" }));
  const files = (r: number) =>
    Array.from({ length: 10 }, (_, f) => ({
      id: "00000000-0000-4000-8000-" + String(r * 10 + f).padStart(12, "0"),
      from: "00000000-0000-4000-9000-" + String(r * 10 + f).padStart(12, "0"),
      name: '"'.repeat(255),
      type: "application/vnd.clawtrate.page",
      size: 25 * 1024 * 1024,
      lost: true,
    }));
  const held = plain.map((each, r) => ({
    ...each,
    ...{ fileIds: files(r).map((file) => file.id), lostFiles: 10 },
  }));
  const read = held.map((each, r) => ({ ...each, files: files(r) }));
  const kept = enforce(ROUTINES, { routines: read });
  expect(kept).toEqual({ routines: held });
  // What is left is the same for any names: under 425 characters for each routine.
  const size = (routines: unknown) => JSON.stringify({ routines }).length;
  expect(size(read) - size(plain)).toBeGreaterThan(1_300_000);
  expect(JSON.stringify(kept).length - size(plain)).toBeLessThanOrEqual(200 * 425);
});

describe("a model's row", () => {
  const row = (STATE as Extract<Bound, { kind: "object" }>).fields.accounts!;
  const models = (row as Extract<Bound, { kind: "object" }>).fields.models!;
  const own = {
    provider: "opencode",
    id: "default",
    name: "OpenCode picks",
    startingModelId: "\ud800".repeat(100),
  };

  it("#6461: an agent's own pick keeps the longest model it starts on, and a listed one its whole id", () => {
    // A program may call a model anything, a name every object has included.
    const rows = [own, { id: "i".repeat(MAX_ID_CHARS - 2) }, { id: "constructor" }, { id: 7 }];
    expect(enforce(models, rows)).toBe(rows);
  });

  it("#6461: a model it starts on counts only on that row, so a list of them stays within its total", () => {
    const listed = { id: "studio/standard", name: "Studio Standard" };
    expect(enforce(models, [own, { ...listed, startingModelId: "studio/other" }])).toEqual([
      own,
      listed,
    ]);
    const full = Array.from({ length: 200 }, (_, at) => ({
      ...(at % 2 ? own : { id: "i".repeat(2_000), startingModelId: "s".repeat(2_000) }),
      alias: "a".repeat(2_000),
      provider: "p".repeat(2_000),
      name: "n".repeat(2_000),
      today: "t".repeat(2_000),
      note: "o".repeat(2_000),
    }));
    expect(JSON.stringify(enforce(models, full)).length).toBeLessThanOrEqual(worstCase(models));
  });
});

describe("a retained type", () => {
  it("cannot gain a field without a bound", () => {
    type Grown = { a: string; added: string };
    // @ts-expect-error `added` has no bound.
    object<Grown>()({ a: text(10) });
    expect(true).toBe(true);
  });
});

// Adversarial values, generated from the schema itself, so every declared field is exercised.

type Shape = "maximal" | "string" | "object" | "number";
const long = (count: number) => '"'.repeat(count);
const strings = new Map<number, string>();
const quoteString = (count: number) => {
  let value = strings.get(count);
  if (!value) strings.set(count, (value = long(count)));
  return value;
};

/** A value past `bound` in every dimension (`maximal`), or of the wrong shape and very large. */
function adversary(bound: Bound, shape: Shape, depth = 0, variant = { n: 0 }): unknown {
  if (shape !== "maximal" && depth > 0) {
    if (shape === "string") return quoteString(1_000_000);
    if (shape === "number") return -1.234567890123456e-300;
    return { huge: quoteString(1_000_000) };
  }
  switch (bound.kind) {
    case "text":
      return quoteString(bound.max * 2);
    case "id":
      return "i".repeat(bound.max + 10);
    case "scalar":
      return quoteString(bound.max * 4);
    case "json":
      return { inner: "j".repeat(Math.max(0, bound.max - 12)) };
    case "list": {
      const items = Array.from({ length: bound.max + 3 }, () =>
        adversary(bound.item, "maximal", depth + 1, variant),
      );
      return items;
    }
    case "map": {
      const out: Record<string, unknown> = {};
      for (let i = 0; i < bound.max + 3; i += 1) {
        const key = `k${i}`.padEnd(Math.max(2, bound.key - 2), "k");
        out[key] = adversary(bound.value, "maximal", depth + 1, variant);
      }
      return out;
    }
    case "object": {
      const out: Record<string, unknown> = {};
      for (const [key, field] of Object.entries(bound.fields)) {
        out[key] = adversary(field, "maximal", depth + 1, variant);
      }
      return out;
    }
    case "union": {
      const tags = Object.keys(bound.variants);
      const next = (variant.n += 1) % (tags.length + (bound.otherwise ? 1 : 0));
      if (next === tags.length) return adversary(bound.otherwise!, "maximal", depth, variant);
      const tag = tags[next]!;
      return {
        ...(adversary(bound.variants[tag]!, "maximal", depth, variant) as object),
        [bound.tag]: tag,
      };
    }
  }
}

/** Every field of `bound` set to a wrongly shaped, very large value. */
function wrongShapes(bound: Bound, shape: Exclude<Shape, "maximal">): unknown {
  if (bound.kind !== "object") return adversary(bound, shape, 1);
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(bound.fields)) {
    out[key] = field.kind === "object" ? wrongShapes(field, shape) : adversary(field, shape, 1);
  }
  return out;
}

const size = (value: unknown) => JSON.stringify(value)?.length ?? 0;

describe("no input exceeds the totals", () => {
  it(
    "a transcript past every bound is brought within the per-task total",
    { timeout: 120_000 },
    () => {
      const transcript = adversary(TRANSCRIPT, "maximal");
      const enforced = enforce(TRANSCRIPT, transcript);
      expect(size(enforced)).toBeLessThanOrEqual(WORST_TASK_CHARS);
      // The fixture is near the bound, so the bound is the one that held.
      expect(size(enforced)).toBeGreaterThan(WORST_TASK_CHARS / 4);
    },
  );

  it("a state past every bound is brought within the state total", () => {
    const state = adversary(STATE, "maximal") as ClawtrateState;
    const enforced = enforceState(state);
    const transcripts = Object.values(enforced.transcripts);
    expect(transcripts).toHaveLength(MAX_TRACKED_TASKS);
    // The state's JSON, measured in parts rather than built as one string of this size.
    let total = size({ ...enforced, transcripts: {} }) - 1;
    for (const [key, transcript] of Object.entries(enforced.transcripts)) {
      const each = size(transcript);
      expect(each).toBeLessThanOrEqual(WORST_TASK_CHARS);
      total += jsonTextLength(key) + 1 + each + 1;
    }
    expect(total).toBeLessThanOrEqual(WORST_STATE_CHARS);
    // It builds and bounds a state of tens of millions of characters: seconds of work alone,
    // many more on a loaded machine, so the default five-second ceiling is not its measure.
  }, 120_000);

  it("an object inside a `cut` list is dropped, not kept past the bound", () => {
    const enforced = enforce(STEP, { cut: [{ unbounded: "x".repeat(100_000) }, "output.text"] });
    expect(size(enforced)).toBeLessThanOrEqual(worstCase(STEP));
    expect((enforced as { cut: unknown[] }).cut).toEqual(["output.text"]);
  });

  for (const shape of ["string", "object", "number"] as const) {
    it(`a ${shape} where any field belongs is brought within its bound`, () => {
      for (const bound of [STEP, RUN, OUTGOING, QUESTION, APPROVAL, TRANSCRIPT, STATE]) {
        const enforced = enforce(bound, wrongShapes(bound, shape));
        expect(size(enforced)).toBeLessThanOrEqual(worstCase(bound));
      }
      // Megabyte values in every field of every bound, the state included: heavy, as above.
    }, 120_000);
  }
});

it("#3637: a running reply keeps its call and only the stored prefix that fits its text bound", () => {
  const id = "c".repeat(MAX_ID_CHARS + 1);
  const prefix = '"'.repeat((MAX_RUN_TEXT_CHARS - 4) / 2) + "🌻";
  const text = prefix + " and more";
  const kept = enforce(RUN, {
    textItemId: "u/a",
    text,
    textCall: { id, storedUpTo: prefix.length },
  });
  expect(kept.textItemId).toBe("u/a");
  expect(kept.text).toBe(prefix);
  expect(kept.textCall).toEqual({ id: capId(id, MAX_ID_CHARS), storedUpTo: kept.text.length });
  expect(storedRunPrefix(text, text)).toBe(kept.text.length);
  expect(storedRunPrefix("abc", "ab")).toBe(2);
  expect(storedRunPrefix("a🌻", "a🌱")).toBe(1);
  expect(storedRunPrefix("one", "two")).toBe(0);
});

it("#6726: what a waiting message was sent for stays whole at the engine's longest", () => {
  const uuid = "3f2b8c1e-5d47-4a90-b6e2-9c0d7f1a2b34";
  for (const agent of KNOWN_AGENTS) {
    for (const subscriptionId of [uuid, agent]) {
      const name = '"'.repeat(SUBSCRIPTION_NAME_MAX_CHARS);
      const meantFor = { agent, subscriptionId, name, worksOn: uuid };
      expect(enforce(OUTGOING, { meantFor })).toEqual({ meantFor });
    }
  }
});

describe("a step's engine fields", () => {
  const step = (change: Partial<Step>) => enforce<Partial<Step>>(STEP, { id: "tool:1", ...change });

  it("#3190: keeps an engine tool name up to the engine's 64 letters, and makes a longer one a digest", () => {
    const longest = "a".repeat(64);
    expect(step({ engineTool: longest }).engineTool).toBe(longest);
    expect(step({ engineTool: "a".repeat(65) }).engineTool).not.toBe("a".repeat(65));
  });

  it("#3190: keeps a row's title whole, its JSON within the bound however it escapes", () => {
    for (const raw of ["x".repeat(500), '"'.repeat(500), "\\".repeat(500), "\ud83c".repeat(500)]) {
      const title = engineRowTitle(raw)!;
      expect(title).toHaveLength(ENGINE_ROW_TITLE_CHARS);
      expect(title.endsWith("…")).toBe(true);
      expect(step({ engineTitle: title }).engineTitle).toBe(title);
    }
  });
});

describe("a record's title as a tool row shows it", () => {
  it("#3190: is one line cut at 60 with an ellipsis, the same when taken again, and none when blank", () => {
    const long = `${"Harbour ".repeat(12)}\ntides`;
    const once = engineRowTitle(long)!;
    expect(once).not.toContain("\n");
    expect(once).toHaveLength(60);
    expect(once.endsWith("…")).toBe(true);
    expect(engineRowTitle(once)).toBe(once);
    expect(engineRowTitle("  Tide\t tables ")).toBe("Tide tables");
    expect(engineRowTitle(" \n ")).toBeNull();
    // A pair cut in two leaves no half standing alone.
    expect(engineRowTitle(`${"x".repeat(58)}🌊🌊`)).toBe(`${"x".repeat(58)}�…`);
  });
});

it("#4093: a line about what a bot runs on keeps its 80-character names and its 100-character effort whole", () => {
  for (const each of ["B", '"', "\\", "👍"]) {
    const name = each.repeat(80);
    const effort = (each === "👍" ? "e" : each).repeat(100);
    const side = {
      agent: "codex",
      subscriptionId: "work",
      subscription: name,
      modelId: "gpt",
      model: name,
      effort,
    };
    const engineLine = {
      kind: "runs-on-changed",
      botId: "ada",
      changeId: "change",
      bot: name,
      from: side,
      to: side,
      undone: false,
    };
    const checked = {
      kind: "subscription-checked",
      check: "models",
      agent: "codex",
      subscription: name,
      models: 1,
    };
    const kept = enforce(TRANSCRIPT, { items: [{ engineLine }, { engineLine: checked }] });
    expect(kept.items.map((item) => item.engineLine)).toEqual([engineLine, checked]);
  }
});

it("#4119: a line of a bot's added subscription keeps its 60-character name and its ids whole", () => {
  for (const each of ["B", '"', "\\", "👍"]) {
    const engineLine = {
      kind: "subscription-added",
      subscriptionId: "f3b1c2d4-0000-4000-8000-000000000001",
      addId: "effect:tool:f3b1c2d4-0000-4000-8000-000000000002",
      agent: "codex",
      name: each.repeat(60),
      undone: false,
    };
    const kept = enforce(TRANSCRIPT, { items: [{ engineLine }] });
    expect(kept.items[0]?.engineLine).toEqual(engineLine);
  }
});

it("#4202: a line of a bot's own job keeps the engine's 300 characters whole, whatever they are", () => {
  for (const each of ["👍", '"', "\\", "\ud83c"]) {
    const engineLine = {
      kind: "bot-setting-changed",
      botId: "ada",
      changeId: "change",
      setting: "job",
      job: each.repeat(300),
      jobCut: false,
      undone: false,
    };
    const kept = enforce(TRANSCRIPT, { items: [{ engineLine }] });
    expect(kept.items[0]?.engineLine).toEqual(engineLine);
  }
});

it("#5686: the line of a suggested bot keeps its 80-character name and the longest job New bot holds whole, before and after", () => {
  for (const each of ["B", '"', "\\", "👍"]) {
    const engineLine = {
      kind: "bot-proposed",
      botId: "ada",
      proposalId: "f3b1c2d4-0000-4000-8000-000000000001",
      name: each.repeat(80),
      job: each.repeat(MAX_BOT_JOB_CHARS),
      receipt: null,
    };
    const answered = {
      ...engineLine,
      receipt: { botId: "maple", name: each.repeat(80), createdAt: 123 },
    };
    const kept = enforce(TRANSCRIPT, { items: [{ engineLine }, { engineLine: answered }] });
    expect(kept.items.map((item) => item.engineLine)).toEqual([engineLine, answered]);
  }
});

it("#4144: the line of Ask before changes turned off keeps an 80-character device name whole", () => {
  for (const each of ["B", '"', "\\", "👍"]) {
    const by = { by: "device", device: each.repeat(80) };
    const engineLine = { kind: "asking-turned-off", botId: "ada", ...by };
    const kept = enforce(TRANSCRIPT, { items: [{ engineLine }] });
    expect(kept.items[0]?.engineLine).toEqual(engineLine);
  }
});

it("#2531: the line of a bot that moved here keeps an 80-character computer name whole, with the rest of it", () => {
  for (const each of ["B", '"', "\\", "👍"]) {
    const has = { permissions: "ask", rules: true, routines: 2 };
    const engineLine = { kind: "bot-moved", botId: "ada", from: each.repeat(80), ...has };
    const kept = enforce(TRANSCRIPT, { items: [{ engineLine }] });
    expect(kept.items[0]?.engineLine).toEqual(engineLine);
  }
});

it("#2990: the line of a bot that moved here keeps the name of the agent that decides when it asks", () => {
  const has = { permissions: "ask", decides: "Kiro", routines: 0 };
  const engineLine = { kind: "bot-moved", botId: "ada", ...has };
  const kept = enforce(TRANSCRIPT, { items: [{ engineLine }] });
  expect(kept.items[0]?.engineLine).toEqual(engineLine);
});

it("#9035: what a bot changed of itself keeps the run it did that in, and that it set the bot up", () => {
  const change = { botId: "ada", changeId: "change", undone: false, turnId: "turn-1", setup: true };
  const lines = [
    { kind: "bot-setting-changed", setting: "instructions", ...change },
    { kind: "run-setting-changed", setting: "fast", ...change },
    { kind: "mac-view-only", ...change },
    { kind: "skill-learned", name: "water", change: "made", ...change },
  ];
  const kept = enforce(TRANSCRIPT, { items: lines.map((engineLine) => ({ engineLine })) });
  expect(kept.items.map((item) => item.engineLine)).toEqual(lines);
  const limitLowered = { kind: "run-limit-lowered", to: 5, ...change };
  expect(enforce(TRANSCRIPT, { items: [{ limitLowered }] }).items[0]?.limitLowered).toEqual(
    limitLowered,
  );
});

it("#4657: a bot's level on its Mac, and its line, card and request that name it, are kept", () => {
  const engineLine = { kind: "mac-view-only", botId: "ada", changeId: "change", undone: false };
  expect(enforce(TRANSCRIPT, { items: [{ engineLine }] }).items[0]?.engineLine).toEqual(engineLine);
  for (const action of [
    { kind: "access", computer: "consent", macLevel: "view" },
    { kind: "access", macControl: "given" },
    { kind: "access", macBlocked: "locked" },
  ])
    expect(enforce(APPROVAL, { action }).action).toEqual(action);
  const kept = enforce(STATE, { bots: [{ macLevel: "view" }] }) as ClawtrateState;
  expect(kept.bots[0]?.macLevel).toBe("view");
});

it("#6585: a waiting request keeps the call of its kind and its title whole", () => {
  const whole = "c".repeat(200);
  const title = `${"t".repeat(250)}?`;
  for (const action of [
    { kind: "command", command: whole },
    { kind: "file_change", paths: [whole, whole, whole, whole] },
    { kind: "tool", tool: whole },
    { kind: "access", paths: [whole, whole, whole, whole], macBlocked: "locked" },
  ]) {
    const asking = { requestId: "r", kind: "approval", prompt: whole, createdAt: 1, action, title };
    const state = { tasksByBot: { ada: [{ asking }] } } as unknown as ClawtrateState;
    expect(enforceState(state).tasksByBot.ada?.[0]).toEqual({ asking });
  }
});

it("#6661: when a chat with that yes was made is kept", () => {
  const chat = { mayUseMac: true, createdAt: 1_766_900_000_000 };
  const state = { tasksByBot: { ada: [chat] } } as unknown as ClawtrateState;
  expect(enforceState(state).tasksByBot.ada?.[0]).toEqual(chat);
});

it("#6469: which computer a chat's run is on is kept whole, the engine's own as null", () => {
  const chats = [{ runningOn: "0b7c1d52-6f3e-4a8e-9a41-2f6d3c9e7b10" }, { runningOn: null }, {}];
  const state = { tasksByBot: { ada: chats } } as unknown as ClawtrateState;
  expect(enforceState(state).tasksByBot.ada).toEqual(chats);
});

it("#4657: a chat's own yes to the Mac is kept", () => {
  const state = { tasksByBot: { ada: [{ mayUseMac: true }] } } as unknown as ClawtrateState;
  expect(enforceState(state).tasksByBot.ada?.[0]?.mayUseMac).toBe(true);
});

it("#6725: where a bot's jobs run is kept whole at its longest, each subscription once, for as many jobs as run at once", () => {
  const on = (n: number, tasks: string[]) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    removed: { agent: "opencode", name: '"'.repeat(60) },
    tasks,
  });
  const kept = (bots: object[]) =>
    enforceState({ bots } as unknown as ClawtrateState).bots.map(({ jobsOn }) => jobsOn);
  const mixed = [on(1, ["a", "b"]), on(2, ["c"])];
  expect(kept([{ jobsOn: mixed }, { jobsOn: [on(3, ["d"])] }])).toEqual([mixed, [on(3, ["d"])]]);
  const each = Array.from({ length: MAX_RUNNING_JOBS }, (_, n) => on(n, [`task-${n}`]));
  expect(kept([{ jobsOn: each }])).toEqual([each]);
  // Past what an engine runs, over two bots, no more than that many stay.
  const both = kept([{ jobsOn: each }, { jobsOn: each }]);
  expect(both.flatMap((jobs) => jobs ?? [])).toHaveLength(MAX_RUNNING_JOBS);
});

it("#6666: what a session has seen of the Mac, and the permission it waits for, are kept", () => {
  const said = { usesMac: true, sawMac: true, macNeeds: "recording" };
  const state = { tasksByBot: { ada: [said] } } as unknown as ClawtrateState;
  expect(enforceState(state).tasksByBot.ada?.[0]).toMatchObject(said);
});

it("#6835: that someone has control of the Mac, and that the bot waits for it, are kept with the chat", () => {
  const said = { usesMac: true, macPaused: true, macWaits: true };
  const state = { tasksByBot: { ada: [said] } } as unknown as ClawtrateState;
  expect(enforceState(state).tasksByBot.ada?.[0]).toMatchObject(said);
});

it("#4657: the chat whose bot has the Mac is kept, and its Stop names it with the engine it was pressed on", () => {
  const state = { tasksByBot: { ada: [{ usesMac: true }] } } as unknown as ClawtrateState;
  const kept = enforceState(state);
  expect(kept.tasksByBot.ada?.[0]?.usesMac).toBe(true);
  const stop = { type: "stopMac", key: "t1", stamp: { gatewayId: "engine-1", target: 1 } };
  expect(parseBridgeCommand({ ...stop, more: true })).toEqual(stop);
  expect(() => parseBridgeCommand({ type: "stopMac", key: "t1" })).toThrow();
});

it("#3873: a line about a bot's own effort or fast mode keeps its 100-character levels whole", () => {
  for (const each of ["e", '"', "\\"]) {
    const level = each.repeat(100);
    const effort = {
      kind: "run-setting-changed",
      botId: "pip",
      changeId: "change",
      setting: "effort",
      from: level,
      to: level,
      back: level,
      undone: false,
    };
    const fast = {
      kind: "run-setting-changed",
      botId: "pip",
      changeId: "change-2",
      setting: "fast",
      undone: true,
    };
    const kept = enforce(TRANSCRIPT, { items: [{ engineLine: effort }, { engineLine: fast }] });
    expect(kept.items.map((item) => item.engineLine)).toEqual([effort, fast]);
  }
});

it("#3612: retaining a missed run keeps an 80-character name with multi-code-point emoji", () => {
  const name = "👍🏽".repeat(80);
  const missedRun = {
    kind: "routine-missed",
    routineId: "morning",
    name,
    timeZone: "UTC",
    dueAt: 0,
    wallAt: 0,
  };
  const kept = enforce(TRANSCRIPT, { items: [{ missedRun }] });
  expect(kept.items[0]?.missedRun.name).toBe(name);
});

describe("#6711: a routine its bot scheduled, on its chat's line", () => {
  const uuid = "0b2f1c1e-7d5a-4b53-9a55-3f0f6f1f2a77";
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i).join(",");
  // The longest expression there is with each value named once.
  const everyValue = [range(0, 59), range(0, 23), range(1, 31), range(1, 12), range(0, 6)].join(
    " ",
  );
  const made = (more: Partial<RoutineMade> = {}): RoutineMade => ({
    ...{ routineId: uuid, runId: uuid, name: "Report", newTask: true, firstRunAt: 5 },
    schedule: {
      kind: "cron",
      expr: "15 8 * * *",
      tz: "America/Argentina/ComodRivadavia",
      ...{ everyMs: null, at: null, name: null },
    },
    text: "Count the boxes.",
    ...more,
  });

  it("#6711: long instructions keep their start and say so, and its id, name, time, zone and first run stay whole", () => {
    const text = '"Count" the boxes.\n'.repeat(3_400);
    const whole = made({
      ...{ text, name: "👍🏽".repeat(80) },
      schedule: { ...made().schedule, expr: everyValue },
    });
    const kept = boundRoutineMade(whole)!;
    expect(kept).toEqual({ ...whole, text: kept.text, textCut: true });
    expect(text.startsWith(kept.text)).toBe(true);
    expect(jsonTextLength(kept.text)).toBeLessThanOrEqual(MAX_ROUTINE_MADE_TEXT_CHARS);
    expect(kept.text.length).toBeGreaterThan(MAX_ROUTINE_MADE_TEXT_CHARS / 2);
    // Within the page's bound as it is: the state cuts nothing more of it.
    const [item] = enforce(TRANSCRIPT, { items: [{ routineMade: kept }] }).items;
    expect(item).toEqual({ routineMade: kept });
  });

  it("#6711: short instructions stay whole, unmarked, at each kind of schedule", () => {
    const none = { expr: null, tz: null, everyMs: null, at: null, name: null };
    for (const schedule of [
      made().schedule,
      { ...none, kind: "every", everyMs: 7_200_000, anchorMs: Date.now() },
      { ...none, kind: "at", at: new Date(8.64e15).toISOString() },
    ] as RoutineMade["schedule"][]) {
      const line = made({ schedule });
      expect(boundRoutineMade(line)).toBe(line);
    }
  });

  it("#6711: an id, name or time longer than the line keeps is never cut: that line stays the engine's words", () => {
    const { schedule } = made();
    for (const more of [
      { routineId: "r".repeat(129) },
      { name: "n".repeat(1_023) },
      { schedule: { ...schedule, expr: `${everyValue},${everyValue}` } },
      { schedule: { ...schedule, tz: "Z".repeat(65) } },
    ])
      expect(boundRoutineMade(made(more))).toBeNull();
  });

  it("#6711: the ids of a missed run, its plan and a lowered limit stay whole, as the engine writes them", () => {
    const missedRun = {
      ...{ kind: "routine-plan-out", routineId: uuid, name: "Report", dueAt: 0, wallAt: 0 },
      ...{ timeZone: "UTC", plan: { id: uuid, name: "Work", until: 1 } },
    };
    const limitLowered = {
      ...{ kind: "run-limit-lowered", botId: "b".repeat(255), changeId: `effect:tool:${uuid}` },
      ...{ from: 20, to: 10, undone: false },
    };
    const items = [{ missedRun }, { limitLowered }];
    expect(enforce(TRANSCRIPT, { items }).items).toEqual(items);
  });
});

it("#6307: when the bot was given a message that waited stays with it", () => {
  const told = { timestamp: 1_000, wentAt: 4_000 };
  expect(enforce(TRANSCRIPT, { items: [told] }).items).toEqual([told]);
});

it("#4319: the runs a chat's line says are used stay with it", () => {
  const kept = enforce(TRANSCRIPT, { items: [{ runsUsed: 20 }] });
  expect(kept.items[0]?.runsUsed).toBe(20);
});

it("#4319: a bot's own change to its run limit stays with its line", () => {
  const limitLowered = {
    kind: "run-limit-lowered",
    botId: "otto",
    changeId: "c1",
    from: 20,
    to: 10,
    undone: false,
  };
  const kept = enforce(TRANSCRIPT, { items: [{ limitLowered }] });
  expect(kept.items[0]?.limitLowered).toEqual(limitLowered);
});

it("#3873: a line of a bot's change to a setting keeps what its Undo needs", () => {
  const settingChange = { changeId: "c1", undone: false, replaced: true };
  const kept = enforce(TRANSCRIPT, { items: [{ settingChange }] });
  expect(kept.items[0]?.settingChange).toEqual(settingChange);
});

it("#5680: the name ssh reaches a computer by is kept whole at its longest, and one longer is refused, never cut", () => {
  const named = (name: string) => {
    const check = { state: "ended", name: "mini", key: 1, id: "mini-id", target: name };
    const list = [{ id: "mini-id", target: name, check }];
    const run = { name, step: "connect", status: "stopped", results: {} };
    const { machine } = enforceState({
      connection: { machine: { kept: null, list, run, check } },
    } as unknown as ClawtrateState).connection;
    return [
      machine?.check?.target,
      machine?.list?.[0]?.target,
      machine?.list?.[0]?.check?.target,
      machine?.run?.name,
    ];
  };
  const longest = "h".repeat(MAX_SSH_NAME_CHARS);
  expect(named(longest)).toEqual(Array(4).fill(longest));
  expect(named(`${longest}h`)).toEqual(Array(4).fill(null));
  // Nor does an Add take what is left of it.
  for (const name of [null, `${longest}h`])
    expect(() => parseBridgeCommand({ type: "machineAdd", name })).toThrow();
  expect(parseBridgeCommand({ type: "machineAdd", name: longest })).toMatchObject({
    name: longest,
  });
});

it("#6674: the approval keeps how much of the chat goes with a bot’s message", () => {
  for (const toBot of [{}, { chat: { messages: 1 } }, { chat: { messages: 12, part: true } }]) {
    const kept = enforce(APPROVAL, { plugin: { toBot } });
    expect(kept.plugin.toBot).toEqual(toBot);
  }
});

it("#6775: the routine sent to the screen keeps a personal pause and its team check", () => {
  const routine = { enabled: false, unconfirmedTeam: true };
  const kept = enforce(STATE, { routines: { routines: [routine] } }) as ClawtrateState;
  expect(kept.routines.routines).toEqual([routine]);
});
