// A turn retried after a usage limit keeps what the turn before it made (#4233): a routine, a
// file, a page, a brief, a card proposing one and a card proposing a bot team. Against a whole engine on a manual clock: the scripted agent calls the
// engine's tools, stops on a usage limit, and the person has the run tried again at the reset. The
// agent says what each tool told it, so a test reads those words from the chat.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { scheduleCheckIn } from "../src/tools/schedule-check-in.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// No app may schedule a retry yet; this test's owner may.
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    commandScope: (kind: string) =>
      kind === "turn.retry.schedule" ? "operate" : real.commandScope(kind),
  };
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MESSAGE = "Set up my morning";

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

/** The agent calls `tool` and says what it was told. */
const call = (tool: string, input: Record<string, unknown> = {}): ScriptStep[] => [
  { type: "tool", id: "", tool, input, tell: true },
];

type Attempt = { taskId: string; turnId: string };

/** An engine with the ready bots Ada and Bo, where Ada's turns play the steps each test gives. */
async function engine(permissions: "ask" | "full" = "full") {
  const home = join(tempDir("engine-retry-keeps-"), "home");
  const clock = manualClock();
  clock.advance(10 * HOUR);
  const scripts: ScriptStep[][] = [];
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [] }).capabilities(),
    async openSession(input) {
      // Each turn of the person's message plays the next script, in whichever session it runs; a
      // routine's own run says nothing.
      const turns: ScriptStep[][] = [];
      const session = await new ScriptedAgent({ turns }).openSession(input);
      return {
        subscribe: (listener) => session.subscribe(listener),
        startTurn: (turn) => {
          turns.push(turn.text.includes(MESSAGE) ? (scripts.shift() ?? []) : []);
          return session.startTurn(turn);
        },
        steerTurn: (steer) => session.steerTurn(steer),
        interruptTurn: () => session.interruptTurn(),
        respond: (answer) => session.respond(answer),
        close: () => session.close(),
      };
    },
  };
  let peer!: Peer;
  let port = 0;
  let close = async (): Promise<void> => {};
  const start = async () => {
    const running = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", adapter]]),
      env: {},
      clock,
    });
    close = () => running.close();
    port = running.port;
    peer = await owner(port);
  };
  onTestFinished(() => close());
  await start();

  let ids = 0;
  const asked = async (
    t: "command" | "call" | "read",
    kind: string,
    payload: Frame,
  ): Promise<Frame> => {
    const id = `${t}-${++ids}`;
    peer.send({ t, id, kind, payload });
    const answer = await until(peer, (frame) => frame.id === id);
    expect(answer.ok, `${kind}: ${String(answer.reason)}`).toBe(true);
    return answer;
  };
  const command = async (kind: string, payload: Frame) =>
    (await asked("command", kind, payload)).made as string[];
  const read = async (kind: string, payload: Frame) => (await asked("read", kind, payload)).value;

  peer.send({ t: "follow", stream: "shell" });
  // Nothing waits for a card unless a test has Ada ask: what a call finds is the same either way.
  const ada = { name: "Ada", job: "", agent: "codex", permissions };
  const [botId] = await command("bot.create", ada);
  await command("bot.create", { ...ada, name: "Bo" });
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).filter((each) => each.status === "ready").length === 2,
  );
  peer.send({ t: "unfollow", stream: "shell" });

  /** The task as the engine holds it, once `turns` turns of it have ended. */
  const task = async (taskId: string, turns = 0) => {
    peer.send({ t: "follow", stream: "task", taskId });
    let shown!: Frame;
    for (;;) {
      const frame = await until(
        peer,
        (each) =>
          each.taskId === taskId &&
          (each.t === "task.snapshot" ||
            (each.t === "task.events" &&
              (each.events as Frame[]).some((event) => event.kind === "turn.ended"))),
      );
      if (frame.t === "task.snapshot") shown = frame;
      else {
        peer.send({ t: "unfollow", stream: "task", taskId });
        peer.send({ t: "follow", stream: "task", taskId });
        continue;
      }
      const ended = (shown.turns as Frame[]).filter(
        (turn) => turn.status !== "queued" && turn.status !== "running",
      );
      if (ended.length >= turns) break;
    }
    peer.send({ t: "unfollow", stream: "task", taskId });
    return {
      messages: shown.messages as Frame[],
      turns: shown.turns as Frame[],
      items: shown.items as Frame[],
      requests: shown.requests as Frame[],
    };
  };

  const numbered = (steps: ScriptStep[]) =>
    steps.map((step, index) => (step.type === "tool" ? { ...step, id: `call-${index}` } : step));
  /** The steps, then the usage limit, whose reset is `after` from now. */
  const limited = (steps: ScriptStep[], after: number): ScriptStep[] => [
    ...numbered(steps),
    {
      type: "end",
      outcome: "failed",
      failure: { kind: "usage_limit", resetsAt: new Date(clock.now() + after).toISOString() },
    },
  ];
  const lastTurn = async (taskId: string, turns: number): Promise<Attempt> => {
    const { turns: held } = await task(taskId, turns);
    expect(held).toHaveLength(turns);
    return { taskId, turnId: String(held.at(-1)!.id) };
  };

  /** The person's message in a new task, or in `taskId`, whose run plays `steps`. */
  const send = async (steps: ScriptStep[], options: { taskId?: string; limit?: number } = {}) => {
    const { limit } = options;
    const taskId = options.taskId ?? (await command("task.create", { botId }))[0]!;
    const before = (await task(taskId)).turns.length;
    scripts.push(limit === undefined ? numbered(steps) : limited(steps, limit));
    await command("message.send", { taskId, text: MESSAGE });
    return lastTurn(taskId, before + 1);
  };
  /** The run, stopped on a usage limit whose reset is `after` from then, tried again at it. */
  const retry = async (
    { taskId, turnId }: Attempt,
    steps: ScriptStep[],
    options: { after?: number; limit?: number } = {},
  ) => {
    const { after = MINUTE, limit } = options;
    const { turns } = await task(taskId);
    await command("turn.retry.schedule", { turnId });
    // The reset comes with the clock, so a second limit's own reset counts from then.
    scripts.push(limit === undefined ? numbered(steps) : limited(steps, after + limit));
    clock.advance(after);
    const tried = await lastTurn(taskId, turns.length + 1);
    const shown = await task(taskId);
    expect(shown.turns.at(-1)).toMatchObject({ retryOf: turnId });
    return tried;
  };
  const restart = async () => {
    await close();
    await start();
  };

  /** Files the person sends in the task, each by its text; their ids. */
  const give = async (taskId: string, texts: string[]) => {
    const files: string[] = [];
    const value = async (kind: string, payload: Frame) =>
      (await asked("call", kind, payload)).value as Record<string, string>;
    for (const text of texts) {
      const bytes = Buffer.from(text);
      const size = bytes.length;
      const { uploadId } = await value("file.put.begin", { taskId, name: `${text}.txt`, size });
      const piece = { uploadId, offset: 0, bytes: bytes.toString("base64") };
      await value("file.put.piece", piece);
      files.push((await value("file.put.end", { uploadId })).fileId!);
    }
    const before = (await task(taskId)).turns.length;
    await command("message.send", { taskId, text: "Here.", files });
    await task(taskId, before + 1);
    return files;
  };

  return {
    botId,
    command,
    read,
    send,
    give,
    retry,
    /** Allows the next card the task puts up, on a connection of its own; the card's words. */
    async allow(taskId: string): Promise<string> {
      const other = await owner(port);
      other.send({ t: "follow", stream: "task", taskId });
      for (;;) {
        const frame = await other.next();
        const cards =
          frame.t === "task.snapshot"
            ? (frame.requests as Frame[])
            : frame.t === "task.events"
              ? (frame.events as Frame[])
                  .filter((event) => event.kind === "request.changed")
                  .map((event) => event.payload as Frame)
              : [];
        const card = cards.find((each) => each.status === "open");
        if (card === undefined) continue;
        const { turnId, prompt } = card;
        const answer = { optionId: "allow_once" };
        const payload = { turnId, requestId: card.requestId ?? card.id, answer };
        other.send({ t: "command", id: "allow", kind: "request.answer", payload });
        expect(await until(other, (each) => each.id === "allow")).toMatchObject({ ok: true });
        return String(prompt);
      }
    },
    restart,
    task,
    /** Writes a file in the bot's own folder. */
    write(path: string, text: string) {
      const at = join(home, "bots", botId!, path);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, text);
    },
    /** What the bot was told, in order: the words it said after each call. */
    told: async (taskId: string) =>
      (await task(taskId)).messages
        .filter((each) => each.role === "bot" && !each.file && !each.brief)
        .map((each) => String(each.text)),
    /** The engine's own lines in the chat. */
    lines: async (taskId: string) =>
      (await task(taskId)).messages
        .filter((each) => each.role === "system" && String(each.text).includes("scheduled"))
        .map((each) => String(each.text)),
    /** The tool calls of one turn, as its rows are recorded. */
    rows: async ({ taskId, turnId }: Attempt) =>
      (await task(taskId)).items
        .filter((each) => each.turnId === turnId)
        .map(({ status, engineTool, engineTitle, existed }) => ({
          status,
          engineTool,
          engineTitle,
          existed,
        })),
    routines: async () => ((await read("checkins.list", {})) as { checkIns: Frame[] }).checkIns,
    files: async (taskId: string) =>
      (await task(taskId)).messages.flatMap((each) => (each.file ? [each.file as Frame] : [])),
    /** The cards proposing a brief on a schedule. */
    proposals: async (taskId: string) =>
      (await task(taskId)).messages.filter(
        (each) => (each.line as Frame | undefined)?.kind === "brief-proposed",
      ),
    /** The cards proposing a bot team. */
    teamCards: async (taskId: string) =>
      (await task(taskId)).messages.filter(
        (each) => (each.line as Frame | undefined)?.kind === "bot-team-proposed",
      ),
    briefs: async (taskId: string) =>
      (await task(taskId)).messages.flatMap((each) => (each.brief ? [each.brief as Frame] : [])),
  };
}

type Engine = Awaited<ReturnType<typeof engine>>;

const PLAN = { text: "Plan the day.", every_minutes: 24 * 60, name: "Morning plan" };
const PAGE = { title: "Trail map", html: "<h1>Trail map</h1>" };
const PROPOSAL = { days: [1, 2, 3, 4, 5], time: "08:00", time_zone: "America/New_York" };
/** A bot team of the engine's two ready bots. */
const TEAM = {
  name: "Homes",
  lead: "Ada",
  bots: [
    { bot: "Ada", role: "Plans the week" },
    { bot: "Bo", role: "Reads the listings" },
  ],
};
const brief = (title: string): ScriptStep[] => [
  ...call("start_brief"),
  ...call("publish_brief", { title, needs_you: [], today: [], overnight: [] }),
];

/** Each thing a run makes: the steps that make it, and how many of it the engine holds. */
const MADE: {
  thing: string;
  setUp?: (e: Engine) => void;
  steps: ScriptStep[];
  held: (e: Engine, taskId: string) => Promise<Frame[]>;
}[] = [
  {
    thing: "a routine",
    steps: call("schedule_check_in", PLAN),
    held: (e) => e.routines(),
  },
  {
    thing: "a file",
    setUp: (e) => e.write("out/trail.md", "# Trail"),
    steps: call("send_file", { path: "out/trail.md", caption: "The trail" }),
    held: (e, taskId) => e.files(taskId),
  },
  {
    thing: "a page",
    steps: call("render_page", PAGE),
    held: (e, taskId) => e.files(taskId),
  },
  {
    thing: "a brief",
    steps: brief("Tuesday"),
    held: (e, taskId) => e.briefs(taskId),
  },
  {
    thing: "a card proposing a brief",
    steps: call("propose_brief", PROPOSAL),
    held: (e, taskId) => e.proposals(taskId),
  },
  {
    thing: "a card proposing a bot team",
    steps: call("propose_bot_team", TEAM),
    held: (e, taskId) => e.teamCards(taskId),
  },
];

describe.each(MADE)(
  "a turn retried after a usage limit keeps $thing (#4233)",
  ({ thing, setUp, steps, held }) => {
    it(`#4233: ${thing} made before the limit is the only one after the retry`, async () => {
      const e = await engine();
      setUp?.(e);
      const first = await e.send(steps, { limit: MINUTE });
      const before = await held(e, first.taskId);
      expect(before).toHaveLength(1);
      const shown = (await e.task(first.taskId)).messages.length;

      const tried = await e.retry(first, steps);
      expect(await held(e, first.taskId)).toEqual(before);
      // Each call answered, and what the bot said of each is all that is new in the chat.
      const rows = await e.rows(tried);
      expect(rows.map((row) => row.status)).toEqual(steps.map(() => "completed"));
      expect(rows.at(-1)).toMatchObject({ engineTitle: undefined, existed: true });
      expect((await e.task(first.taskId)).messages).toHaveLength(shown + steps.length);
    });

    it(`#4233: ${thing} is the only one after two retries in a row`, async () => {
      const e = await engine();
      setUp?.(e);
      const first = await e.send(steps, { limit: MINUTE });
      const before = await held(e, first.taskId);
      const once = await e.retry(first, steps, { limit: MINUTE });
      await e.retry(once, steps);
      expect(before).toHaveLength(1);
      expect(await held(e, first.taskId)).toEqual(before);
    });

    it(`#4233: ${thing} is the only one when the engine restarts before the retry`, async () => {
      const e = await engine();
      setUp?.(e);
      const first = await e.send(steps, { limit: MINUTE });
      const before = await held(e, first.taskId);
      await e.restart();
      await e.retry(first, steps);
      expect(before).toHaveLength(1);
      expect(await held(e, first.taskId)).toEqual(before);
    });

    it(`#4233: ${thing} is made again when the person sends the message again`, async () => {
      const e = await engine();
      setUp?.(e);
      const first = await e.send(steps, { limit: MINUTE });
      // Try again on a failed run is the same: a new message, whose run is no retry.
      await e.send(steps, { taskId: first.taskId });
      expect(await held(e, first.taskId)).toHaveLength(2);
    });
  },
);

describe("a routine a retried turn made before (#4233)", () => {
  it("#4233: the bot is told of the routine in the words it got when it made it, and the chat has one line", async () => {
    const e = await engine();
    const steps = call("schedule_check_in", PLAN);
    const first = await e.send(steps, { limit: MINUTE });
    await e.retry(first, steps);
    const [one, two] = await e.told(first.taskId);
    expect(one).toMatch(/^Scheduled the check-in \S+\. Its first run is at .+\.\n/);
    expect(two).toBe(one);
    expect(await e.lines(first.taskId)).toHaveLength(1);
  });

  it("#4233: the same routine made twice on purpose stays two, and a retry finds each once", async () => {
    const e = await engine();
    const step = call("schedule_check_in", PLAN);
    const first = await e.send([...step, ...step], { limit: MINUTE });
    expect(await e.routines()).toHaveLength(2);
    await e.retry(first, [...step, ...step, ...step]);
    const told = await e.told(first.taskId);
    expect(told.slice(2, 4)).toEqual(told.slice(0, 2));
    expect(new Set(told).size).toBe(3);
    expect(await e.routines()).toHaveLength(3);
  });

  it("#4233: a routine with another message, schedule, name or place to run is new", async () => {
    const e = await engine();
    const first = await e.send(call("schedule_check_in", PLAN), { limit: MINUTE });
    await e.retry(first, [
      ...call("schedule_check_in", { ...PLAN, text: "Plan the week." }),
      ...call("schedule_check_in", { ...PLAN, every_minutes: 12 * 60 }),
      ...call("schedule_check_in", { ...PLAN, name: "Evening plan" }),
      ...call("schedule_check_in", { ...PLAN, new_task_each_time: true }),
    ]);
    expect(await e.routines()).toHaveLength(5);
  });

  it.each([
    ["left out, then empty", PLAN, { ...PLAN, files: [] }],
    ["empty, then left out", { ...PLAN, files: [] }, PLAN],
  ])(
    "#6571: no files is one ask however it is said (%s): a retry makes one routine",
    async (_, a, b) => {
      const e = await engine();
      const first = await e.send(call("schedule_check_in", a), { limit: MINUTE });
      await e.retry(first, call("schedule_check_in", b));
      const [one, two] = await e.told(first.taskId);
      expect(two).toBe(one);
      expect(await e.routines()).toHaveLength(1);
    },
  );

  it("#6571: a retry finds a routine with the same files in the same order, and no other", async () => {
    const e = await engine();
    const [taskId] = await e.command("task.create", { botId: e.botId });
    const [a, b] = await e.give(taskId!, ["one", "two"]);
    const plan = (files: unknown[]) => call("schedule_check_in", { ...PLAN, files });
    const first = await e.send(plan([a, b]), { taskId: taskId!, limit: MINUTE });
    await e.retry(first, [...plan([a, b]), ...plan([b, a]), ...plan([a]), ...plan([])]);
    expect(await e.routines()).toHaveLength(4);
  });

  it("#4233: a routine found counts against no limit: a retry finds each of the most a bot may schedule", async () => {
    const e = await engine();
    const steps = Array.from({ length: 10 }, (_, index) =>
      call("schedule_check_in", { ...PLAN, name: `Plan ${index}` }),
    ).flat();
    const first = await e.send(steps, { limit: MINUTE });
    const tried = await e.retry(first, steps);
    expect((await e.rows(tried)).map((row) => row.status)).toEqual(steps.map(() => "completed"));
    expect(await e.routines()).toHaveLength(10);
  });

  it("#4233: a one-time routine whose time came while the run waited is found, not refused as past", async () => {
    const e = await engine();
    const at = new Date(10 * HOUR + 30 * MINUTE).toISOString();
    const steps = call("schedule_check_in", { text: "Call home.", at, new_task_each_time: true });
    const first = await e.send(steps, { limit: HOUR });
    await e.retry(first, steps, { after: HOUR });
    const [one, two] = await e.told(first.taskId);
    expect(two).toBe(one);
    expect(await e.routines()).toHaveLength(1);
  });

  it("#4233: a routine the person changed stays as they left it, and the bot is told", async () => {
    const e = await engine();
    const steps = call("schedule_check_in", PLAN);
    const first = await e.send(steps, { limit: MINUTE });
    const [{ id }] = (await e.routines()) as [Frame];
    await e.command("checkin.update", { checkInId: id, name: "My plan", text: "Plan my day." });
    const before = await e.read("checkin.get", { checkInId: id });
    await e.retry(first, steps);
    expect(await e.routines()).toHaveLength(1);
    expect(await e.read("checkin.get", { checkInId: id })).toEqual(before);
    expect((await e.told(first.taskId)).at(-1)).toBe(
      `You already scheduled the check-in ${String(id)}. It has been changed since: leave it as it is.`,
    );
  });

  it("#4233: a routine the person turned off stays off, and the bot is told", async () => {
    const e = await engine();
    const steps = call("schedule_check_in", PLAN);
    const first = await e.send(steps, { limit: MINUTE });
    const [{ id }] = (await e.routines()) as [Frame];
    await e.command("checkin.disable", { checkInId: id });
    await e.retry(first, steps);
    expect(await e.routines()).toMatchObject([{ id, enabled: false, pausedReason: "person" }]);
    expect((await e.told(first.taskId)).at(-1)).toBe(
      `You already scheduled the check-in ${String(id)}. It has been turned off since: leave it off.`,
    );
  });

  it.each([
    ["just now", MINUTE],
    ["too long ago to put back", 3 * HOUR],
  ])(
    "#4233: a routine the person deleted %s isn't made again, and the bot is told",
    async (_, after) => {
      const e = await engine();
      const steps = call("schedule_check_in", PLAN);
      const first = await e.send(steps, { limit: after });
      const [{ id }] = (await e.routines()) as [Frame];
      await e.command("checkin.remove", { checkInId: id });
      await e.retry(first, steps, { after });
      expect(await e.routines()).toEqual([]);
      expect((await e.told(first.taskId)).at(-1)).toBe(
        `You already scheduled the check-in ${String(id)}. It has been removed since: don't schedule it again.`,
      );
    },
  );
});

describe("a file a retried turn sent before (#4233)", () => {
  const send = (path: string, more: Record<string, unknown> = {}) =>
    call("send_file", { path, ...more });

  it("#4233: the bot gets the first file's link, as if it had sent it", async () => {
    const e = await engine();
    e.write("out/trail.md", "# Trail");
    const first = await e.send(send("out/trail.md"), { limit: MINUTE });
    await e.retry(first, send("out/trail.md"));
    const [one, two] = await e.told(first.taskId);
    const [file] = await e.files(first.taskId);
    expect(one).toContain(`/${String(file!.id)}`);
    expect(two).toBe(one);
  });

  it("#4233: the same file sent twice on purpose stays two, and a retry finds each once", async () => {
    const e = await engine();
    e.write("out/trail.md", "# Trail");
    const step = send("out/trail.md");
    const first = await e.send([...step, ...step], { limit: MINUTE });
    const before = await e.files(first.taskId);
    expect(before).toHaveLength(2);
    await e.retry(first, [...step, ...step, ...step]);
    const told = await e.told(first.taskId);
    expect(told.slice(2, 4)).toEqual(told.slice(0, 2));
    const after = await e.files(first.taskId);
    expect(after.slice(0, 2)).toEqual(before);
    expect(after).toHaveLength(3);
  });

  it("#4233: a file of the same name with other contents is sent", async () => {
    const e = await engine();
    e.write("out/trail.md", "# Trail");
    const first = await e.send(send("out/trail.md"), { limit: MINUTE });
    e.write("out/trail.md", "# Trail, with the bridge closed");
    await e.retry(first, send("out/trail.md"));
    expect((await e.files(first.taskId)).map((file) => file.name)).toEqual([
      "trail.md",
      "trail.md",
    ]);
  });

  it("#4233: a file of the same contents under another name is sent", async () => {
    const e = await engine();
    e.write("out/trail.md", "# Trail");
    e.write("out/route.md", "# Trail");
    const first = await e.send(send("out/trail.md"), { limit: MINUTE });
    await e.retry(first, send("out/route.md"));
    expect((await e.files(first.taskId)).map((file) => file.name)).toEqual([
      "trail.md",
      "route.md",
    ]);
  });

  it("#4233: a page with another title or other contents is published", async () => {
    const e = await engine();
    const first = await e.send(call("render_page", PAGE), { limit: MINUTE });
    await e.retry(first, [
      ...call("render_page", { ...PAGE, title: "Bridge map" }),
      ...call("render_page", { ...PAGE, html: "<h1>Trail map, revised</h1>" }),
    ]);
    expect(await e.files(first.taskId)).toHaveLength(3);
  });

  it("#4233: a page that revises another is the same only when it revises the same page", async () => {
    const e = await engine();
    const first = await e.send([
      ...call("render_page", PAGE),
      ...call("render_page", { ...PAGE, title: "Bridge map" }),
    ]);
    const [trail, bridge] = (await e.files(first.taskId)).map((file) => String(file.id));
    const revised = { title: "New map", html: "<h1>New map</h1>" };
    const steps = call("render_page", { ...revised, revises: trail });
    const limited = await e.send(steps, { taskId: first.taskId, limit: MINUTE });
    await e.retry(limited, [
      ...steps,
      ...call("render_page", { ...revised, revises: bridge }),
      ...call("render_page", revised),
    ]);
    expect((await e.files(first.taskId)).slice(2).map((file) => file.updates)).toEqual([
      trail,
      bridge,
      undefined,
    ]);
  });

  it("#4233: a document's other format, sent by the retry, joins the format sent before the limit", async () => {
    const e = await engine();
    e.write("out/trail.md", "# Trail");
    e.write("out/trail.txt", "Trail");
    const named = { document: "Trail report" };
    const first = await e.send(send("out/trail.md", named), { limit: MINUTE });
    await e.retry(first, [...send("out/trail.md", named), ...send("out/trail.txt", named)]);
    const files = await e.files(first.taskId);
    expect(files.map((file) => file.name)).toEqual(["trail.md", "trail.txt"]);
    expect(files[1]!.document).toEqual(files[0]!.document);
  });
});

describe("a brief a retried turn published before (#4233)", () => {
  const KEPT =
    "Your brief is already published in this task, from before the usage limit. " +
    "Don't write or publish it again.";

  it("#4233: both brief tools tell the retry that its brief is published, and one written differently isn't a second", async () => {
    const e = await engine();
    const first = await e.send(brief("Tuesday"), { limit: MINUTE });
    await e.retry(first, brief("Tuesday, in short"));
    expect(await e.briefs(first.taskId)).toMatchObject([{ title: "Tuesday" }]);
    expect((await e.told(first.taskId)).slice(2)).toEqual([KEPT, KEPT]);
  });

  it("#4233: a run still publishes once: its second brief is refused, and its retry keeps the one", async () => {
    const e = await engine();
    const [start, publish] = brief("Tuesday") as [ScriptStep, ScriptStep];
    const first = await e.send([start, publish, publish], { limit: MINUTE });
    expect((await e.rows(first)).map((row) => row.status)).toEqual([
      "completed",
      "completed",
      "failed",
    ]);
    await e.retry(first, [start, publish, publish]);
    expect(await e.briefs(first.taskId)).toHaveLength(1);
  });

  it("#4233: a run that stopped before it published has its brief from the retry", async () => {
    const e = await engine();
    const [start] = brief("Tuesday") as [ScriptStep];
    const first = await e.send([start], { limit: MINUTE });
    await e.retry(first, brief("Tuesday"));
    expect(await e.briefs(first.taskId)).toHaveLength(1);
  });
});

it("#4322: a bot team the person saved isn't proposed again by a retry, and the bot is told", async () => {
  const e = await engine();
  const steps = call("propose_bot_team", TEAM);
  const first = await e.send(steps, { limit: MINUTE });
  const [card] = await e.teamCards(first.taskId);
  const { proposalId } = card!.line as Frame;
  await e.command("botTeam.create", {
    ...{ name: "Homes", leadBotId: e.botId },
    members: [{ botId: e.botId }, { botId: "bo" }],
    proposal: { messageId: card!.id, proposalId },
  });
  await e.retry(first, steps);
  expect(await e.teamCards(first.taskId)).toHaveLength(1);
  expect((await e.told(first.taskId)).at(-1)).toBe(
    "The person has already saved the card in this chat. Don't propose it again.",
  );
});

describe("a brief on a schedule a retried turn proposed before (#4233)", () => {
  const steps = call("propose_brief", PROPOSAL);

  it("#4233: the bot is told it showed the card already", async () => {
    const e = await engine();
    const first = await e.send(steps, { limit: MINUTE });
    await e.retry(first, steps);
    const [one, two] = await e.told(first.taskId);
    expect(one).toMatch(/^The card is in this chat\./);
    expect(two).toBe("You already showed this card in this chat.");
  });

  it("#4233: a card another proposal took the place of is shown again, as the newest", async () => {
    const e = await engine();
    const later = call("propose_brief", { ...PROPOSAL, time: "09:00" });
    const first = await e.send([...steps, ...later], { limit: MINUTE });
    await e.retry(first, steps);
    expect((await e.proposals(first.taskId)).map((each) => (each.line as Frame).time)).toEqual([
      "08:00",
      "09:00",
      "08:00",
    ]);
  });

  it("#4233: the same card shown twice on purpose stays two, and a retry finds each once", async () => {
    const e = await engine();
    const first = await e.send([...steps, ...steps], { limit: MINUTE });
    await e.retry(first, [...steps, ...steps]);
    expect(await e.proposals(first.taskId)).toHaveLength(2);
  });

  it("#4233: a card the person confirmed isn't proposed again, and the bot is told", async () => {
    const e = await engine();
    const first = await e.send(steps, { limit: MINUTE });
    const [card] = await e.proposals(first.taskId);
    const { botId, proposalId } = card!.line as Frame;
    const { days, time, time_zone: timeZone } = PROPOSAL;
    await e.command("checkin.create", {
      botId,
      taskId: first.taskId,
      name: "Morning brief",
      text: "Write my brief.",
      schedule: { kind: "cron", expression: "0 8 * * 1-5", timeZone },
      target: "one-task",
      purpose: "brief",
      reads: [{ kind: "tasks" }],
      deliver: { chat: true, phone: false },
      proposal: { messageId: card!.id, proposalId, days, time, timeZone },
    });
    await e.retry(first, steps);
    expect(await e.proposals(first.taskId)).toHaveLength(1);
    expect((await e.told(first.taskId)).at(-1)).toBe(
      "The person has already confirmed the card in this chat. Don't propose it again.",
    );
  });

  it("#4233: a proposal at another time shows its own card", async () => {
    const e = await engine();
    const first = await e.send(steps, { limit: MINUTE });
    await e.retry(first, call("propose_brief", { ...PROPOSAL, time: "07:30" }));
    expect(await e.proposals(first.taskId)).toHaveLength(2);
  });
});

it("#4168: a routine an earlier attempt made isn't refused before its card, however often that is checked", () => {
  const found = new Set<string>();
  /** A call in the turn `now`, whose bot may schedule no more, after `before` scheduled the plan. */
  const check = (now: { id: string; retryOf?: string }) => {
    const state = {
      runningTurn: () => now,
      turn: () => undefined,
      receipt: (id: string) =>
        /:before:[0-9a-f]+:1$/.test(id) ? { status: "accepted", made: ["plan"] } : undefined,
    };
    const context = {
      botId: "ada",
      taskId: "task",
      record: { view: (read: (given: unknown) => unknown) => read(state) },
      startedThisTurn: () => ({ count: 0, found }),
      refusal: () => "No more routines.",
    };
    return scheduleCheckIn.refusal?.(PLAN, context as unknown as ToolContext);
  };
  const retry = { id: "retry", retryOf: "before" };
  expect(check(retry)).toBeUndefined();
  expect(check(retry)).toBeUndefined();
  expect(check({ id: "other" })).toBe("No more routines.");
  // Found by a call that ran: the next one asks for a second routine.
  found.add("plan");
  expect(check(retry)).toBe("No more routines.");
});

describe("a message a retried turn sent to its own task before (#4327)", () => {
  it.each([
    ["asks before changes", "ask"],
    ["runs without asking", "full"],
  ] as const)(
    "#4327: when its bot %s, a retry sends nothing it sent already, asks nothing for it, and its next message is its first",
    async (_, permissions) => {
      const e = await engine(permissions);
      // Named by the person, so no turn elsewhere is told the words this test's scripts go by.
      const [chat] = (await e.command("task.create", { botId: e.botId })) as [string];
      await e.command("task.rename", { taskId: chat, title: "Garden" });
      const plan = { handoff: "background", title: "Garden plan", message: "Plan the beds." };
      await e.send(call("start_task", plan), { taskId: chat });
      const garden = /^Started task (\S+)\.$/.exec((await e.told(chat))[0]!)![1]!;
      const sent = async () =>
        (await e.task(garden)).messages
          .filter((each) => each.role === "person")
          .slice(1)
          .map((each) => each.text);
      const cards = async () => (await e.task(chat)).requests.map((each) => each.prompt);
      const water = call("message_task", { task_id: garden, message: "Water the beds." });
      const seeds = call("message_task", { task_id: garden, message: "Order the seeds." });

      // The same words twice on purpose: the first runs with no card, the second asks.
      const sending = e.send([...water, ...water], { taskId: chat, limit: MINUTE });
      const asked =
        permissions === "ask" ? ["Send a message to its task “Garden plan”: Water the beds."] : [];
      if (permissions === "ask") expect(await e.allow(chat)).toBe(asked[0]);
      const first = await sending;
      expect(await sent()).toEqual(["Water the beds.", "Water the beds."]);

      const tried = await e.retry(first, [...water, ...water, ...seeds]);
      expect(await sent()).toEqual(["Water the beds.", "Water the beds.", "Order the seeds."]);
      expect(await cards()).toEqual(asked);
      expect((await e.told(chat)).slice(1)).toEqual(
        Array.from({ length: 5 }, () => `Sent to task ${garden}.`),
      );
      expect(await e.rows(tried)).toMatchObject([
        { status: "completed", engineTitle: undefined, existed: true },
        { status: "completed", engineTitle: undefined, existed: true },
        { status: "completed", engineTitle: "Garden plan", existed: undefined },
      ]);
    },
  );
});
