// A bot changes its own effort and turns its own fast mode off from its chat (#3873): its tools run
// as the tool endpoint runs them, on a record of their own whose subscription lists stand-in
// models. Each check holds the record to the write the bot's settings make, the line to what it
// keeps, and Undo to what was there, never past a newer change or to an effort the model dropped.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { levelName } from "@clawtrate/agents";
import { tempDir } from "../../../test/temp-dir.ts";
import { botEffectHandlers } from "../src/index.ts";
import { RUNS_ON_CHANGED_SINCE } from "../src/bots/record.ts";
import { effortGoneRefusal } from "../src/bots/run-settings.ts";
import { SETTING_CHANGED_SINCE, SETTING_NOTHING_TO_UNDO } from "../src/bots/own-settings.ts";
import { setEffort, setFastMode } from "../src/tools/run-settings.ts";
import { ToolRefusal, type Tool, type ToolContext } from "../src/tools/tool.ts";
import type { ShellModel } from "../src/wire/frames.ts";
import { commandScope } from "../src/wire/scopes.ts";
import { recordPath, testRecord } from "./helpers.ts";

/** A model as a look keeps it: three efforts, Medium its own, and no fast mode unless said. */
const model = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  name: id,
  isDefault: false,
  efforts: ["low", "medium", "high"],
  defaultEffort: "medium",
  fast: false,
  ...more,
});

const MODELS = [
  model("opus", { isDefault: true, fast: true }),
  model("sonnet", { efforts: ["low", "medium", "high", "max"], defaultEffort: null }),
  model("haiku", { efforts: [] }),
  model("brisk", { efforts: ["high", "max"], defaultEffort: "high" }),
];

/**
 * A record whose one bot, Pip, runs on Claude Code's own subscription with `bot`'s model, effort
 * and fast mode, the subscription listing `MODELS`; and a call of a tool as Pip in a task of its.
 */
function own(
  bot: { model?: string | null; effort?: string | null; fast?: boolean } = {},
  elsewhere = false,
) {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  db.prepare(
    `INSERT INTO bots (id, name, picture_json, agent, model, effort, fast, permissions, created_at,
       status, subscription)
     VALUES ('pip', 'Pip', 'null', 'claude', ?, ?, ?, 'full', 0, 'ready', 'claude')`,
  ).run(
    bot.model === undefined ? "opus" : bot.model,
    bot.effort === undefined ? "medium" : bot.effort,
    bot.fast === true ? 1 : 0,
  );
  db.prepare(
    "INSERT INTO subscription_state (subscription_id, models_json, models_at) VALUES (?, ?, 1)",
  ).run("claude", JSON.stringify(MODELS));
  if (elsewhere) db.exec("UPDATE bots SET works_on = 'laptop'");
  db.close();
  /** The program's list, read again. */
  const relist = (models: object[]) => {
    const again = new DatabaseSync(path);
    again
      .prepare("UPDATE subscription_state SET models_json = ? WHERE subscription_id = 'claude'")
      .run(JSON.stringify(models));
    again.close();
  };
  /** The lines as an engine before the marks of a newer change (`replacedBy`) left them. */
  const unmark = () => {
    const again = new DatabaseSync(path);
    again.exec(
      "UPDATE messages SET line_json = json_remove(line_json, '$.replacedBy') WHERE line_json IS NOT NULL",
    );
    again.close();
  };
  let n = 0;
  const commit = (kind: string, payload: Record<string, unknown>) =>
    record.commit({ id: `test-${++n}`, kind, payload, at: 5000 });
  const taskId = String(commit("task.create", { botId: "pip" }).events[0]?.taskId);
  /** Every command the tools committed, in order. */
  const committed: { kind: string; payload: Record<string, unknown> }[] = [];
  const context = {
    botId: "pip",
    taskId,
    record,
    signal: new AbortController().signal,
    ...(elsewhere && { elsewhere: true }),
    commit(kind: string, payload: Record<string, unknown>) {
      committed.push({ kind, payload });
      return record.commit({ id: `effect:tool:${++n}`, kind, payload, at: 6000 });
    },
  } as unknown as ToolContext;
  /** A tool's answer as the agent reads it: its text, or its refusal as `refused`. */
  const run = async (tool: Tool, input: Record<string, unknown>) => {
    try {
      const result = await tool.run(input as never, context);
      return typeof result === "string" ? result : result.text;
    } catch (error) {
      if (error instanceof ToolRefusal) return { refused: error.message };
      throw error;
    }
  };
  /** The messages in Pip's task that carry a line, as the record keeps them. */
  const said = () => record.snapshot(taskId).messages.filter((message) => message.line != null);
  const lines = () => said().map((message) => message.line);
  const pip = () => record.view((state) => state.bot("pip"))!;
  const undo = (changeId: string) => commit("bot.run-setting.undo", { botId: "pip", changeId });
  /** The change id of the line at `index`. */
  const changeOf = (index: number) => {
    const line = lines()[index];
    if (line?.kind !== "run-setting-changed") throw new Error("no line");
    return line.changeId;
  };
  return {
    record,
    commit,
    taskId,
    committed,
    run,
    said,
    lines,
    pip,
    undo,
    changeOf,
    relist,
    unmark,
  };
}

/** What a bot is told where its model's list doesn't say it has fast mode, and the models that have it. */
const NO_FAST = "Clawtrate can't turn on fast mode for the model you run on. Nothing was changed.";
const HAS_FAST =
  " It can for opus, where fast mode costs more for each reply. If you offer that, say that " +
  "it costs more: set_bot_model moves you to one, if the person wants.";
const NEXT_RUN = "It holds from your next run; this one keeps what it started with.";

describe("the effort saved in a bot's settings", () => {
  const refused = "The bot's model doesn't offer that effort.";

  it("#7346: creating a bot or changing its model checks only an effort named in the command", () => {
    const s = own();
    const make = { name: "Wren", agent: "claude", job: "Keeps notes." };
    expect(s.commit("bot.create", { ...make, effort: "max" }).receipt.error).toBe(refused);
    expect(s.commit("bot.create", make).receipt.error).toBeNull();
    const update = (change: object) =>
      s.commit("bot.update", { botId: "pip", ...change }).receipt.error;
    expect(update({ effort: "max" })).toBe(refused);
    expect(update({ model: "sonnet", effort: "max" })).toBeNull();
    expect(update({ model: "opus", effort: "max" })).toBe(refused);
    expect(update({ model: "opus" })).toBeNull();
    expect(s.pip()).toMatchObject({ model: "opus", effort: "max" });
    expect(update({ model: "haiku", effort: "low" })).toBe(refused);
    expect(update({ model: "haiku", effort: null })).toBeNull();
    expect(update({ model: "typed", effort: "high" })).toBeNull();
  });

  it("#7346: an old effort allows unrelated edits and can be replaced by the level shown", () => {
    const s = own({ effort: "max" });
    const update = (change: object) =>
      s.commit("bot.update", { botId: "pip", ...change }).receipt.error;
    expect(update({ fast: true })).toBeNull();
    expect(update({ effort: "medium", effortWas: "max" })).toBeNull();
    expect(s.pip()).toMatchObject({ fast: true, effort: "medium" });
    expect(update({ effort: "low", effortWas: "max" })).not.toBeNull();
    expect(s.pip().effort).toBe("medium");
  });

  it("#7346: only the computer where the bot runs can rule out a new effort", () => {
    const s = own({}, true);
    const choose = (effort: string) =>
      s.commit("bot.update", { botId: "pip", effort }).receipt.error;
    expect(choose("max")).toBeNull();
    s.record.modelsThere = () => [model("opus", { efforts: ["low", "max"] })];
    expect(choose("high")).toBe(refused);
    expect(choose("low")).toBeNull();
  });
});

describe("a bot's own effort", () => {
  it("#3873: set_effort raises and lowers the bot's own effort with the write the effort menu makes, says it in a line, and reads it back", async () => {
    const s = own();
    expect(await s.run(setEffort, { effort: "high" })).toBe(`Your effort is now High. ${NEXT_RUN}`);
    expect(s.pip()).toMatchObject({ effort: "high", model: "opus" });
    expect(await s.run(setEffort, { effort: "low" })).toBe(`Your effort is now Low. ${NEXT_RUN}`);
    expect(s.pip().effort).toBe("low");
    expect(s.committed).toEqual([
      {
        kind: "bot.run-setting.change",
        payload: { botId: "pip", taskId: s.taskId, setting: "effort", effort: "high" },
      },
      {
        kind: "bot.run-setting.change",
        payload: { botId: "pip", taskId: s.taskId, setting: "effort", effort: "low" },
      },
    ]);
    // One line each, which keeps what was there and what was set; no line of a move.
    expect(s.said().map((message) => [message.text, message.line])).toEqual([
      [
        "Pip changed how hard it thinks from Medium to High.",
        {
          kind: "run-setting-changed",
          botId: "pip",
          changeId: s.changeOf(0),
          setting: "effort",
          from: "medium",
          fromShown: "medium",
          to: "high",
          undone: false,
          // The second change came after it.
          replacedBy: s.changeOf(1),
        },
      ],
      [
        "Pip changed how hard it thinks from High to Low.",
        expect.objectContaining({ from: "high", fromShown: "high", to: "low" }),
      ],
    ]);
    // The change is the person's own `bot.update` of the effort alone, in the line's commit.
    const events = s.record.eventsAfter(0).map((event) => event.kind);
    const set = events.indexOf("bot.set");
    expect(set).toBeGreaterThan(-1);
    expect(events[set + 1]).toBe("message.sent");
  });

  it("#3873: set_effort refuses a level the model doesn't offer, naming those it does, and a model with no levels, changing nothing", async () => {
    const s = own();
    expect(await s.run(setEffort, { effort: "max" })).toEqual({
      refused:
        "Your model doesn't offer that effort. It offers: Low, Medium, High. Nothing was changed.",
    });
    expect(await s.run(setEffort, { effort: "medium" })).toBe(
      "Your effort is already Medium. Nothing was changed.",
    );
    const none = own({ model: "haiku", effort: null });
    const unlisted = own({ model: "unlisted", effort: null });
    for (const t of [none, unlisted]) {
      expect(await t.run(setEffort, { effort: "high" })).toEqual({
        refused: "Your model doesn't offer a choice of effort. Nothing was changed.",
      });
      expect(t.pip().effort).toBeNull();
      expect(t.committed).toEqual([]);
      expect(t.lines()).toEqual([]);
    }
    expect(s.pip().effort).toBe("medium");
    expect(s.committed).toEqual([]);
    expect(s.lines()).toEqual([]);
    // A change the engine itself refuses, past the tool, writes nothing either.
    expect(
      s.commit("bot.run-setting.change", {
        botId: "pip",
        taskId: s.taskId,
        setting: "effort",
        effort: "max",
      }).receipt,
    ).toMatchObject({ status: "refused" });
    expect(s.pip().effort).toBe("medium");
  });

  it("#3873: with no effort set, the line names the level the effort menu shows, asking for that level changes nothing, and Undo puts none back", async () => {
    // The model's own level, Medium; then the middle of a model that names none.
    for (const [bot, shown] of [
      ["opus", "medium"],
      ["sonnet", "medium"],
    ] as const) {
      const s = own({ model: bot, effort: null });
      expect(await s.run(setEffort, { effort: shown })).toBe(
        `None of your model's levels is set for you, so it uses its own, which your settings show as ${levelName(shown)}. Nothing was changed.`,
      );
      expect(s.committed).toEqual([]);
      expect(s.lines()).toEqual([]);
      expect(await s.run(setEffort, { effort: "high" })).toBe(
        `Your effort is now High. ${NEXT_RUN}`,
      );
      expect(s.said().map((message) => message.text)).toEqual([
        "Pip changed how hard it thinks from Medium to High.",
      ]);
      expect(s.lines()[0]).toMatchObject({ from: null, fromShown: shown, to: "high" });
      expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
      expect(s.pip().effort).toBeNull();
      expect(s.lines()[0]).toMatchObject({ undone: true });
    }
  });

  it("#9223: a bot names every level as the person's effort menu does, and keeps the id beside one it has to call", async () => {
    const s = own();
    const levels = ["low", "high", "xhigh"];
    s.relist([model("opus", { isDefault: true, efforts: levels }), model("sonnet")]);
    expect(await s.run(setEffort, { effort: "max" })).toMatchObject({
      refused: expect.stringContaining("It offers: Low, High, Extra high (xhigh)."),
    });
    expect(await s.run(setEffort, { effort: "xhigh" })).toContain("Your effort is now Extra high.");
    expect(s.said().map((message) => message.text)).toEqual([
      "Pip changed how hard it thinks from Medium to Extra high.",
    ]);
  });

  it("#4240: with a level its model dropped still set, the bot is told its runs were sent that one, and asking for the level its settings show saves it", async () => {
    const s = own({ effort: "max" });
    const still =
      "Your effort is still Max, which your model doesn't offer: your runs are sent it, though your settings show Medium.";
    expect(await s.run(setEffort, { effort: "xhigh" })).toEqual({
      refused: `Your model doesn't offer that effort. It offers: Low, Medium, High. Nothing was changed. ${still}`,
    });
    expect(s.committed).toEqual([]);
    expect(await s.run(setEffort, { effort: "medium" })).toBe(
      "Your effort is now Medium. Until now your runs were sent Max, which your model doesn't " +
        `offer, though your settings showed Medium. ${NEXT_RUN}`,
    );
    expect(s.pip().effort).toBe("medium");
    // The line names what its runs were sent until then.
    expect(s.said().map((message) => message.text)).toEqual([
      "Pip changed how hard it thinks from Max to Medium.",
    ]);
    expect(s.lines()[0]).toMatchObject({ from: "max", fromShown: "max", to: "medium" });
    // Undo never puts back a level the model doesn't offer.
    expect(s.undo(s.changeOf(0)).receipt).toMatchObject({
      status: "refused",
      error: effortGoneRefusal("max"),
    });
    expect(s.pip().effort).toBe("medium");
    // On a model with no levels at all, nothing can be saved, and the bot is told what is sent.
    const none = own({ model: "haiku", effort: "high" });
    expect(await none.run(setEffort, { effort: "low" })).toEqual({
      refused:
        "Your model doesn't offer a choice of effort. Nothing was changed. Your effort is still " +
        "High, which your model doesn't offer: your runs are sent it.",
    });
    expect(none.pip().effort).toBe("high");
  });

  it("#4240: in a task with its own effort, a refusal that names the dropped level says the task keeps its own", async () => {
    const s = own({ effort: "max" });
    s.commit("task.model.set", { taskId: s.taskId, effort: "low" });
    expect(await s.run(setEffort, { effort: "xhigh" })).toEqual({
      refused:
        "Your model doesn't offer that effort. It offers: Low, Medium, High. Nothing was changed. " +
        "Your effort is still Max, which your model doesn't offer: your runs are sent it, though " +
        "your settings show Medium. This task has its own effort, Low, which it keeps.",
    });
    // With no level dropped, there is nothing sent to tell of.
    const plain = own();
    plain.commit("task.model.set", { taskId: plain.taskId, effort: "low" });
    expect(await plain.run(setEffort, { effort: "max" })).toEqual({
      refused:
        "Your model doesn't offer that effort. It offers: Low, Medium, High. Nothing was changed.",
    });
  });

  it("#9348: what a bot hears about more effort is true with a plan and with an API key", () => {
    expect(setEffort.description).toContain("Higher uses more tokens.");
    expect(setEffort.description).not.toMatch(/\bplan\b/);
  });

  it("#9118: think harder and think less go one level from what runs now, also from the model's own level", async () => {
    const s = own({ effort: null });
    expect(await s.run(setEffort, { effort: "higher" })).toBe(
      `Your effort is now High. ${NEXT_RUN}`,
    );
    expect(s.pip().effort).toBe("high");
    expect(await s.run(setEffort, { effort: "higher" })).toBe(
      "Your effort is already High, the highest your model offers. Nothing was changed.",
    );
    expect(s.said()).toHaveLength(1);
    expect(s.undo(s.changeOf(0)).receipt.error).toBeNull();
    expect(s.pip().effort).toBeNull();
    expect(await s.run(setEffort, { effort: "lower" })).toBe(`Your effort is now Low. ${NEXT_RUN}`);
    expect(await s.run(setEffort, { effort: "lower" })).toBe(
      "Your effort is already Low, the lowest your model offers. Nothing was changed.",
    );
    expect(s.pip().effort).toBe("low");
  });

  it("#3873: a task with its own effort keeps it, and the answer says the change holds in the bot's other tasks", async () => {
    const s = own();
    s.commit("task.model.set", { taskId: s.taskId, effort: "low" });
    expect(await s.run(setEffort, { effort: "high" })).toBe(
      "Your effort is now High. This task has its own effort, Low, which it keeps: the change " +
        "holds in your other tasks and new ones, from their next run.",
    );
    expect(s.pip().effort).toBe("high");
    expect(s.record.view((state) => state.task(s.taskId))).toMatchObject({ effort: "low" });
  });
});

describe("a bot's own fast mode", () => {
  it("#3873: set_fast_mode turns the bot's own fast mode off with the write its switch makes, says it in a line, and reads it back", async () => {
    const s = own({ fast: true });
    expect(await s.run(setFastMode, { on: false })).toBe(`Fast mode is off. ${NEXT_RUN}`);
    expect(s.pip().fast).toBe(false);
    expect(s.committed).toEqual([
      {
        kind: "bot.run-setting.change",
        payload: { botId: "pip", taskId: s.taskId, setting: "fast" },
      },
    ]);
    expect(s.said().map((message) => [message.text, message.line])).toEqual([
      [
        "Pip turned off fast mode.",
        {
          kind: "run-setting-changed",
          botId: "pip",
          changeId: s.changeOf(0),
          setting: "fast",
          from: true,
          to: false,
          undone: false,
        },
      ],
    ]);
  });

  it("#3873: set_fast_mode says when fast mode is as asked already, and #9107 what has it when the model doesn't", async () => {
    const off = own();
    expect(await off.run(setFastMode, { on: false })).toBe(
      "Fast mode is already off. Nothing was changed.",
    );
    const on = own({ fast: true });
    expect(await on.run(setFastMode, { on: true })).toBe(
      "Fast mode is already on. Nothing was changed.",
    );
    // On a model with none, it doesn't run fast, whatever the bot's setting says.
    const slow = own({ model: "sonnet", fast: true });
    expect(await slow.run(setFastMode, { on: true })).toEqual({ refused: `${NO_FAST}${HAS_FAST}` });
    for (const t of [off, on, slow]) {
      expect(t.committed).toEqual([]);
      expect(t.lines()).toEqual([]);
    }
    expect([off.pip().fast, on.pip().fast, slow.pip().fast]).toEqual([false, true, true]);
  });

  it("#9426: in a chat with its own fast mode, it isn't said to be as asked already without that", async () => {
    for (const on of [true, false]) {
      const s = own({ fast: on });
      s.commit("task.model.set", { taskId: s.taskId, fast: !on });
      expect(await s.run(setFastMode, { on })).toBe(
        `Fast mode is already ${on ? "on" : "off"} for you, but this task has its own choice, ` +
          `fast mode ${on ? "off" : "on"}, which it keeps. Nothing was changed. ` +
          "The person can change it in this chat's message box.",
      );
    }
  });

  it("#3873: set_fast_mode turns it off on a model with no fast mode too, so a task whose own model has one, and takes the setting from the bot, stops running fast", async () => {
    const s = own({ model: "sonnet", fast: true });
    s.commit("task.model.set", { taskId: s.taskId, model: "opus" });
    const task = () => s.record.view((state) => state.task(s.taskId));
    expect(task()).toMatchObject({ model: "opus", fast: null });
    expect(await s.run(setFastMode, { on: false })).toBe(`Fast mode is off. ${NEXT_RUN}`);
    expect(s.pip().fast).toBe(false);
    expect(s.said().map((message) => message.text)).toEqual(["Pip turned off fast mode."]);
    // The task still has no choice of its own: it takes the bot's, off now.
    expect(task()).toMatchObject({ model: "opus", fast: null });
    // Undo puts it back, and a task's own choice is never touched.
    expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
    expect(s.pip().fast).toBe(true);
    expect(task()).toMatchObject({ fast: null });
  });

  it("#3873: on another computer, set_fast_mode turns it off whatever this engine's list says, since the program there decides", async () => {
    const s = own({ model: "sonnet", fast: true }, true);
    expect(await s.run(setFastMode, { on: false })).toBe(`Fast mode is off. ${NEXT_RUN}`);
    expect(s.pip().fast).toBe(false);
    expect(s.lines()).toEqual([
      expect.objectContaining({ setting: "fast", from: true, to: false }),
    ]);
    // Its effort is held to the levels this engine lists, as Settings shows them.
    expect(await s.run(setEffort, { effort: "max" })).toBe(`Your effort is now Max. ${NEXT_RUN}`);
    expect(await s.run(setEffort, { effort: "xhigh" })).toEqual({
      refused:
        "Your model doesn't offer that effort. It offers: Low, Medium, High, Max. Nothing was changed.",
    });
  });

  it("#3873: a task with its own fast mode keeps it, and the answer says the change holds in the bot's other tasks", async () => {
    const s = own({ fast: true });
    s.commit("task.model.set", { taskId: s.taskId, fast: true });
    expect(await s.run(setFastMode, { on: false })).toBe(
      "Fast mode is off. This task has its own choice, fast mode on, which it keeps: the change " +
        "holds in your other tasks and new ones, from their next run.",
    );
    expect(s.pip().fast).toBe(false);
    expect(s.record.view((state) => state.task(s.taskId))).toMatchObject({ fast: true });
  });
});

describe("Undo of a bot's own effort and fast mode", () => {
  it("#3873: Undo puts back the earlier effort and fast mode with the write Settings makes, and a second Undo is refused", async () => {
    const s = own({ fast: true });
    await s.run(setEffort, { effort: "high" });
    await s.run(setFastMode, { on: false });
    const [effort, fast] = [s.changeOf(0), s.changeOf(1)];
    const undone = s.undo(effort);
    expect(undone.receipt.status).toBe("accepted");
    expect(undone.events.map((event) => event.kind)).toEqual(
      expect.arrayContaining(["bot.set", "bot.run-setting.undone"]),
    );
    expect(s.pip().effort).toBe("medium");
    expect(s.undo(fast).receipt.status).toBe("accepted");
    expect(s.pip().fast).toBe(true);
    expect(s.lines()).toEqual([
      expect.objectContaining({ setting: "effort", undone: true }),
      expect.objectContaining({ setting: "fast", undone: true }),
    ]);
    for (const changeId of [effort, fast, "no-such-change"]) {
      expect(s.undo(changeId).receipt).toMatchObject({
        status: "refused",
        error: SETTING_NOTHING_TO_UNDO,
      });
    }
    // Another bot's id never undoes Pip's change.
    const again = own();
    await again.run(setEffort, { effort: "low" });
    expect(
      again.commit("bot.run-setting.undo", { botId: "bot-1", changeId: again.changeOf(0) }).receipt,
    ).toMatchObject({ status: "refused", error: SETTING_NOTHING_TO_UNDO });
    expect(again.pip().effort).toBe("low");
  });

  it("#3873: Undo keeps a newer change, refused with the words the job and asking lines have", async () => {
    const s = own({ fast: true });
    await s.run(setEffort, { effort: "high" });
    await s.run(setFastMode, { on: false });
    // The person changes both again in Settings.
    s.commit("bot.update", { botId: "pip", effort: "low" });
    s.commit("bot.update", { botId: "pip", fast: true });
    for (const index of [0, 1]) {
      expect(s.undo(s.changeOf(index)).receipt).toMatchObject({
        status: "refused",
        error: SETTING_CHANGED_SINCE,
      });
    }
    expect(s.pip()).toMatchObject({ effort: "low", fast: true });
    expect(s.lines()).toEqual([
      expect.objectContaining({ undone: false }),
      expect.objectContaining({ undone: false }),
    ]);
  });

  it("#4240: Undo of a first level names the one that applies now, not the one shown at the change", async () => {
    const s = own({ effort: null });
    await s.run(setEffort, { effort: "high" });
    expect(s.lines()[0]).toMatchObject({ from: null, fromShown: "medium" });
    // The model's own level is Low since.
    s.relist([model("opus", { isDefault: true, defaultEffort: "low" })]);
    const undone = s.undo(s.changeOf(0));
    expect(undone.receipt.status).toBe("accepted");
    expect(s.pip().effort).toBeNull();
    expect(s.lines()[0]).toMatchObject({ from: null, fromShown: "low", undone: true });
    // An open app hears the same level.
    expect(undone.events.find((event) => event.kind === "bot.run-setting.undone")?.payload).toEqual(
      expect.objectContaining({ fromShown: "low" }),
    );
    // A model that offers no level now leaves none to name.
    const none = own({ effort: null });
    await none.run(setEffort, { effort: "high" });
    none.relist([model("opus", { isDefault: true, efforts: [], defaultEffort: null })]);
    expect(none.undo(none.changeOf(0)).receipt.status).toBe("accepted");
    expect(none.pip().effort).toBeNull();
    expect(none.lines()[0]).toMatchObject({ fromShown: null, undone: true });
    // A level it had is named as it was.
    const had = own({ effort: "low" });
    await had.run(setEffort, { effort: "high" });
    had.undo(had.changeOf(0));
    expect(had.lines()[0]).toMatchObject({ from: "low", fromShown: "low", undone: true });
  });

  /** Pip on another computer, whose Claude Code lists `there`: undefined when it hasn't said. */
  const away = (there: object[] | undefined, bot: Parameters<typeof own>[0] = {}) => {
    const s = own(bot, true);
    const says = { models: there };
    s.record.modelsThere = (machineId, agent) =>
      machineId === "laptop" && agent === "claude" ? (says.models as ShellModel[]) : undefined;
    return { ...s, says };
  };

  it("#4240: a bot on another computer takes a level its model has there, and is refused one only this computer lists", async () => {
    const there = [
      model("opus", { isDefault: true, efforts: ["low", "max"], defaultEffort: "low" }),
    ];
    const s = away(there, { effort: null });
    expect(await s.run(setEffort, { effort: "high" })).toEqual({
      refused: "Your model doesn't offer that effort. It offers: Low, Max. Nothing was changed.",
    });
    expect(await s.run(setEffort, { effort: "max" })).toContain("Your effort is now Max.");
    // The line names the level that computer's model has of its own, and so does Undo.
    expect(s.lines()).toMatchObject([{ from: null, fromShown: "low", to: "max" }]);
    s.says.models = [model("opus", { isDefault: true, efforts: ["high"], defaultEffort: "high" })];
    expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
    expect(s.lines()).toMatchObject([{ fromShown: "high", undone: true }]);
  });

  it("#4240: on another computer, set_fast_mode says fast mode is on only when its model there runs fast, or that computer hasn't said", async () => {
    const runs = (fast: boolean) => [model("opus", { isDefault: true, fast })];
    const on = "Fast mode is already on. Nothing was changed.";
    // This computer's list says the opposite of each: opus runs fast here, and sonnet doesn't.
    const can = away([model("sonnet", { isDefault: true, fast: true })], {
      model: "sonnet",
      fast: true,
    });
    expect(await can.run(setFastMode, { on: true })).toBe(on);
    const cannot = away(runs(false), { fast: true });
    expect(await cannot.run(setFastMode, { on: true })).toEqual({ refused: NO_FAST });
    // Nor when the list there doesn't have the bot's model.
    const unlisted = away(runs(true), { model: "sonnet", fast: true });
    expect(await unlisted.run(setFastMode, { on: true })).toEqual({
      refused: `${NO_FAST}${HAS_FAST}`,
    });
    const unsaid = away(undefined, { model: "sonnet", fast: true });
    expect(await unsaid.run(setFastMode, { on: true })).toBe(on);
    for (const s of [can, cannot, unlisted, unsaid]) expect(s.lines()).toEqual([]);
  });

  it("#4240: Undo on another computer is refused for a level its model there dropped, and never for what it hasn't said", async () => {
    const dropped = away([model("opus", { isDefault: true })], { effort: "low" });
    await dropped.run(setEffort, { effort: "high" });
    dropped.says.models = [model("opus", { isDefault: true, efforts: ["high"] })];
    expect(dropped.undo(dropped.changeOf(0)).receipt).toMatchObject({
      status: "refused",
      error: effortGoneRefusal("low"),
    });
    for (const [effort, shown] of [
      ["low", "low"],
      [null, null],
    ] as const) {
      // With nothing said, a change goes by this computer's list; its Undo names only what was set.
      const s = away(undefined, { effort });
      expect(await s.run(setEffort, { effort: "high" })).toContain("Your effort is now High.");
      s.relist([model("opus", { isDefault: true, efforts: ["high"] })]);
      expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
      expect(s.pip().effort).toBe(effort);
      expect(s.lines()).toMatchObject([{ fromShown: shown, undone: true }]);
    }
  });

  it("#4240: an older Undo is refused once the person chose since, even the very effort or fast mode the bot had set", async () => {
    const s = own({ fast: true });
    await s.run(setEffort, { effort: "high" });
    await s.run(setFastMode, { on: false });
    // The person changes both, then back to what the bot had set.
    for (const effort of ["low", "high"]) s.commit("bot.update", { botId: "pip", effort });
    for (const fast of [true, false]) s.commit("bot.update", { botId: "pip", fast });
    expect(s.pip()).toMatchObject({ effort: "high", fast: false });
    for (const index of [0, 1]) {
      expect(s.undo(s.changeOf(index)).receipt).toMatchObject({
        status: "refused",
        error: SETTING_CHANGED_SINCE,
      });
    }
    expect(s.pip()).toMatchObject({ effort: "high", fast: false });
    // Choosing the bot's own level again, alone, is the person's choice too.
    const same = own();
    await same.run(setEffort, { effort: "high" });
    same.commit("bot.update", { botId: "pip", effort: "high" });
    expect(same.undo(same.changeOf(0)).receipt).toMatchObject({ error: SETTING_CHANGED_SINCE });
    // A new model that keeps the level chose none, and nor did the other setting's change.
    const moved = own();
    await moved.run(setEffort, { effort: "high" });
    moved.commit("bot.update", { botId: "pip", model: "sonnet", effort: "high" });
    moved.commit("bot.update", { botId: "pip", fast: true });
    expect(moved.undo(moved.changeOf(0)).receipt.status).toBe("accepted");
    expect(moved.pip()).toMatchObject({ model: "sonnet", effort: "medium" });
  });

  it("#4240: a bot's changes are still undone newest first, each older one once the newer is taken back, but never past the person's", async () => {
    const s = own();
    await s.run(setEffort, { effort: "high" });
    await s.run(setEffort, { effort: "low" });
    const [first, second] = [s.changeOf(0), s.changeOf(1)];
    expect(s.undo(first).receipt).toMatchObject({ error: SETTING_CHANGED_SINCE });
    expect(s.undo(second).receipt.status).toBe("accepted");
    expect(s.pip().effort).toBe("high");
    expect(s.undo(first).receipt.status).toBe("accepted");
    expect(s.pip().effort).toBe("medium");
    // The bot's move that changed the effort too: once undone, the change before it can be.
    const t = own();
    await t.run(setEffort, { effort: "high" });
    const move = { botId: "pip", model: "sonnet", effort: "low", by: "bot", taskId: t.taskId };
    t.record.commit({ id: "effect:move", kind: "bot.update", payload: move, at: 5500 });
    expect(t.undo(t.changeOf(0)).receipt).toMatchObject({ error: SETTING_CHANGED_SINCE });
    const back = t.commit("bot.runs-on.undo", { botId: "pip", changeId: "effect:move" });
    expect(back.receipt.status).toBe("accepted");
    expect(t.undo(t.changeOf(0)).receipt.status).toBe("accepted");
    expect(t.pip()).toMatchObject({ model: "opus", effort: "medium" });
    // The person's High, the bot's Low after it: undoing Low puts back the person's, no further.
    const u = own();
    await u.run(setEffort, { effort: "high" });
    for (const effort of ["low", "high"]) u.commit("bot.update", { botId: "pip", effort });
    await u.run(setEffort, { effort: "low" });
    expect(u.undo(u.changeOf(1)).receipt.status).toBe("accepted");
    expect(u.undo(u.changeOf(0)).receipt).toMatchObject({ error: SETTING_CHANGED_SINCE });
    expect(u.pip().effort).toBe("high");
  });

  it("#4240: a bot's changes kept before newer ones were marked are undone newest first too, a move's among them", async () => {
    const s = own();
    await s.run(setEffort, { effort: "high" });
    await s.run(setEffort, { effort: "low" });
    s.unmark();
    expect(s.undo(s.changeOf(1)).receipt.status).toBe("accepted");
    expect(s.pip().effort).toBe("high");
    expect(s.undo(s.changeOf(0)).receipt.status).toBe("accepted");
    expect(s.pip().effort).toBe("medium");
    const t = own();
    await t.run(setEffort, { effort: "high" });
    const move = { botId: "pip", model: "sonnet", effort: "low", by: "bot", taskId: t.taskId };
    t.record.commit({ id: "effect:move", kind: "bot.update", payload: move, at: 5500 });
    t.unmark();
    expect(
      t.commit("bot.runs-on.undo", { botId: "pip", changeId: "effect:move" }).receipt.status,
    ).toBe("accepted");
    expect(t.undo(t.changeOf(0)).receipt.status).toBe("accepted");
    expect(t.pip()).toMatchObject({ model: "opus", effort: "medium" });
    // The person's choice after the Undo still stands.
    const u = own();
    await u.run(setEffort, { effort: "high" });
    await u.run(setEffort, { effort: "low" });
    u.unmark();
    expect(u.undo(u.changeOf(1)).receipt.status).toBe("accepted");
    u.commit("bot.update", { botId: "pip", effort: "high" });
    expect(u.undo(u.changeOf(0)).receipt).toMatchObject({ error: SETTING_CHANGED_SINCE });
  });

  /** Pip, moved by its own tool from opus at Medium to sonnet at Low, and Undo of that move. */
  const movedPip = () => {
    const s = own();
    const move = { botId: "pip", model: "sonnet", effort: "low", by: "bot", taskId: s.taskId };
    s.record.commit({ id: "effect:move", kind: "bot.update", payload: move, at: 5500 });
    expect(s.pip()).toMatchObject({ model: "sonnet", effort: "low" });
    const undoMove = () =>
      s.commit("bot.runs-on.undo", { botId: "pip", changeId: "effect:move" }).receipt;
    return { ...s, undoMove };
  };
  const MOVED_SINCE = { status: "refused", error: RUNS_ON_CHANGED_SINCE };

  it("#4279: Undo of a bot's move is refused once the person chose since, even the very level or model it had set", () => {
    const newer: Record<string, Record<string, unknown>[]> = {
      "another level and back": [{ effort: "medium" }, { effort: "low" }],
      "the same level, chosen": [{ effort: "low" }],
      "another model and back": [
        { model: "opus", effort: "low" },
        { model: "sonnet", effort: "low" },
      ],
      "the same subscription, chosen": [{ subscription: "claude" }],
    };
    for (const [what, changes] of Object.entries(newer)) {
      const s = movedPip();
      for (const change of changes)
        expect(s.commit("bot.update", { botId: "pip", ...change }).receipt.error, what).toBeNull();
      expect(s.undoMove(), what).toMatchObject(MOVED_SINCE);
      expect(s.pip(), what).toMatchObject({ model: "sonnet", effort: "low" });
      expect(s.lines()[0], what).toMatchObject({ undone: false });
    }
    // Fast mode is no part of a move.
    const fast = movedPip();
    fast.commit("bot.update", { botId: "pip", fast: true });
    expect(fast.undoMove().status).toBe("accepted");
    expect(fast.pip()).toMatchObject({ model: "opus", effort: "medium", fast: true });
  });

  it("#4279: a bot's move is undone once its own newer change of effort is taken back, but never past the person's", async () => {
    // With the marks, and as an engine from before them left the lines.
    for (const marked of [true, false]) {
      const s = movedPip();
      await s.run(setEffort, { effort: "high" });
      if (!marked) s.unmark();
      expect(s.undoMove()).toMatchObject(MOVED_SINCE);
      expect(s.undo(s.changeOf(1)).receipt.status).toBe("accepted");
      expect(s.undoMove().status).toBe("accepted");
      expect(s.pip()).toMatchObject({ model: "opus", effort: "medium" });
    }
    // The person picks another model, then this one again, at the bot's level: its change of effort
    // can still be undone, and the move before it can't.
    const t = movedPip();
    await t.run(setEffort, { effort: "high" });
    for (const model of ["opus", "sonnet"])
      t.commit("bot.update", { botId: "pip", model, effort: "high" });
    expect(t.undo(t.changeOf(1)).receipt.status).toBe("accepted");
    expect(t.pip()).toMatchObject({ model: "sonnet", effort: "low" });
    expect(t.undoMove()).toMatchObject(MOVED_SINCE);
    // The same after two changes of effort, both taken back.
    const u = movedPip();
    for (const effort of ["high", "medium"]) await u.run(setEffort, { effort });
    u.commit("bot.update", { botId: "pip", model: "sonnet", effort: "medium" });
    for (const index of [2, 1]) expect(u.undo(u.changeOf(index)).receipt.status).toBe("accepted");
    expect(u.pip()).toMatchObject({ model: "sonnet", effort: "low" });
    expect(u.undoMove()).toMatchObject(MOVED_SINCE);
  });

  it("#3873: Undo never sets an effort the bot's model no longer offers", async () => {
    const s = own();
    await s.run(setEffort, { effort: "high" });
    // The bot moves to a model that offers High but not Medium, keeping High.
    s.commit("bot.update", { botId: "pip", model: "brisk" });
    expect(s.pip()).toMatchObject({ model: "brisk", effort: "high" });
    expect(s.undo(s.changeOf(0)).receipt).toMatchObject({
      status: "refused",
      error: effortGoneRefusal("medium"),
    });
    expect(effortGoneRefusal("medium")).toBe(
      "That bot's model doesn't offer Medium now, so it was left as it is.",
    );
    expect(s.pip().effort).toBe("high");
    expect(s.lines()[0]).toMatchObject({ undone: false });
  });

  it("#3873: the line and Undo of a change to the effort leave a move's Undo refused once the effort changed", async () => {
    const s = own();
    // A move's line, as set_bot_model leaves it, then the bot's own change of effort.
    s.record.commit({
      id: "effect:move",
      kind: "bot.update",
      payload: { botId: "pip", model: "sonnet", effort: "medium", by: "bot", taskId: s.taskId },
      at: 5500,
    });
    await s.run(setEffort, { effort: "high" });
    const move = s.lines()[0];
    if (move?.kind !== "runs-on-changed") throw new Error("no move");
    expect(s.lines().map((line) => line?.kind)).toEqual(["runs-on-changed", "run-setting-changed"]);
    expect(
      s.commit("bot.runs-on.undo", { botId: "pip", changeId: move.changeId }).receipt,
    ).toMatchObject({
      status: "refused",
      error: "That bot's model changed again after this, so it was left as it is.",
    });
    expect(s.pip()).toMatchObject({ model: "sonnet", effort: "high" });
  });

  it("#3873: Undo never reaches a bot removed and made again", async () => {
    const s = own();
    const worker = s.record.startWorker({
      handlers: botEffectHandlers(s.record, tempDir("run-settings-bots-")),
    });
    const made = async (kind: string, payload: Record<string, unknown>) => {
      expect(s.commit(kind, payload).receipt.error, kind).toBeNull();
      await worker.drain();
    };
    await made("bot.create", { name: "Wren", job: "Keeps the notes.", agent: "claude" });
    await made("bot.update", { botId: "wren", model: "opus", effort: "medium" });
    const taskId = String(s.commit("task.create", { botId: "wren" }).events[0]?.taskId);
    const changed = s.record.commit({
      id: "effect:wren",
      kind: "bot.run-setting.change",
      payload: { botId: "wren", taskId, setting: "effort", effort: "high" },
      at: 6000,
    });
    expect(changed.receipt.status).toBe("accepted");
    // Wren is removed and deleted for good, and a new Wren is made under the same id, set as the
    // change left the first.
    await made("bot.remove", { botId: "wren" });
    await made("bot.purge", { botId: "wren" });
    await made("bot.create", { name: "Wren", job: "Keeps other notes.", agent: "claude" });
    await made("bot.update", { botId: "wren", model: "opus", effort: "high" });
    expect(
      s.commit("bot.run-setting.undo", { botId: "wren", changeId: "effect:wren" }).receipt,
    ).toMatchObject({ status: "refused", error: SETTING_NOTHING_TO_UNDO });
    expect(s.record.view((state) => state.bot("wren"))?.effort).toBe("high");
  });

  it("#3873: only the engine makes a bot's own change, and Undo needs a device that may change bots", () => {
    expect(commandScope("bot.run-setting.change")).toBeUndefined();
    expect(commandScope("bot.run-setting.undo")).toBe("manage");
  });
});
