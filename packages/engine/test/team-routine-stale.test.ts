// A routine a bot scheduled in its bot team's chat, once that team or that chat has changed (#6496):
// it sends nothing and asks no bot. Through whole engines with scripted agents: the bot schedules it
// with its own tool, the engine starts again, and the scheduler's own timer finds it due.
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  ScriptedAgent,
  type AgentAdapter,
  type ScriptStep,
  type TurnInput,
} from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine, type Engine } from "../src/index.ts";
import { briefTurnText, replyTurnText } from "../src/turns/handoff.ts";
import { MAX_ASKED_CHARS } from "../src/wire/frames.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const CHANGED =
  "The team or its chat changed. Check the original team chat before running this routine again.";
const HOUR = 3_600_000;
/** What the routine of the team's chat says, and the one of a chat of the lead's own. */
const TEAM_WORDS = "Ask June to count the boxes.";
const OWN_WORDS = "Look at the weather.";
const AT_WORK = ["queued", "running", "waiting"];

const schedule = (text: string): ScriptStep => ({
  ...{ type: "tool", id: "schedule", tool: "schedule_check_in" },
  input: { text, every_minutes: 60 },
});
const ASK_JUNE: ScriptStep = {
  ...{ type: "tool", id: "ask-june", tool: "message_bot" },
  input: { bot: "June", message: "How many boxes?" },
};
/** A question that keeps a run at work until the person answers. */
const HOLD: ScriptStep = {
  ...{ type: "ask", id: "hold", kind: "question", prompt: "Which shelf?" },
  options: [{ id: "top", label: "Top" }],
};

/**
 * An engine with the ready bots Pip, June and Otto, and the team Homes of the first two, led by Pip.
 * Pip has `permissions`. A run plays the steps `plays` has for words it was given: a routine's come
 * inside the engine's own note about them.
 */
async function homes(permissions: "full" | "ask" = "full", roles: Record<string, string> = {}) {
  const home = join(tempDir("engine-team-routine-"), "home");
  const clock = manualClock();
  /** Whose program was given what, in order. */
  const given: (TurnInput & { bot: string; instructions: string; context: string })[] = [];
  const plays: Record<string, ScriptStep[] | ((turn: TurnInput) => ScriptStep[])> = {
    "Schedule the team's": [schedule(TEAM_WORDS)],
    "Schedule your own": [schedule(OWN_WORDS)],
    [TEAM_WORDS]: [ASK_JUNE],
    "Hold on": [HOLD],
  };
  const agent: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          given.push({
            ...turn,
            bot: basename(input.cwd),
            instructions: input.instructions,
            context: turn.context ?? "",
          });
          const key = Object.keys(plays).find((words) => turn.text.includes(words));
          const play = key === undefined ? undefined : plays[key];
          const steps = typeof play === "function" ? play(turn) : play;
          turns.push(steps ?? [{ type: "say", pieces: ["Done."] }]);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (request) => session.respond(request),
        close: () => session.close(),
      };
    },
  };
  let engine: Engine | undefined;
  let peer: Peer;
  const start = async () => {
    const agents = new Map([["codex", agent]]);
    engine = await startEngine({ home, ownerSecret: SECRET, env: {}, clock, agents });
    peer = await owner(engine.port);
  };
  onTestFinished(() => engine?.close());
  await start();

  let ids = 0;
  const answerTo = async (frame: Frame): Promise<Frame> => {
    const id = `c-${++ids}`;
    peer.send({ ...frame, id });
    for (;;) {
      const next = await peer.next();
      if (next.id === id) return next;
    }
  };
  /** Why a command is refused; undefined when it isn't. */
  const refused = async (kind: string, payload: Frame) => {
    const { ok, reason } = await answerTo({ t: "command", kind, payload });
    return ok === true ? undefined : reason;
  };
  const command = async (kind: string, payload: Frame): Promise<string> => {
    const answer = await answerTo({ t: "command", kind, payload });
    expect(answer, kind).toMatchObject({ ok: true });
    return (answer.made as string[])[0]!;
  };
  const read = async (kind: string, payload: Frame): Promise<Frame> => {
    const answer = await answerTo({ t: "read", kind, payload });
    expect(answer, kind).toMatchObject({ ok: true });
    return answer.value as Frame;
  };
  /** Drain anything still on its way from an earlier follow before taking a new snapshot. */
  const fresh = async () => {
    peer.send({ t: "ping" });
    while ((await peer.next()).t !== "pong") {
      // All earlier frames belong to the previous subscription.
    }
  };
  /** Take the initial snapshot or the first later one that shows the recorded change. */
  const shown = async (stream: Frame, is: (frame: Frame) => boolean): Promise<Frame> => {
    await fresh();
    peer.send({ t: "follow", ...stream });
    let frame = await peer.next();
    while (!is(frame)) frame = await peer.next();
    peer.send({ t: "unfollow", ...stream });
    return frame;
  };
  const shell = (is: (frame: Frame) => boolean = () => true) =>
    shown({ stream: "shell" }, (frame) => frame.t === "shell" && is(frame));
  const tasks = async () => (await shell()).tasks as Frame[];
  const inTask = (taskId: string) =>
    shown({ stream: "task", taskId }, (f) => f.t === "task.snapshot" && f.taskId === taskId);

  const bots: Record<string, string> = {};
  for (const name of ["Pip", "June", "Otto"]) {
    const asks = name === "Pip" ? permissions : "full";
    bots[name] = await command("bot.create", { name, job: "", agent: "codex", permissions: asks });
  }
  const ready = await shell(
    (now) => (now.bots as Frame[]).filter(({ status }) => status === "ready").length === 3,
  );
  expect((ready.bots as Frame[]).filter(({ status }) => status === "ready")).toHaveLength(3);
  const members = (...names: string[]) =>
    names.map((name) => ({ botId: bots[name]!, role: roles[name] ?? "" }));
  const teamId = await command("botTeam.create", {
    ...{ name: "Homes", leadBotId: bots.Pip!, route: "lead" },
    members: members("Pip", "June"),
  });
  const chat = await command("botTeam.chat", { teamId });
  const says = (taskId: string, text: string) => command("message.send", { taskId, text });

  /** Waits until no bot has anything to do. */
  const quiet = async () => {
    const active = (now: Frame) =>
      (now.tasks as Frame[]).filter(({ status }) => AT_WORK.includes(String(status)));
    const last = await shell((now) => active(now).length === 0);
    expect(active(last)).toEqual([]);
  };
  /** The request open in the task, once there is one. */
  const asked = async (taskId: string) => {
    await shell((now) => {
      const task = (now.tasks as Frame[]).find(({ id }) => id === taskId);
      return ((task?.openRequests ?? []) as Frame[]).length > 0;
    });
    const { requests } = await inTask(taskId);
    const open = (requests as Frame[]).find(({ status }) => status === "open");
    expect(open).toBeDefined();
    return open!;
  };
  const answers = async (taskId: string, optionId: string) => {
    const { turnId, id: requestId } = await asked(taskId);
    await command("request.answer", { turnId, requestId, answer: { optionId } });
  };
  const routines = async () => (await read("checkins.list", {})).checkIns as Frame[];
  const runs = async (checkInId: string) =>
    (await read("checkin.runs", { checkInId })).runs as Frame[];
  const routine = (checkInId: string) => read("checkin.get", { checkInId });
  /** Has Pip schedule a routine in the task, as the person asks there; its id. */
  const schedules = async (taskId: string, words: string) => {
    const before = (await routines()).map(({ id }) => id);
    await says(taskId, words);
    if (permissions === "ask") await answers(taskId, "allow_once");
    await quiet();
    const made = (await routines()).filter(({ id }) => !before.includes(id));
    expect(made).toHaveLength(1);
    // The next one is due after this one.
    clock.advance(1000);
    return String(made[0]!.id);
  };
  /** An hour passes, and the scheduler has fired what was due: `last` is the last of those. */
  const hourTo = async (last: string) => {
    const before = (await runs(last)).length;
    // Followed first: a run recorded after a read of the runs is a frame after that read's answer.
    await fresh();
    peer.send({ t: "follow", stream: "shell" });
    clock.advance(HOUR);
    while ((await runs(last)).length === before) await peer.next();
    peer.send({ t: "unfollow", stream: "shell" });
    expect(await runs(last)).toHaveLength(before + 1);
  };
  const inputsTo = (name: string) => given.filter(({ bot }) => bot === bots[name]);
  const wordsTo = (name: string) => inputsTo(name).map(({ text }) => text);
  return {
    home,
    read,
    ...{ bots, chat, teamId, plays, members, command, refused, says, tasks, inTask, quiet, asked },
    ...{ answers, routines, routine, runs, schedules, hourTo, wordsTo, inputsTo },
    /** What came of the routine's words: who was sent them, and whom that asked. */
    sent: async () => ({
      toLead: wordsTo("Pip").filter((words) => words.includes(TEAM_WORDS)).length,
      toHelper: (await tasks()).filter((task) => task.botId === bots.June && !task.isMain).length,
    }),
    restart: async () => {
      await engine!.close();
      await start();
    },
  };
}
type Homes = Awaited<ReturnType<typeof homes>>;
const NOTHING_SENT = { toLead: 0, toHelper: 0 };

const replaceJune = (e: Homes) =>
  e.command("botTeam.update", {
    ...{ teamId: e.teamId, revision: 1 },
    members: e.members("Pip", "Otto"),
  });
const CHANGES: { change: string; expired?: true; make: (e: Homes) => Promise<unknown> }[] = [
  { change: "its chat was archived", make: (e) => e.command("task.archive", { taskId: e.chat }) },
  { change: "another bot took a place on the team", make: replaceJune },
  {
    change: "another bot leads the team",
    make: (e) =>
      e.command("botTeam.update", { teamId: e.teamId, revision: 1, leadBotId: e.bots.June! }),
  },
  {
    change: "the team was removed",
    expired: true,
    make: (e) => e.command("botTeam.remove", { teamId: e.teamId }),
  },
];

/** Pip's routine in the team's chat, and one in a chat of its own that has the team's name. */
async function scheduled() {
  const e = await homes();
  const inTeam = await e.schedules(e.chat, "Schedule the team's");
  const own = await e.command("task.create", { botId: e.bots.Pip!, title: "Homes" });
  const inOwn = await e.schedules(own, "Schedule your own");
  expect(await e.routine(inTeam)).toMatchObject({ taskId: e.chat, enabled: true, madeBy: "bot" });
  expect(await e.sent()).toEqual(NOTHING_SENT);
  return { ...e, own, inTeam, inOwn };
}

it("#6496: a routine of an unchanged team's chat runs there after a restart, and its lead asks the team", async () => {
  const e = await scheduled();
  await e.restart();
  await e.hourTo(e.inOwn);
  await e.quiet();
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 1 });
  expect(await e.runs(e.inTeam)).toMatchObject([{ status: "sent", taskId: e.chat }]);
  expect(await e.routine(e.inTeam)).toMatchObject({ enabled: true, taskId: e.chat });
  expect(await e.runs(e.inTeam)).toMatchObject([{ turn: { state: "done" } }]);
  expect(await e.runs(e.inOwn)).toMatchObject([{ taskId: e.own, turn: { state: "done" } }]);
  expect(e.wordsTo("June")).toHaveLength(1);
  // The helper gets the question in the brief, before the instruction to answer it.
  const brief = /\n\[[^\]\n]+\]\n([\s\S]*?)\n\n<\/task-history>/.exec(
    e.inputsTo("June")[0]!.context,
  );
  expect(brief?.[1]).toBe("How many boxes?");
  expect(e.wordsTo("Otto")).toEqual([]);
});

it("#6499: after restart a team routine delivers the full brief and file once and pauses when a role changes", async () => {
  const roles = { Pip: "Organize the move", June: "Check the inventory" };
  const e = await homes("full", roles);
  const botId = e.bots.Pip!;
  const helper = e.bots.June!;
  const personal = await e.command("task.create", { botId, title: "Homes" });
  const privateWords = "Keep the spare key at home.";
  await e.says(personal, privateWords);
  await e.quiet();
  const before = await e.inTask(personal);
  expect(before.messages).toMatchObject([{ text: privateWords }, { text: "Done." }]);

  // A person schedules text. The lead sends the file from its own folder at run time.
  const name = "inventory.txt";
  const bytes = Buffer.from("Kitchen: 7\nHall: 2\n");
  writeFileSync(join(e.home, "bots", botId, name), bytes);
  const tail = "\n  Include the hall. Report the total in boxes.\n";
  const text = `  ${TEAM_WORDS}\n`.padEnd(MAX_ASKED_CHARS - tail.length, "Room 1. ") + tail;
  const selection = { taskId: e.chat, teamId: e.teamId, teamRevision: 1, botId };
  const { guard } = await e.read("checkin.team", selection);
  const id = await e.command("checkin.team.create", {
    ...selection,
    guard,
    name: "Inventory",
    text,
    target: "one-task",
    schedule: { kind: "every", ms: HOUR, anchor: HOUR },
  });
  e.plays[TEAM_WORDS] = (turn) => [
    {
      type: "tool",
      id: "inventory",
      tool: "message_bot",
      input: { bot: "June", message: turn.text, files: [name] },
    },
  ];
  const answer = "Nine boxes including the hall.";
  e.plays[briefTurnText] = [{ type: "say", pieces: [answer] }];
  expect(await e.runs(id)).toEqual([]);
  await e.restart();
  await e.hourTo(id);
  await e.quiet();
  expect(await e.runs(id)).toMatchObject([
    { status: "sent", taskId: e.chat, turn: { state: "done" } },
  ]);

  expect(e.inputsTo("June")).toHaveLength(1);
  const given = e.inputsTo("June")[0]!;
  expect(given.instructions).toContain("Your part in it: " + roles.June);
  expect(JSON.stringify(given)).not.toContain(roles.Pip);
  expect(given.context.split(text)).toHaveLength(2);
  expect(given.history).toBeUndefined();
  expect(JSON.stringify(given)).not.toContain(privateWords);
  const path = join(e.home, "bots", helper, "received", name);
  expect(given.files).toMatchObject([{ name, path, fromBot: true }]);
  expect(readFileSync(given.files[0]!.path)).toEqual(bytes);

  expect(e.wordsTo("Pip")).toEqual([privateWords, text, replyTurnText]);
  const lead = e.inputsTo("Pip")[1]!;
  const back = e.inputsTo("Pip")[2]!;
  expect(JSON.stringify([lead, back])).not.toContain(privateWords);
  expect(lead.instructions).toContain("Your part in it: " + roles.Pip);
  expect(lead.instructions).toContain("- June: " + roles.June);
  expect(back.context.split(answer)).toHaveLength(2);
  const children = (await e.tasks()).filter((task) => task.botId === helper && !task.isMain);
  expect(children).toHaveLength(1);
  const childId = String(children[0]!.id);
  expect(await e.inTask(childId)).toMatchObject({
    messages: [{ fromBot: botId, text, files: [{ name, size: bytes.length }] }, { text: answer }],
    turns: [{ id: given.turnId, status: "finished" }],
    requests: [],
  });
  const team = await e.inTask(e.chat);
  expect(team.requests).toEqual([]);
  const messages = team.messages as Frame[];
  const sent = messages.filter((m) => m.checkInId === id);
  const replies = messages.filter((m) => m.fromBot === helper);
  expect(sent).toMatchObject([{ text }]);
  expect(replies).toMatchObject([{ fromTask: childId, text: answer }]);
  expect(team.turns).toMatchObject([
    { id: lead.turnId, messageId: sent[0]!.id, status: "finished" },
    { id: back.turnId, messageId: replies[0]!.id, status: "finished" },
  ]);

  // Reopening at the same slot must not replay the work. Only June's job changes.
  await e.restart();
  await e.quiet();
  expect(await e.runs(id)).toHaveLength(1);
  await e.command("botTeam.update", {
    teamId: e.teamId,
    revision: 1,
    members: [
      { botId, role: roles.Pip },
      { botId: helper, role: "Plan the route" },
    ],
  });
  await e.hourTo(id);
  await e.quiet();
  expect(await e.routine(id)).toMatchObject({ enabled: false, pausedReason: "team" });
  expect(await e.runs(id)).toMatchObject([
    { status: "failed", taskId: null, turnId: null, reason: CHANGED },
    { status: "sent", taskId: e.chat, turn: { state: "done" } },
  ]);
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 1 });
  expect(e.inputsTo("June")).toHaveLength(1);
  expect(e.inputsTo("Pip")).toHaveLength(3);
  expect(e.wordsTo("Otto")).toEqual([]);
  const reopened = await e.inTask(e.chat);
  expect(reopened.messages).toEqual(team.messages);
  expect(reopened.turns).toEqual(team.turns);
  const after = await e.inTask(personal);
  // A snapshot's sequence is engine-wide, even for an untouched task.
  expect(after).toEqual({ ...before, sequence: after.sequence });
});

it.each(CHANGES)(
  "#6496: once $change, a routine due after a restart sends nothing, says why and turns off, and the lead's own goes on",
  async ({ make, expired }) => {
    const e = await scheduled();
    await make(e);
    await e.restart();
    const chats = (await e.tasks()).map(({ id }) => id);
    await e.hourTo(e.inOwn);
    await e.quiet();
    expect({
      sent: await e.sent(),
      runs: (await e.runs(e.inTeam)).map(({ status, taskId, turnId, reason }) => ({
        ...{ status, taskId, turnId, reason },
      })),
      chats: (await e.tasks()).map(({ id }) => id),
    }).toEqual({
      sent: NOTHING_SENT,
      runs: [
        {
          status: "failed",
          taskId: null,
          turnId: null,
          reason: expired
            ? "The original team can no longer be restored. Make a new routine in the team chat you want."
            : CHANGED,
        },
      ],
      chats,
    });
    expect(await e.routine(e.inTeam)).toMatchObject({ enabled: false, nextRunAt: null });

    // Off for good: only the routine of Pip's own chat runs the hour after.
    await e.hourTo(e.inOwn);
    await e.quiet();
    expect(await e.runs(e.inTeam)).toHaveLength(1);
    expect(await e.sent()).toEqual(NOTHING_SENT);
    expect(await e.runs(e.inOwn)).toMatchObject([
      { status: "sent", taskId: e.own },
      { status: "sent", taskId: e.own },
    ]);
    expect(await e.routine(e.inOwn)).toMatchObject({ enabled: true, taskId: e.own });
  },
);

it("#6496: once its chat was deleted, a routine due sends nothing and turns off", async () => {
  const e = await scheduled();
  await e.command("task.delete", { taskId: e.chat });
  await e.restart();
  await e.hourTo(e.inOwn);
  await e.quiet();
  expect(await e.sent()).toEqual(NOTHING_SENT);
  expect(await e.runs(e.inTeam)).toMatchObject([
    // The chat can't come back, so the reason may ask for a new routine instead.
    { status: "failed", taskId: null, turnId: null, reason: expect.stringMatching(/team/i) },
  ]);
  expect(await e.routine(e.inTeam)).toMatchObject({ enabled: false, nextRunAt: null });
});

it.each(CHANGES)(
  "#6496: once $change, Run now and turning the routine on are refused with the reason",
  async ({ make }) => {
    const e = await scheduled();
    await make(e);
    await e.restart();
    const routine = { checkInId: e.inTeam };
    const run = await e.refused("checkin.run", routine);
    await e.quiet();
    await e.command("checkin.disable", routine);
    const enable = await e.refused("checkin.enable", routine);
    expect({ run, enable, sent: await e.sent() }).toEqual({
      ...{ run: CHANGED, enable: CHANGED, sent: NOTHING_SENT },
    });
    expect(await e.runs(e.inTeam)).toEqual([]);
    expect(await e.routine(e.inTeam)).toMatchObject({ enabled: false, nextRunAt: null });
  },
);

it("#6496: a newer chat of the team, and a chat of the lead's with the same name, get nothing of the old chat's routine", async () => {
  const e = await scheduled();
  await e.command("task.archive", { taskId: e.chat });
  const newer = await e.command("botTeam.chat", { teamId: e.teamId });
  const named = (await e.tasks()).filter(({ title }) => title === "Homes").map(({ id }) => id);
  expect(named).toEqual(expect.arrayContaining([newer, e.own]));
  await e.hourTo(e.inOwn);
  await e.quiet();
  expect(await e.sent()).toEqual(NOTHING_SENT);
  expect((await e.inTask(newer)).messages).toEqual([]);
  const own = (await e.inTask(e.own)).messages as Frame[];
  expect(own.filter(({ checkInId }) => checkInId === e.inTeam)).toEqual([]);
  expect(await e.routine(e.inTeam)).not.toMatchObject({ taskId: newer });
});

it("#6496: a routine turned off by its archived chat runs there again once the chat is back and the person turns it on", async () => {
  const e = await scheduled();
  await e.command("task.archive", { taskId: e.chat });
  await e.hourTo(e.inOwn);
  await e.quiet();
  expect(await e.sent()).toEqual(NOTHING_SENT);
  await e.command("task.restore", { taskId: e.chat });
  await e.command("checkin.enable", { checkInId: e.inTeam });
  await e.hourTo(e.inOwn);
  await e.quiet();
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 1 });
  expect((await e.runs(e.inTeam))[0]).toMatchObject({ status: "sent", taskId: e.chat });
});

it.each([
  { how: "the run ahead of it ends", restarts: false },
  { how: "the engine starts again", restarts: true },
])(
  "#6496: a routine's message that waits in the chat as the team changes is never given to the lead when $how",
  async ({ restarts }) => {
    const e = await scheduled();
    await e.says(e.chat, "Hold on");
    await e.asked(e.chat);
    await e.hourTo(e.inOwn);
    expect(await e.runs(e.inTeam)).toMatchObject([{ status: "sent", taskId: e.chat }]);
    expect(await e.sent()).toEqual(NOTHING_SENT);
    await replaceJune(e);
    if (restarts) await e.restart();
    // Asked before the restart, the question stays open, and its answer runs after what waited.
    await e.answers(e.chat, "top");
    await e.quiet();
    expect(await e.sent()).toEqual(NOTHING_SENT);
    expect(await e.runs(e.inTeam)).toMatchObject([
      { turn: { state: "failed", failureMessage: CHANGED } },
    ]);
  },
);

it("#6496: a routine's run at work as the team changes can't ask the bot that left", async () => {
  const e = await scheduled();
  e.plays[TEAM_WORDS] = [HOLD, ASK_JUNE];
  await e.hourTo(e.inOwn);
  const { turnId, id: requestId } = await e.asked(e.chat);
  const ids = { turnId, requestId };
  await replaceJune(e);
  expect(await e.refused("request.answer", { ...ids, answer: { optionId: "top" } })).toBe(CHANGED);
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 0 });
  await e.command("request.skip", ids);
  await e.quiet();
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 0 });
});

it("#6496: a yes to a routine in the team's chat makes none when the team changed while the card waited", async () => {
  const e = await homes("ask");
  await e.says(e.chat, "Schedule the team's");
  await e.asked(e.chat);
  await replaceJune(e);
  await e.answers(e.chat, "allow_once");
  await e.quiet();
  expect(await e.routines()).toEqual([]);
});

it("#6496: a yes to a message from the routine's run sends none when the team changed while the card waited", async () => {
  const e = await homes("ask");
  const inTeam = await e.schedules(e.chat, "Schedule the team's");
  await e.hourTo(inTeam);
  const { turnId, id: requestId } = await e.asked(e.chat);
  const ids = { turnId, requestId };
  await replaceJune(e);
  expect(await e.refused("request.answer", { ...ids, answer: { optionId: "allow_once" } })).toBe(
    CHANGED,
  );
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 0 });
  await e.answers(e.chat, "decline");
  await e.quiet();
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 0 });
});

it("#6496: a full lead cannot send its routine to an outsider, but the person's later request is independent", async () => {
  const e = await scheduled();
  const outside: ScriptStep = {
    type: "tool",
    id: "ask-otto",
    tool: "message_bot",
    input: { bot: "Otto", message: "What day is it?" },
  };
  e.plays[TEAM_WORDS] = [outside];
  await e.hourTo(e.inOwn);
  await e.quiet();
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 0 });
  expect(e.wordsTo("Otto")).toHaveLength(0);
  e.plays["Ask a separate question"] = [outside];
  await e.says(e.chat, "Ask a separate question");
  await e.quiet();
  expect(e.wordsTo("Otto")).toHaveLength(1);
});

it("#6496: Schedule and detail keep the recorded team hold after restart until an explicit valid resume", async () => {
  const e = await scheduled();
  await e.command("task.archive", { taskId: e.chat });
  await e.hourTo(e.inOwn);
  await e.quiet();
  await e.restart();
  const held = {
    id: e.inTeam,
    enabled: false,
    pausedReason: "team",
    lastStatus: "failed",
    lastError: CHANGED,
    nextRunAt: null,
  };
  expect((await e.routines()).find(({ id }) => id === e.inTeam)).toMatchObject(held);
  expect(await e.routine(e.inTeam)).toMatchObject(held);
  expect(await e.routine(e.inOwn)).toMatchObject({ enabled: true, pausedReason: null });
  await e.command("task.restore", { taskId: e.chat });
  await e.command("checkin.enable", { checkInId: e.inTeam });
  expect(await e.routine(e.inTeam)).toMatchObject({ enabled: true, pausedReason: null });
  expect(await e.sent()).toEqual(NOTHING_SENT);
  await e.hourTo(e.inOwn);
  await e.quiet();
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 1 });
});

it("#6762: the schedule approval names the team task where the next run waits to ask its helper", async () => {
  const e = await homes("ask");
  await e.says(e.chat, "Schedule the team's");
  expect(await e.asked(e.chat)).toMatchObject({ taskId: e.chat, routineTarget: "one-task" });
  expect(await e.routines()).toEqual([]);
  await e.answers(e.chat, "allow_once");
  await e.quiet();
  const id = String((await e.routines())[0]!.id);
  await e.hourTo(id);
  expect(await e.runs(id)).toMatchObject([{ taskId: e.chat }]);
  const request = await e.asked(e.chat);
  expect(request.prompt).toContain("June");
  expect(request).not.toHaveProperty("routineTarget");
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 0 });
  await e.answers(e.chat, "decline");
  await e.quiet();
  expect(await e.sent()).toEqual({ toLead: 1, toHelper: 0 });
});

it("#6762: the approval distinguishes a new task from the team chat that asked for it", async () => {
  const e = await homes("ask");
  e.plays["Start fresh"] = [
    {
      type: "tool",
      id: "fresh",
      tool: "schedule_check_in",
      input: { text: OWN_WORDS, every_minutes: 60, new_task_each_time: true },
    },
  ];
  await e.says(e.chat, "Start fresh");
  expect(await e.asked(e.chat)).toMatchObject({ routineTarget: "new-task" });
  await e.answers(e.chat, "allow_once");
  await e.quiet();
  const id = String((await e.routines())[0]!.id);
  await e.hourTo(id);
  await e.quiet();
  const task = (await e.runs(id))[0]!.taskId;
  expect(task).toEqual(expect.any(String));
  expect(task).not.toBe(e.chat);
});
