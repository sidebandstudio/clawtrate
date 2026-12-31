// A bot that changes to another agent program: it stays where it is while that program needs a model
// and has listed none (#5968), and its chats' own models go back to the bot's in the same step
// (#5918). Another subscription of the same program changes nothing for them.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { BOT_DECIDERS, onceChosen } from "../src/bots/record.ts";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { EVENT_RETENTION_MS } from "../src/log.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Frame } from "./socket.ts";

type Given = Record<string, unknown>;

const NO_MODEL = (agent: string) =>
  `${agent} needs a model before Pip can switch. Try again once its models have loaded.`;
const there = { known: true, runs: true, connected: true, reported: true, ready: ["opencode"] };

/** Pip on Codex and gpt-x, with a second Codex subscription, Spare, and no program looked at. */
function pip() {
  const path = recordPath();
  const kinds = ["bot.update", "bot.relocate", "bot.runs-on.undo"] as const;
  const record = testRecord(path, {
    newId: randomUUID,
    deciders: Object.fromEntries(
      kinds.map((kind) => [kind, onceChosen(BOT_DECIDERS[kind]!, () => false)]),
    ),
  });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  db.exec("UPDATE bots SET name = 'Pip', subscription = 'codex', model = 'gpt-x'");
  db.prepare(
    "INSERT INTO subscriptions (id, agent, name, home, created_at) VALUES ('spare', 'codex', 'Spare', ?, 1)",
  ).run(tempDir("codex-spare-"));
  let at = 5000;
  const commit = (kind: string, payload: Given, id: string = randomUUID()) =>
    record.commit({ id, kind, payload: { botId: "bot-1", ...payload }, at: ++at });
  const chat = (own: Given = {}) => {
    const taskId = commit("task.create", { title: "Plan" }).receipt.made[0]!;
    if (Object.keys(own).length > 0) commit("task.model.set", { taskId, ...own });
    return taskId;
  };
  const lists = (agent: string, ...ids: string[]) =>
    db
      .prepare(
        `INSERT INTO subscription_state (subscription_id, models_json, models_at) VALUES (?, ?, 1)
         ON CONFLICT (subscription_id) DO UPDATE SET models_json = excluded.models_json`,
      )
      .run(
        agent,
        JSON.stringify(
          ids.map((id, n) => ({ id, name: id, isDefault: n === 0, efforts: [], fast: false })),
        ),
      );
  const own = (taskId: string) => {
    const { model, effort } = record.view((state) => state.task(taskId))!;
    return { model, effort };
  };
  const bot = () => record.view((state) => state.bot("bot-1"))!;
  /** Everything the record holds of the bot and its chats, and how far its events go. */
  const all = () => ({
    bots: db.prepare("SELECT * FROM bots").all(),
    tasks: db.prepare("SELECT * FROM tasks").all(),
    events: db.prepare("SELECT MAX(sequence) AS last FROM events").get(),
  });
  return { record, db, commit, chat, lists, own, bot, all };
}
const NONE = { model: null, effort: null };

it("#7346: Move alone keeps the bot's effort even when the new subscription doesn't offer it", () => {
  const e = pip();
  expect(e.commit("bot.update", { effort: "high" }).receipt.error).toBeNull();
  e.lists("spare", "gpt-x");
  expect(e.commit("bot.update", { subscription: "spare", effort: "high" }).receipt.error).toBe(
    "The bot's model doesn't offer that effort.",
  );
  expect(e.commit("bot.update", { subscription: "spare" }).receipt.error).toBeNull();
  expect(e.bot()).toMatchObject({ subscription: "spare", model: "gpt-x", effort: "high" });
});

describe("#5968: a program that needs a model and has listed none", () => {
  it.each([
    ["OpenCode", { agent: "opencode", subscription: "opencode" }],
    ["OpenCode", { agent: "opencode", subscription: "opencode", model: null, effort: null }],
    ["Kiro", { agent: "kiro", subscription: "kiro" }],
  ])("#5968: a bot isn't moved to %s, and nothing of it or its chats changes", (name, move) => {
    const e = pip();
    e.chat({ model: "gpt-y", effort: "high" });
    const before = e.all();
    expect(e.commit("bot.update", move).receipt.error).toBe(NO_MODEL(name));
    expect(e.all()).toEqual(before);
  });

  it("#5968: it is moved on a model the person typed, and on the program's own once it lists some", () => {
    const typed = pip();
    const to = { agent: "opencode", subscription: "opencode" };
    expect(typed.commit("bot.update", { ...to, model: "acme/typed" }).receipt.error).toBeNull();
    expect(typed.bot()).toMatchObject({ ...to, model: "acme/typed" });
    const listed = pip();
    listed.lists("opencode", "acme/large", "acme/small");
    expect(listed.commit("bot.update", { ...to, model: null }).receipt.error).toBeNull();
    expect(listed.bot()).toMatchObject({ ...to, model: "acme/large" });
  });

  it("#5968: Undo of a bot's own move puts back the model it had, and never one of the program's nobody was shown", () => {
    const back = (model: string | null) => {
      const e = pip();
      e.lists("opencode", "acme/paid", "acme/small");
      const taskId = e.chat();
      const was = { agent: "opencode", subscription: "opencode" };
      expect(e.commit("bot.update", { ...was, model: "acme/small" }).receipt.error).toBeNull();
      if (model === null) e.commit("bot.update", { model });
      const own = { agent: "codex", subscription: "codex", model: "gpt-x", by: "bot", taskId };
      expect(e.commit("bot.update", own, "effect:move").receipt.error).toBeNull();
      const before = e.all();
      const { error } = e.commit("bot.runs-on.undo", { changeId: "effect:move" }).receipt;
      return { error, before, after: e.all(), bot: e.bot() };
    };
    const none = back(null);
    expect(none.error).toBe(NO_MODEL("OpenCode"));
    expect(none.after).toEqual(none.before);
    const had = back("acme/small");
    expect(had.error).toBeNull();
    expect(had.bot).toMatchObject({ agent: "opencode", model: "acme/small" });
  });

  it("#5968: a program that runs on its own pick takes a bot before it has listed anything", () => {
    const e = pip();
    const to = { agent: "claude", subscription: "claude" };
    expect(e.commit("bot.update", { ...to, model: null, effort: null }).receipt.error).toBeNull();
    expect(e.bot()).toMatchObject({ ...to, model: null });
  });

  it("#5968: a move to another computer goes by the models listed there, not by this one's", () => {
    const e = pip();
    const move = { worksOn: "machine-1", subscription: "opencode", there };
    expect(e.commit("bot.relocate", move).receipt.error).toBeNull();
    expect(e.bot()).toMatchObject({ agent: "opencode", worksOn: "machine-1" });
  });
});

describe("#5918: the chats of a bot that changes to another program", () => {
  const CLAUDE = { agent: "claude", subscription: "claude", model: null, effort: null };

  it("#5918: go back to the bot's model and effort in the same step, an archived one too", () => {
    const e = pip();
    const [both, effort, archived, plain] = [
      e.chat({ model: "gpt-y", effort: "high" }),
      e.chat({ effort: "low" }),
      e.chat({ model: "gpt-z" }),
      e.chat(),
    ];
    e.commit("task.archive", { taskId: archived });
    expect(e.record.shell().bots[0]!.ownModels).toEqual({ chats: 3, effort: true });
    const { receipt, events } = e.commit("bot.update", CLAUDE);
    expect(receipt.error).toBeNull();
    const own = events.filter(({ kind }) => kind === "task.model.set");
    expect(own.map(({ taskId }) => taskId)).toEqual([both, effort, archived]);
    for (const taskId of [both, effort, archived, plain]) expect(e.own(taskId)).toEqual(NONE);
    expect(e.record.shell().bots[0]).not.toHaveProperty("ownModels");
  });

  it("#5918: keep theirs on another subscription of the same program, and with a new model of the bot's", () => {
    const e = pip();
    const taskId = e.chat({ model: "gpt-y", effort: "high" });
    for (const change of [{ subscription: "spare" }, { agent: "codex", model: "gpt-w" }])
      expect(e.commit("bot.update", change).receipt.error).toBeNull();
    expect(e.own(taskId)).toEqual({ model: "gpt-y", effort: "high" });
    expect(e.record.shell().bots[0]!.ownModels).toEqual({ chats: 1 });
  });

  it("#5918: go back on a move to another computer's other program too", () => {
    const e = pip();
    const taskId = e.chat({ model: "gpt-y" });
    const move = { worksOn: "machine-1", subscription: "opencode", there };
    expect(e.commit("bot.relocate", move).receipt.error).toBeNull();
    expect(e.own(taskId)).toEqual(NONE);
  });

  it("#7831: have theirs again after Undo of a bot's own move, but for one chosen for since or deleted", () => {
    const e = pip();
    const [both, effort, archived, since, plain, deleted] = [
      e.chat({ model: "gpt-y", effort: "high" }),
      e.chat({ effort: "low" }),
      e.chat({ model: "gpt-z" }),
      e.chat({ model: "gpt-y" }),
      e.chat(),
      e.chat({ model: "gpt-y" }),
    ];
    e.commit("task.archive", { taskId: archived });
    const move = { ...CLAUDE, by: "bot", taskId: plain };
    expect(e.commit("bot.update", move, "effect:move").receipt.error).toBeNull();
    for (const taskId of [both, effort, archived, since]) expect(e.own(taskId)).toEqual(NONE);
    e.commit("task.model.set", { taskId: since, model: "sonnet" });
    expect(e.commit("task.delete", { taskId: deleted }).receipt.error).toBeNull();
    // What the chats had is still known once the move's events are gone.
    e.record.prune(5000 + 3 * EVENT_RETENTION_MS);
    expect(e.commit("bot.runs-on.undo", { changeId: "effect:move" }).receipt.error).toBeNull();
    expect(e.bot()).toMatchObject({ agent: "codex", model: "gpt-x" });
    expect(e.own(both)).toEqual({ model: "gpt-y", effort: "high" });
    expect(e.own(effort)).toEqual({ model: null, effort: "low" });
    expect(e.own(archived)).toEqual({ model: "gpt-z", effort: null });
    // Chosen on the program it leaves, so that goes back to the bot's as with any move.
    for (const taskId of [since, plain]) expect(e.own(taskId)).toEqual(NONE);
    expect(e.record.shell().bots[0]!.ownModels).toEqual({ chats: 3, effort: true });
  });

  it("#5918: a move whose answer was lost is made once, and a model chosen in a chat since stays", () => {
    const e = pip();
    const taskId = e.chat({ model: "gpt-y" });
    const first = e.commit("bot.update", CLAUDE, "move-1");
    e.commit("task.model.set", { taskId, model: "sonnet" });
    const before = e.all();
    expect(e.commit("bot.update", CLAUDE, "move-1").receipt).toEqual(first.receipt);
    expect(e.all()).toEqual(before);
    // Pressed again as a new request: the bot is there already, so its chats are left alone.
    expect(e.commit("bot.update", CLAUDE).receipt.error).toBeNull();
    expect(e.own(taskId)).toEqual({ model: "sonnet", effort: null });
  });
});

describe("#7831: what a bot's move keeps of its chats for Undo is the engine's alone", () => {
  /** A move of Pip's that took a chat's own model, said in `said`, and an app on `said`'s engine. */
  async function moved(role: string) {
    const e = pip();
    const said = e.chat();
    const other = e.chat({ model: "gpt-own", effort: "high" });
    const member = role === "a Member";
    if (member) addPerson(e.db, "Sam", "member", Date.now());
    const token = member && addDevice(e.record, e.db, "Sam", ["read", "operate", "manage"]);
    const { port } = await serve(e.record);
    const peer = token ? await connect(port) : await owner(port);
    if (token) peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: token });
    const next = async (match: (frame: Frame) => boolean) => {
      for (;;) {
        const frame = await peer.next();
        if (match(frame)) return frame;
      }
    };
    const move = () => {
      const to = { agent: "claude", subscription: "claude", model: null, effort: null };
      const change = { ...to, by: "bot", taskId: said };
      expect(e.commit("bot.update", change, "effect:move").receipt.error).toBeNull();
      expect(e.own(other)).toEqual(NONE);
    };
    const follow = (after?: number) =>
      peer.send({
        t: "follow",
        stream: "task",
        taskId: said,
        ...(after !== undefined && { after }),
      });
    /** The frame has the line, and nothing in it of the other chat. */
    const holdsBack = (frame: Frame) => {
      const text = JSON.stringify(frame);
      expect(text).toContain('"kind":"runs-on-changed"');
      for (const kept of ['"chats"', other, "gpt-own"]) expect(text).not.toContain(kept);
      const { line } = e.record.snapshot(said).messages.find((each) => each.line != null)!;
      expect(line).toMatchObject({ chats: [{ taskId: other, model: "gpt-own", effort: "high" }] });
    };
    return { ...e, said, peer, next, move, follow, holdsBack };
  }

  describe.each([["the owner"], ["a Member"]])("%s", (role) => {
    it("#7831: isn't sent it as the bot moves", async () => {
      const s = await moved(role);
      s.follow();
      await s.next(({ t }) => t === "task.snapshot");
      s.move();
      const live = (frame: Frame) =>
        frame.t === "task.events" && JSON.stringify(frame).includes("runs-on-changed");
      s.holdsBack(await s.next(live));
    });

    it("#7831: isn't sent it with the chat as it opens", async () => {
      const s = await moved(role);
      s.move();
      s.follow();
      s.holdsBack(await s.next(({ t }) => t === "task.snapshot"));
    });

    it("#7831: isn't sent it on catching up after being away", async () => {
      const s = await moved(role);
      const before = s.record.snapshot(s.said).sequence;
      s.move();
      s.follow(before);
      s.holdsBack(await s.next(({ t }) => t === "task.events" || t === "task.snapshot"));
    });

    it("#7831: isn't sent it with a page of earlier messages", async () => {
      const s = await moved(role);
      s.move();
      s.commit("message.send", { taskId: s.said, text: "Thanks." });
      const before = s.record.snapshot(s.said).messages.at(-1)!.id;
      const payload = { taskId: s.said, before };
      s.peer.send({ t: "read", id: "page", kind: "task.history", payload });
      s.holdsBack(await s.next(({ id }) => id === "page"));
    });
  });
});
