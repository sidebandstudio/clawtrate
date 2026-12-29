// A routine's run that waits for another bot names that bot's task while the bot waits on an
// approval the reader may give (#6493). The record is driven as the runner reports; no agent runs.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import { KNOWN_AGENTS, type Scope } from "../src/wire/frames.ts";
import { addDevice, addPerson, recordPath, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Frame, type Peer } from "./socket.ts";

const ALL: Scope[] = ["read", "operate", "manage"];
const yes = { optionId: "allow_once" };

/** The routine of `bot-1` whose run has begun, Poppy and Wren to ask, and what its reads say. */
function routine() {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  for (const [id, agent] of [
    ["poppy", "codex"],
    ["wren", "claude"],
  ] as const)
    db.prepare(
      `INSERT INTO bots (id, name, picture_json, agent, permissions, created_at, status, subscription)
       VALUES (?, ?, 'null', ?, 'full', 0, 'ready', ?)`,
    ).run(id, id, agent, agent);
  let at = 5000;
  const commit = (kind: string, payload: Frame) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: ++at });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const ok = (kind: string, payload: Frame) => commit(kind, payload).events;
  const schedule = { kind: "every", ms: 3_600_000, anchor: 0 };
  const morning = { botId: "bot-1", name: "Morning", text: "Plan.", schedule };
  const checkInId = commit("checkin.create", morning).receipt.made[0]!;
  const sent = ok("checkin.run", { checkInId }).find(({ kind }) => kind === "message.sent")!;
  const lead = { taskId: String(sent.taskId), turnId: String(sent.payload.startsTurn) };
  ok("turn.begin", { turnId: lead.turnId, subscriptionId: "codex" });

  /** The task a waiting call of the run started, its first run begun; `more` is its start's. */
  const helper = (botId = "poppy", more: Frame = {}) => {
    const startedBy = { botId: "bot-1", ...lead, tool: "message_bot" };
    const events = ok("task.start", { botId, text: "Check the shelves", startedBy, ...more });
    const taskId = String(events[0]?.taskId);
    const { turnId } = record.view((state) => state.handoffOf(taskId))!;
    ok("turn.begin", { turnId, subscriptionId: botId === "wren" ? "claude" : "codex" });
    return { taskId, turnId: turnId! };
  };
  const asks = ({ turnId }: { turnId: string }, kind = "approval", requestId = "card") => {
    const options = [{ id: "allow_once", label: "Allow once" }];
    ok("turn.request", { turnId, requestId, kind, prompt: "Read?", options, status: "open" });
  };
  const allows = ({ turnId }: { turnId: string }) =>
    ok("request.answer", { turnId, requestId: "card", answer: yes });

  /** The schedule's next run, an hour on, begun. */
  const next = () => {
    at = 3_600_000;
    const events = ok("checkin.fire", { checkInId, slot: 3_600_000 });
    const message = events.find(({ kind }) => kind === "message.sent")!;
    const turnId = String(message.payload.startsTurn);
    ok("turn.begin", { turnId, subscriptionId: "codex" });
    return { taskId: String(message.taskId), turnId };
  };

  /** What each read of the runs says of the latest run, the same in both; `of` is every run, newest first. */
  const read = async (peer: Peer, of = [lead]): Promise<Frame> => {
    const said: Frame[] = [];
    for (const kind of ["checkin.runs", "checkins.runs"]) {
      peer.send({ t: "read", id: kind, kind, payload: { checkInId } });
      let answer = await peer.next();
      while (answer.t !== "answer") answer = await peer.next();
      expect(answer).toMatchObject({ id: kind, ok: true });
      const { runs } = answer.value as { runs: { taskId: string; turn: Frame }[] };
      expect(runs.map(({ taskId }) => taskId)).toEqual(of.map(({ taskId }) => taskId));
      said.push(runs[0]!.turn);
    }
    expect(said[0]).toEqual(said[1]);
    return said[0]!;
  };
  const device = (person: string | null, scopes = ALL) => addDevice(record, db, person, scopes);
  const enter = async (port: number, credential: string) => {
    const peer = await connect(port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    expect(await peer.next()).toMatchObject({ t: "welcome" });
    expect(await peer.call("connection.understands", { agents: [...KNOWN_AGENTS] })).toMatchObject({
      ok: true,
    });
    return peer;
  };
  return { record, db, ok, lead, next, helper, asks, allows, read, device, enter };
}

it("#6493: a routine's run names the task of the bot it waits for while that bot waits on an approval, and no longer once it is answered", async () => {
  const e = routine();
  const { port } = await serve(e.record);
  const me = await owner(port);
  const poppy = e.helper();
  expect(await e.read(me)).not.toHaveProperty("waitingTaskId");
  e.asks(poppy);
  const turn = await e.read(me);
  expect(turn).toMatchObject({ state: "running", waitingTaskId: poppy.taskId });
  // Its own wait is another thing, and nothing of the card or the bot's run goes with the task.
  expect(turn).not.toHaveProperty("waiting");
  expect(JSON.stringify(turn)).not.toContain(poppy.turnId);
  // The same after the app comes back.
  expect(await e.read(await owner(port))).toEqual(turn);
  e.allows(poppy);
  expect(await e.read(me)).not.toHaveProperty("waitingTaskId");
  e.asks(poppy, "approval", "again");
  expect(await e.read(me)).toMatchObject({ waitingTaskId: poppy.taskId });
  e.ok("turn.end", { turnId: poppy.turnId, status: "finished" });
  expect(await e.read(me)).not.toHaveProperty("waitingTaskId");
});

it("#6493: a routine's run that waits on the person itself says that, and names no other bot's task", async () => {
  const e = routine();
  const { port } = await serve(e.record);
  const me = await owner(port);
  const poppy = e.helper();
  e.asks(poppy);
  e.asks(e.lead, "question");
  const turn = await e.read(me);
  expect(turn).toMatchObject({ waiting: true });
  expect(turn).not.toHaveProperty("waitingTaskId");
});

it("#6493: of two bots a routine's run waits for, it names the first asked that waits on an approval now", async () => {
  const e = routine();
  const { port } = await serve(e.record);
  const me = await owner(port);
  const [first, second] = [e.helper(), e.helper("wren")];
  e.asks(second);
  expect(await e.read(me)).toMatchObject({ waitingTaskId: second.taskId });
  // Asked later, and still the first: the order is the messages', not the cards'.
  e.asks(first);
  expect(await e.read(me)).toMatchObject({ waitingTaskId: first.taskId });
  e.allows(first);
  expect(await e.read(me)).toMatchObject({ waitingTaskId: second.taskId });
  e.allows(second);
  expect(await e.read(me)).not.toHaveProperty("waitingTaskId");
});

it("#6493: with a team, only who may give the approval is told of the task", async () => {
  const e = routine();
  const [sams, kits] = [e.device("sam"), e.device("kit")];
  addPerson(e.db);
  addPerson(e.db, "kit", "manager");
  const { port } = await serve(e.record);
  e.asks(e.helper());
  const { taskId } = (await e.read(await owner(port))) as {
    taskId?: string;
    waitingTaskId: string;
  };
  expect(taskId).toBeUndefined();
  expect(await e.read(await e.enter(port, kits))).toHaveProperty("waitingTaskId");
  expect(await e.read(await e.enter(port, sams))).not.toHaveProperty("waitingTaskId");
});

it("#6493: a device that may only read, and an app that doesn't read that bot's kind, are not told of the task", async () => {
  const e = routine();
  const [reads, answers] = [e.device(null, ["read"]), e.device(null)];
  const { port } = await serve(e.record);
  const wren = e.helper("wren");
  e.asks(wren);
  expect(await e.read(await e.enter(port, answers))).toMatchObject({ waitingTaskId: wren.taskId });
  expect(await e.read(await e.enter(port, reads))).not.toHaveProperty("waitingTaskId");
  expect(await e.read(await owner(port, ["codex"]))).not.toHaveProperty("waitingTaskId");
});

it("#6493: after the time limit ended a run and the bot it waited for, the routine's next run asks once, and only that approval is open", async () => {
  const e = routine();
  const { port } = await serve(e.record);
  const me = await owner(port);
  const first = e.helper();
  e.asks(first);
  e.ok("turn.limit", { turnId: e.lead.turnId, blocked: [first.turnId] });
  e.ok("turn.end", { turnId: first.turnId, status: "stopped" });
  e.ok("turn.end", { turnId: e.lead.turnId, status: "stopped" });
  expect(await e.read(me)).toMatchObject({ state: "stopped" });

  const lead = e.next();
  const both = [lead, e.lead];
  expect(await e.read(me, both)).not.toHaveProperty("waitingTaskId");
  const second = e.helper("poppy", {
    startedBy: { botId: "bot-1", ...lead, tool: "message_bot" },
  });
  expect(second.taskId).not.toBe(first.taskId);
  e.asks(second);
  expect(await e.read(me, both)).toMatchObject({ state: "running", waitingTaskId: second.taskId });
  const cards = [first, second].map(({ taskId }) =>
    e.record.snapshot(taskId).requests.map(({ status }) => status),
  );
  expect(cards).toEqual([["closed"], ["open"]]);
});

type E = ReturnType<typeof routine>;
it.each<{ how: string; does: (e: E) => void }>([
  { how: "was asked with no wait", does: (e) => e.asks(e.helper("poppy", { replyBack: true })) },
  {
    how: "is no longer waited for",
    does: (e) => {
      const poppy = e.helper();
      e.ok("handoff.late", { taskId: poppy.taskId });
      e.asks(poppy);
    },
  },
  {
    how: "had its call given up",
    does: (e) => {
      const poppy = e.helper();
      e.ok("handoff.late", { taskId: poppy.taskId, back: true });
      e.asks(poppy);
    },
  },
  { how: "only has a question open", does: (e) => e.asks(e.helper(), "question") },
  {
    how: "asks in a later run there",
    does: (e) => {
      const poppy = e.helper();
      e.ok("turn.end", { turnId: poppy.turnId, status: "stopped" });
      const [sent] = e.ok("message.send", { taskId: poppy.taskId, text: "Go on" });
      const turnId = String(sent?.payload.startsTurn);
      e.ok("turn.begin", { turnId, subscriptionId: "codex" });
      e.asks({ turnId });
    },
  },
  {
    how: "is being stopped",
    does: (e) => {
      const poppy = e.helper();
      e.asks(poppy);
      e.ok("turn.stop", { turnId: poppy.turnId });
    },
  },
  {
    how: "is waited for by a run being stopped",
    does: (e) => {
      e.asks(e.helper());
      e.ok("turn.limit", { turnId: e.lead.turnId });
    },
  },
  {
    how: "had its task archived",
    does: (e) => {
      const poppy = e.helper();
      e.asks(poppy);
      e.ok("task.archive", { taskId: poppy.taskId, stop: true });
    },
  },
])("#6493: a routine's run names no task of a bot that $how", async ({ does }) => {
  const e = routine();
  const { port } = await serve(e.record);
  does(e);
  expect(await e.read(await owner(port))).not.toHaveProperty("waitingTaskId");
});
