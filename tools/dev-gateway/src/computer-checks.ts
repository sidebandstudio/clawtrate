// The computer checks: the clawtrate-computer plugin on a real development
// gateway, asserted from the gateway's answers. `pnpm scenarios` runs them on
// an instance of their own started with `--with-plugin clawtrate-computer`,
// whose `botBrowsers` gives Marlow and Pip browsers of their own.
//
// Clients: two paired operators with read and write (the holder and another
// device), a read-only one, and an admin that only revokes. Further operators
// are opened and closed by the checks of a caller that leaves and of a revoked
// viewer. Bots act through the scripted model's browser directives (#browse,
// #browse-read, #browse-slow, #browse-download, #browse-sign-in,
// #browse-account, #browse-busy, #browse-outside).

import { spawnSync } from "node:child_process";
import { browserProcesses, listProcesses } from "./cli.ts";
import type { OperatorSession, GatewayEvent } from "./operator.ts";
import { proofPayload } from "../../../packages/core/src/computer.ts";
import { drainSessions } from "./scenario-check.ts";
import { OTHER_LOOPBACK, OUTSIDE_ADDRESS } from "./scenarios.ts";
import {
  BUSY_TITLE,
  PAGES_RECORD_PATH,
  REFUSED_TITLE,
  SIGNED_IN_TITLE,
  SIGNED_OUT_TITLE,
  SLOW_PAGE_MS,
  type Refusal,
} from "./scripted-pages.ts";

type JsonRecord = Record<string, unknown>;
const rec = (value: unknown): JsonRecord =>
  value !== null && typeof value === "object" ? (value as JsonRecord) : {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class ComputerCheckFailure extends Error {}
function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ComputerCheckFailure(message);
}
const show = (value: unknown) => JSON.stringify(value)?.slice(0, 300) ?? String(value);
function same(actual: unknown, expected: unknown, what: string): void {
  expect(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${what}: expected ${show(expected)}, got ${show(actual)}`,
  );
}

export const COMPUTER_CLIENTS = {
  holder: { scopes: ["operator.read", "operator.write"], caps: ["tool-events"] },
  other: { scopes: ["operator.read", "operator.write"], caps: ["tool-events"] },
  reader: { scopes: ["operator.read"], caps: ["tool-events"] },
  // Only to revoke another device, as a gateway's owner does; it calls none of the plugin's methods.
  admin: {
    scopes: ["operator.read", "operator.write", "operator.admin", "operator.pairing"],
    caps: [],
  },
} as const;
export type ComputerClient = keyof typeof COMPUTER_CLIENTS;

/** The message the plugin blocks a bot's browser call with (plugins/clawtrate-computer). */
export const BLOCKED_WHILE_HELD =
  "A person has control of this bot's browser. Wait until they give it back.";
const CONTROL_EVENT = "plugin.clawtrate-computer.control";
const GENERATION = /^[0-9a-f]{32}$/;
/** What the sign-in page says once the person's input has reached it. */
const SIGNED_IN = "Signed in: yes. Clicks: 1. Name: scripted reader. Scrolled: yes.";

export type ComputerContext = {
  clients: Record<ComputerClient, OperatorSession>;
  /** Open one more read-and-write operator, which the check closes itself. */
  openExtra(label: string): Promise<OperatorSession>;
  gatewayPort: number;
  /** The scripted pages' origin, `http://127.0.0.1:<port>`. */
  pagesOrigin: string;
  /** The instance's state folder, which names its browser's profiles in their processes' arguments. */
  stateDir: string;
  /** The two bots with browsers of their own, and each one's debugging port. */
  bots: { id: string; cdpPort: number }[];
  /** How long a lease or view lives without renewal, as configured. */
  renewTimeoutMs: number;
  drainTimeoutMs: number;
};

type ToolCall = {
  name: string;
  args: JsonRecord;
  isError: boolean;
  text: string;
  details: JsonRecord;
};
type BotRun = { state: string; calls: ToolCall[]; reply: string };

/** What one bot run did: its end, its tool calls with their results, its final text. */
async function botRun(op: OperatorSession, key: string, message: string): Promise<BotRun> {
  const sent = await op.send(key, message);
  const runId = String(sent.runId);
  const end = await op.terminal(runId, 120_000);
  await sleep(300);
  const calls: ToolCall[] = [];
  for (const event of op.runEvents(runId)) {
    const payload = rec(event.payload);
    if (event.event !== "agent" || payload.stream !== "tool") continue;
    const data = rec(payload.data);
    if (data.phase === "start") {
      calls.push({
        name: String(data.name),
        args: rec(data.args),
        isError: false,
        text: "",
        details: {},
      });
    } else if (data.phase === "result") {
      const call = calls.at(-1);
      if (!call) continue;
      const result = rec(data.result);
      const blocks = Array.isArray(result.content) ? (result.content as JsonRecord[]) : [];
      call.isError = data.isError === true;
      call.text = blocks.map((block) => String(block.text ?? "")).join("\n");
      call.details = rec(result.details);
    }
  }
  const message_ = rec(end.message);
  const content = Array.isArray(message_.content) ? (message_.content as JsonRecord[]) : [];
  return {
    state: String(end.state),
    calls,
    reply: content.map((block) => String(block.text ?? "")).join(""),
  };
}

type Answer =
  { ok: true; payload: JsonRecord } | { ok: false; code: string; reason: string; message: string };

/** Call one of the plugin's methods and return its answer, refused or not. */
async function call(op: OperatorSession, method: string, params: JsonRecord): Promise<Answer> {
  try {
    return {
      ok: true,
      payload: rec(await op.request(`clawtrate-computer.${method}`, params, 30_000)),
    };
  } catch (error) {
    const e = rec(error);
    return {
      ok: false,
      code: String(e.gatewayCode ?? e.code ?? ""),
      reason: String(rec(e.details).reason ?? ""),
      message: String(e.message ?? error),
    };
  }
}

function answered(answer: Answer, what: string): JsonRecord {
  expect(
    answer.ok,
    `${what} was refused: ${answer.ok ? "" : `${answer.code} ${answer.reason} ${answer.message}`}`,
  );
  return answer.payload;
}

function refused(answer: Answer, code: string, reason: string | null, what: string): void {
  expect(!answer.ok, `${what} was answered: ${show(answer.ok ? answer.payload : null)}`);
  same(answer.code, code, `${what}: error code`);
  if (reason !== null) same(answer.reason, reason, `${what}: reason`);
}

/** The control event about one lease in one state, already received or still to come. */
const controlEvent = (
  op: OperatorSession,
  generation: string,
  state: string,
  timeoutMs = 20_000,
): Promise<GatewayEvent> =>
  op.waitFor(
    `a ${state} control event for lease ${generation.slice(0, 8)}`,
    (event) =>
      event.event === CONTROL_EVENT &&
      rec(event.payload).generation === generation &&
      rec(event.payload).state === state,
    timeoutMs,
  );

const controlStates = (op: OperatorSession, generation: string) =>
  op.events
    .filter((e) => e.event === CONTROL_EVENT && rec(e.payload).generation === generation)
    .map((e) => String(rec(e.payload).state));

type Stream = {
  socket: WebSocket;
  /** The plugin's challenge, the first message on the stream. */
  challenge: JsonRecord | null;
  texts: JsonRecord[];
  frames: { header: JsonRecord; jpeg: boolean }[];
  closed: Promise<{ code: number; reason: string }>;
};

/**
 * How a check answers a stream's challenge: as the device that opened the view (`as`), as
 * another, with a given answer, or not at all.
 */
type Proof = { as: OperatorSession; streamId: unknown } | { text: string } | null;
/** The answer of the device `op` to the challenge of the view `opened` (#1737, 2). */
const asDevice = (op: OperatorSession, opened: JsonRecord): Proof => ({
  as: op,
  streamId: opened.streamId,
});

/**
 * Open a view's stream on the gateway, answer its challenge as `answer` says, and collect what it
 * sends after that. The challenge itself is kept apart, in `challenge`.
 */
function openStream(ctx: ComputerContext, wsPath: string, answer: Proof): Promise<Stream> {
  const socket = new WebSocket(`ws://127.0.0.1:${ctx.gatewayPort}${wsPath}`);
  socket.binaryType = "arraybuffer";
  const stream: Stream = {
    socket,
    challenge: null,
    texts: [],
    frames: [],
    closed: new Promise((resolve) =>
      socket.addEventListener("close", (event) =>
        resolve({ code: event.code, reason: event.reason }),
      ),
    ),
  };
  socket.addEventListener("message", (event) => {
    if (typeof event.data === "string") {
      const message = rec(JSON.parse(event.data));
      if (message.type === "challenge" && stream.challenge === null) {
        stream.challenge = message;
        const nonce = String(message.nonce);
        if (answer && "as" in answer)
          socket.send(
            JSON.stringify({
              type: "proof",
              signature: answer.as.signPayload(proofPayload(String(answer.streamId), nonce)),
            }),
          );
        else if (answer) socket.send(answer.text);
        return;
      }
      stream.texts.push(message);
      return;
    }
    const bytes = Buffer.from(event.data as ArrayBuffer);
    const length = bytes.readUInt32BE(0);
    stream.frames.push({
      header: rec(JSON.parse(bytes.subarray(4, 4 + length).toString("utf8"))),
      jpeg: bytes[4 + length] === 0xff && bytes[5 + length] === 0xd8,
    });
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new ComputerCheckFailure("the stream did not open in 15 s")),
      15_000,
    );
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(stream);
    });
    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new ComputerCheckFailure("the stream was refused"));
    });
  });
}

/** Resolves when `test` holds, checking every 100 ms, or fails at the deadline. */
async function until(what: string, test: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!test()) {
    if (Date.now() > deadline)
      throw new ComputerCheckFailure(`timed out after ${timeoutMs} ms waiting for ${what}`);
    await sleep(100);
  }
}

const withTimeout = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(
        () => reject(new ComputerCheckFailure(`timed out after ${ms} ms waiting for ${what}`)),
        ms,
      ),
    ),
  ]);

/**
 * The check's own connection to one tab of a bot's browser, through its
 * debugging port on loopback, recording when each frame starts loading and
 * commits a navigation. It sends nothing to the page but `Page.enable`.
 */
async function watchTab(cdpPort: number, targetId: string) {
  const list = (await (
    await fetch(`http://127.0.0.1:${cdpPort}/json/list`, { signal: AbortSignal.timeout(10_000) })
  ).json()) as JsonRecord[];
  const target = list.find((t) => t.id === targetId);
  expect(target, `the bot's browser does not list tab ${targetId}`);
  const url = String(target.webSocketDebuggerUrl);
  expect(
    url === `ws://127.0.0.1:${cdpPort}/devtools/page/${targetId}`,
    `unexpected debugger URL ${url}`,
  );
  const socket = new WebSocket(url);
  const seen: { at: number; method: string; url: string }[] = [];
  socket.addEventListener("message", (event) => {
    const message = rec(JSON.parse(String(event.data)));
    const method = String(message.method ?? "");
    if (["Page.frameStartedLoading", "Page.frameNavigated"].includes(method)) {
      seen.push({ at: Date.now(), method, url: String(rec(rec(message.params).frame).url ?? "") });
    }
  });
  await withTimeout(
    new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new ComputerCheckFailure("no CDP connection")));
    }),
    10_000,
    "the check's connection to the tab",
  );
  socket.send(JSON.stringify({ id: 1, method: "Page.enable", params: {} }));
  return { seen, close: () => socket.close() };
}

/**
 * The check's own watch on a bot's browser, through its debugging port on
 * loopback: attached to every tab with page events on, it records when each
 * download begins and ends. It sends nothing else.
 */
async function watchDownloads(cdpPort: number) {
  const version = rec(
    await (
      await fetch(`http://127.0.0.1:${cdpPort}/json/version`, {
        signal: AbortSignal.timeout(10_000),
      })
    ).json(),
  );
  const url = String(version.webSocketDebuggerUrl ?? "");
  expect(
    url.startsWith(`ws://127.0.0.1:${cdpPort}/devtools/browser/`),
    `unexpected browser address ${url}`,
  );
  const socket = new WebSocket(url);
  const began = new Map<string, number>();
  const ended = new Map<string, number>();
  let id = 0;
  socket.addEventListener("message", (event) => {
    const message = rec(JSON.parse(String(event.data)));
    const params = rec(message.params);
    if (message.method === "Target.attachedToTarget" && rec(params.targetInfo).type === "page") {
      socket.send(
        JSON.stringify({
          id: ++id,
          method: "Page.enable",
          params: {},
          sessionId: params.sessionId,
        }),
      );
    } else if (message.method === "Page.downloadWillBegin") {
      began.set(String(params.guid), Date.now());
    } else if (message.method === "Page.downloadProgress" && params.state !== "inProgress") {
      ended.set(String(params.guid), Date.now());
    }
  });
  await withTimeout(
    new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new ComputerCheckFailure("no CDP connection")));
    }),
    10_000,
    "the check's connection to the browser",
  );
  socket.send(
    JSON.stringify({
      id: ++id,
      method: "Target.setAutoAttach",
      params: { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
    }),
  );
  return { began, ended, close: () => socket.close() };
}

/** Whether an address as `lsof -nP` prints it is on loopback. */
const onLoopback = (address: string) =>
  /^127\.\d+\.\d+\.\d+:/.test(address) || address.startsWith("[::1]:");

/**
 * The internet sockets of the instance's browser processes that are not on
 * loopback, local or remote end, as `lsof` lists them; null when the
 * processes or their sockets cannot be listed.
 */
function offLoopbackSockets(stateDir: string): { pids: number; sockets: string[] } | null {
  const rows = listProcesses();
  if (!rows) return null;
  const pids = browserProcesses(stateDir, rows);
  if (pids.length === 0) return { pids: 0, sockets: [] };
  const result = spawnSync("lsof", ["-nP", "-a", "-p", pids.join(","), "-i"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  // 1: none of them has an internet socket at this moment.
  if (result.error || (result.status !== 0 && result.status !== 1)) return null;
  const sockets: string[] = [];
  for (const line of result.stdout.split("\n").slice(1)) {
    const match = /\s(TCP|UDP)\s+(\S+?)(?:->(\S+))?(?:\s|$)/.exec(line);
    if (!match) continue;
    const [, protocol, local, remote] = match;
    if (!onLoopback(local!) || (remote !== undefined && !onLoopback(remote))) {
      sockets.push(`${protocol} ${local}${remote ? `->${remote}` : ""}`);
    }
  }
  return { pids: pids.length, sockets };
}

/** Shared between the checks, which run in order. */
type World = {
  stamp: string;
  /** Each bot's check session and the tab its #browse opened. */
  tabs: Map<string, { key: string; targetId: string }>;
  /** The lease the holder took in "taking control blocks…", released later. */
  generation?: string;
};

export type ComputerCheck = {
  name: string;
  /** The scripted directives it sends. */
  covers: string[];
  run(ctx: ComputerContext, world: World): Promise<void>;
};

const tabsOf = async (op: OperatorSession, key: string) =>
  (answered(await call(op, "tabs", { sessionKey: key }), "tabs").tabs ?? []) as JsonRecord[];

export const COMPUTER_CHECKS: ComputerCheck[] = [
  {
    name: "a bot opens a scripted loopback page in its own browser",
    covers: ["#browse"],
    async run(ctx, world) {
      const { holder } = ctx.clients;
      for (const bot of ctx.bots) {
        const key = `agent:${bot.id}:computer-${world.stamp}`;
        for (const op of Object.values(ctx.clients)) {
          await op.request("sessions.messages.subscribe", { key });
        }
        const run = await botRun(holder, key, "#browse");
        same(run.state, "final", `${bot.id}'s #browse run`);
        same(
          run.calls.map((c) => c.name),
          ["browser"],
          `${bot.id}'s tool calls`,
        );
        const [open] = run.calls;
        same(
          open!.args,
          { action: "open", url: `${ctx.pagesOrigin}/scripted/pages/sign-in` },
          "the open call",
        );
        expect(!open!.isError, `the open call failed: ${open!.text.slice(0, 200)}`);
        const targetId = String(open!.details.targetId ?? "");
        expect(
          /^[A-F0-9]{32}$/.test(targetId),
          `no targetId in the open result: ${show(open!.details)}`,
        );
        same(open!.details.title, "Scripted sign-in", "the opened page's title");
        const listing = answered(
          await call(holder, "tabs", { sessionKey: key }),
          `${bot.id}'s tabs`,
        );
        same(listing.profile, `bot-${bot.id}`, `${bot.id}'s browser profile`);
        same(listing.browser, "running", `${bot.id}'s browser`);
        const tab = (listing.tabs as JsonRecord[]).find((t) => t.targetId === targetId);
        expect(tab, `${bot.id}'s tabs do not list the opened tab`);
        same(
          [tab.url, tab.title, tab.lease],
          [`${ctx.pagesOrigin}/scripted/pages/sign-in`, "Scripted sign-in", null],
          "the tab as listed",
        );
        world.tabs.set(bot.id, { key, targetId });
      }
    },
  },
  {
    name: "a second bot's browser is not visible through the first bot's session",
    covers: [],
    async run(ctx, world) {
      const { holder } = ctx.clients;
      const [first, second] = ctx.bots.map((bot) => world.tabs.get(bot.id)!);
      expect(first && second, "the tabs of the first check are missing");
      const listed = (await tabsOf(holder, first.key)).map((t) => t.targetId);
      expect(!listed.includes(second.targetId), "the first bot's tabs list the second bot's tab");
      for (const method of ["view.open", "control.take"]) {
        refused(
          await call(holder, method, { sessionKey: first.key, targetId: second.targetId }),
          "FORBIDDEN",
          "tab_not_in_bots_browser",
          `${method} on the second bot's tab through the first bot's session`,
        );
      }
      refused(
        await call(holder, "view.renew", {
          sessionKey: first.key,
          targetId: second.targetId,
          streamId: "x",
        }),
        "FORBIDDEN",
        "tab_not_in_bots_browser",
        "view.renew on the second bot's tab through the first bot's session",
      );
      const own = (await tabsOf(holder, second.key)).map((t) => t.targetId);
      expect(own.includes(second.targetId), "the second bot's own session does not list its tab");
    },
  },
  {
    name: "a read-only connection gets no tabs, tickets, frames or input path",
    covers: [],
    async run(ctx, world) {
      const { reader } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const params = { sessionKey: key, targetId };
      for (const [method, extra] of [
        ["tabs", {}],
        ["view.open", {}],
        ["view.renew", { streamId: "x" }],
        ["control.take", {}],
        ["control.release", { generation: "0".repeat(32) }],
        ["input", { generation: "0".repeat(32), kind: "click", x: 1, y: 1 }],
      ] as const) {
        const answer = await call(reader, method, { ...params, ...extra });
        expect(
          !answer.ok,
          `${method} answered a read-only connection: ${show(answer.ok && answer.payload)}`,
        );
        expect(
          /scope|operator\.write/i.test(answer.message),
          `${method} refused a read-only connection for another reason: ${answer.code} ${answer.message}`,
        );
      }
      const tickets = reader.events.filter((e) => JSON.stringify(e.payload).includes("ticket="));
      same(tickets.length, 0, "events carrying a ticket on the read-only connection");
    },
  },
  {
    name: "a watcher gets a ticket and frames",
    covers: [],
    async run(ctx, world) {
      const { holder } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const opened = answered(
        await call(holder, "view.open", { sessionKey: key, targetId }),
        "view.open",
      );
      const wsPath = String(opened.wsPath);
      expect(
        /^\/clawtrate-computer\/stream\?ticket=[0-9a-f]{48}$/.test(wsPath),
        `wsPath ${wsPath}`,
      );
      const ttl = Number(opened.expiresAtMs) - Date.now();
      expect(ttl > 0 && ttl <= 60_000, `the ticket lives ${ttl} ms`);
      same(opened.renewWithinMs, ctx.renewTimeoutMs, "renewWithinMs");
      const stream = await openStream(ctx, wsPath, asDevice(holder, opened));
      try {
        await until(
          "the ready message and a frame",
          () => stream.texts.length > 0 && stream.frames.length > 0,
          15_000,
        );
        same(
          stream.texts[0],
          {
            type: "ready",
            targetId,
            url: `${ctx.pagesOrigin}/scripted/pages/sign-in`,
            title: "Scripted sign-in",
          },
          "the stream's first message",
        );
        const [frame] = stream.frames;
        same(
          Object.keys(frame!.header).sort(),
          ["cssHeight", "cssWidth", "scrollX", "scrollY", "ts", "url"],
          "a frame's header",
        );
        expect(frame!.jpeg, "a frame is not a JPEG");
        const renewed = answered(
          await call(holder, "view.renew", {
            sessionKey: key,
            targetId,
            streamId: opened.streamId,
          }),
          "view.renew",
        );
        same(
          [renewed.streamRenewed, renewed.leaseRenewed],
          [true, false],
          "what the renewal renewed",
        );
        // The ticket was used once; it never opens a second stream.
        await openStream(ctx, wsPath, asDevice(holder, opened)).then(
          (again) => {
            again.socket.close();
            throw new ComputerCheckFailure("a used ticket opened a second stream");
          },
          () => {},
        );
      } finally {
        stream.socket.close();
      }
      same(
        (await withTimeout(stream.closed, 10_000, "the stream to close")).code,
        1000,
        "the stream's close code",
      );
    },
  },
  {
    name: "a stream goes only to the device that opened its view: a ticket alone, another device, a replayed or a late answer gets nothing",
    covers: [],
    async run(ctx, world) {
      const { holder } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const open = async () =>
        answered(await call(holder, "view.open", { sessionKey: key, targetId }), "view.open");
      const nothingOfThePage = async (stream: Stream, code: number, what: string) => {
        same((await withTimeout(stream.closed, 10_000, `${what}: the close`)).code, code, what);
        same([stream.texts, stream.frames.length], [[], 0], `${what}: what was sent`);
      };
      // The ticket alone: no answer.
      const alone = await openStream(ctx, String((await open()).wsPath), null);
      await until("the challenge, first", () => alone.challenge !== null, 5_000);
      await nothingOfThePage(alone, 4008, "a stream with no answer");
      // Another device that has the ticket answers as itself.
      const other = await ctx.openExtra("Clawtrate computer check (holds another's ticket)");
      try {
        const theirs = await open();
        await nothingOfThePage(
          await openStream(ctx, String(theirs.wsPath), asDevice(other, theirs)),
          4007,
          "another device's answer",
        );
      } finally {
        await other.close();
      }
      // The right device's answer to an earlier challenge, sent again to a new one.
      const first = await open();
      const watched = await openStream(ctx, String(first.wsPath), asDevice(holder, first));
      await until("the first view's ready message", () => watched.texts.length > 0, 15_000);
      const earlier = JSON.stringify({
        type: "proof",
        signature: holder.signPayload(
          proofPayload(String(first.streamId), String(watched.challenge!.nonce)),
        ),
      });
      watched.socket.close();
      await nothingOfThePage(
        await openStream(ctx, String((await open()).wsPath), { text: earlier }),
        4007,
        "a replayed answer",
      );
      // The right device's answer, after the bound.
      const late = await open();
      const waiting = await openStream(ctx, String(late.wsPath), null);
      await sleep(6000);
      if (waiting.socket.readyState === WebSocket.OPEN)
        waiting.socket.send(
          JSON.stringify({
            type: "proof",
            signature: holder.signPayload(
              proofPayload(String(late.streamId), String(waiting.challenge!.nonce)),
            ),
          }),
        );
      await nothingOfThePage(waiting, 4008, "a late answer");
    },
  },
  {
    name: "taking control blocks the bot's browser tool and the tool's result says so",
    covers: [],
    async run(ctx, world) {
      const { holder, other, reader } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const taken = answered(
        await call(holder, "control.take", { sessionKey: key, targetId }),
        "control.take",
      );
      same(
        [taken.state, taken.renewWithinMs, taken.targetId],
        ["granted", ctx.renewTimeoutMs, targetId],
        "the take's answer",
      );
      const generation = String(taken.generation);
      expect(GENERATION.test(generation), `generation ${generation}`);
      world.generation = generation;
      for (const state of ["draining", "granted"]) {
        const event = rec((await controlEvent(reader, generation, state)).payload);
        same(
          [event.agentId, event.profile, event.targetId, event.holder],
          [ctx.bots[0]!.id, `bot-${ctx.bots[0]!.id}`, targetId, "user"],
          `the ${state} event`,
        );
      }
      refused(
        await call(other, "control.take", { sessionKey: key, targetId }),
        "UNAVAILABLE",
        "control_held",
        "a second take",
      );
      const listed = (await tabsOf(holder, key)).find((t) => t.targetId === targetId);
      same(listed?.lease, { state: "granted", mine: true }, "the lease in the holder's tab list");
      same(
        (await tabsOf(other, key)).find((t) => t.targetId === targetId)?.lease,
        { state: "granted", mine: false },
        "the lease in another device's tab list",
      );
      const run = await botRun(holder, key, "#browse-read");
      same(
        run.calls.map((c) => [c.name, c.isError]),
        [["browser", true]],
        "the bot's browser call while held",
      );
      expect(
        run.calls[0]!.text.includes(BLOCKED_WHILE_HELD),
        `the blocked call's result: ${run.calls[0]!.text.slice(0, 200)}`,
      );
      expect(
        run.reply.includes("A person has control of my browser"),
        `the bot's reply: ${run.reply}`,
      );
    },
  },
  {
    name: "input reaches the page",
    covers: [],
    async run(ctx, world) {
      const { holder } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const generation = world.generation!;
      for (const input of [
        { kind: "click", x: 240, y: 130 },
        { kind: "text", text: "scripted reader" },
        { kind: "click", x: 140, y: 210 },
        { kind: "scroll", x: 300, y: 300, deltaY: 400 },
      ]) {
        same(
          answered(
            await call(holder, "input", { sessionKey: key, targetId, generation, ...input }),
            `input ${input.kind}`,
          ),
          { ok: true },
          `input ${input.kind}`,
        );
      }
      refused(
        await call(holder, "input", {
          sessionKey: key,
          targetId,
          generation,
          kind: "type",
          text: "x",
        }),
        "INVALID_REQUEST",
        "bad_input",
        "input of an unknown kind",
      );
      const renewed = answered(
        await call(holder, "view.renew", { sessionKey: key, targetId, generation }),
        "view.renew",
      );
      same([renewed.leaseRenewed, renewed.streamRenewed], [true, false], "a renewal by the holder");
      // What the page shows is read back by the bot after the release (next checks).
    },
  },
  {
    name: "release with a wrong generation is refused",
    covers: [],
    async run(ctx, world) {
      const { holder, other } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const generation = world.generation!;
      refused(
        await call(holder, "control.release", {
          sessionKey: key,
          targetId,
          generation: "0".repeat(32),
        }),
        "FORBIDDEN",
        "not_holder",
        "a release with a wrong generation",
      );
      refused(
        await call(other, "control.release", { sessionKey: key, targetId, generation }),
        "FORBIDDEN",
        "not_holder",
        "a release by another device with the right generation",
      );
      refused(
        await call(other, "input", {
          sessionKey: key,
          targetId,
          generation,
          kind: "click",
          x: 1,
          y: 1,
        }),
        "FORBIDDEN",
        "not_holder",
        "input by another device with the right generation",
      );
      const renewed = answered(
        await call(holder, "view.renew", { sessionKey: key, targetId, generation }),
        "view.renew",
      );
      same(renewed.leaseRenewed, true, "the lease after the refused releases");
    },
  },
  {
    name: "release with the right generation frees it and the event carries that generation",
    covers: ["#browse-read"],
    async run(ctx, world) {
      const { holder, reader } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const generation = world.generation!;
      same(
        answered(
          await call(holder, "control.release", { sessionKey: key, targetId, generation }),
          "control.release",
        ),
        { state: "released", generation, targetId },
        "the release's answer",
      );
      const event = rec((await controlEvent(reader, generation, "released")).payload);
      same([event.holder, event.targetId], ["bot", targetId], "the released event");
      same(
        controlStates(reader, generation),
        ["draining", "granted", "released"],
        "the lease's events",
      );
      same(
        (await tabsOf(holder, key)).find((t) => t.targetId === targetId)?.lease,
        null,
        "the lease after the release",
      );
      const run = await botRun(holder, key, "#browse-read");
      same(
        run.calls.map((c) => [c.name, c.isError]),
        [["browser", false]],
        "the bot's browser call after the release",
      );
      expect(
        run.calls[0]!.text.includes(SIGNED_IN),
        `the page after the person's input: ${run.calls[0]!.text.slice(0, 300)}`,
      );
      // A second release of the ended lease is refused, and proves nothing about who holds the tab.
      refused(
        await call(holder, "control.release", { sessionKey: key, targetId, generation }),
        "FORBIDDEN",
        "not_holder",
        "a second release",
      );
    },
  },
  {
    name: "a lease that is not renewed expires",
    covers: [],
    async run(ctx, world) {
      const { holder, reader } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const taken = answered(
        await call(holder, "control.take", { sessionKey: key, targetId }),
        "control.take",
      );
      const generation = String(taken.generation);
      const started = Date.now();
      await controlEvent(reader, generation, "expired", ctx.renewTimeoutMs + 10_000);
      const after = Date.now() - started;
      expect(after >= ctx.renewTimeoutMs - 500, `the lease expired after only ${after} ms`);
      same(
        (await tabsOf(holder, key)).find((t) => t.targetId === targetId)?.lease,
        null,
        "the lease after expiry",
      );
      const renewed = answered(
        await call(holder, "view.renew", { sessionKey: key, targetId, generation }),
        "view.renew",
      );
      same(renewed.leaseRenewed, false, "a renewal of the expired lease");
      same(
        controlStates(reader, generation),
        ["draining", "granted", "expired"],
        "the lease's events",
      );
    },
  },
  {
    name: "a take while the bot acts past the drain deadline answers busy and grants nothing",
    covers: ["#browse-slow"],
    async run(ctx, world) {
      const { holder, reader } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const from = holder.lastSeq;
      const running = botRun(holder, key, "#browse-slow");
      await holder.waitFor(
        "the slow browser call to start",
        (e) =>
          e.event === "agent" &&
          rec(e.payload).stream === "tool" &&
          rec(rec(e.payload).data).phase === "start",
        60_000,
        from,
      );
      const started = Date.now();
      const answer = answered(
        await call(holder, "control.take", { sessionKey: key, targetId }),
        "control.take",
      );
      const waited = Date.now() - started;
      same(
        [answer.state, answer.runningCalls],
        ["busy", 1],
        "the take's answer while the bot acts",
      );
      expect(
        waited >= ctx.drainTimeoutMs - 500,
        `busy came after ${waited} ms, before the drain deadline`,
      );
      const generation = String(answer.generation);
      await controlEvent(reader, generation, "busy");
      same(controlStates(reader, generation), ["draining", "busy"], "the busy lease's events");
      const run = await running;
      same([run.state, run.calls[0]?.isError], ["final", false], "the slow run");
      same(
        (await tabsOf(holder, key)).find((t) => t.targetId === targetId)?.lease,
        null,
        "the lease after busy",
      );
    },
  },
  {
    name: "a stopped task's slow navigation does not commit after a person is granted control",
    covers: ["#browse-slow"],
    async run(ctx, world) {
      const { holder, reader } = ctx.clients;
      const bot = ctx.bots[0]!;
      const { key, targetId } = world.tabs.get(bot.id)!;
      const tab = await watchTab(bot.cdpPort, targetId);
      let generation: string | null = null;
      try {
        // An earlier check can have left the tab on the slow page itself.
        const before = (await tabsOf(holder, key)).find((t) => t.targetId === targetId)?.url;
        const from = holder.lastSeq;
        const sent = await holder.send(key, "#browse-slow");
        const runId = String(sent.runId);
        await holder.waitFor(
          "the slow browser call to start",
          (e) =>
            e.event === "agent" &&
            rec(e.payload).runId === runId &&
            rec(e.payload).stream === "tool" &&
            rec(rec(e.payload).data).phase === "start",
          60_000,
          from,
        );
        // The navigation has really started in Chromium before the task is stopped.
        await until(
          "Chromium to start loading the slow page",
          () => tab.seen.some((e) => e.method === "Page.frameStartedLoading"),
          15_000,
        );
        const loadingAt = Date.now();
        same(
          rec(await holder.request("chat.abort", { sessionKey: key, runId })).aborted,
          true,
          "stopping the task",
        );
        const taken = answered(
          await call(holder, "control.take", { sessionKey: key, targetId }),
          "control.take after the task was stopped",
        );
        expect(
          taken.state === "granted",
          `the take after the task was stopped: ${show(taken)}; the tab: ${show(tab.seen)}`,
        );
        generation = String(taken.generation);
        const grantedAt = Date.now();
        // Held past the moment the slow page would have answered.
        while (Date.now() < loadingAt + SLOW_PAGE_MS + 3000) {
          const renewal = answered(
            await call(holder, "view.renew", { sessionKey: key, targetId, generation }),
            "view.renew while held",
          );
          same(renewal.leaseRenewed, true, "the lease while held");
          await sleep(1000);
        }
        const committed = tab.seen.filter(
          (e) => e.method === "Page.frameNavigated" && e.at >= grantedAt,
        );
        same(committed, [], "navigations committed after the grant");
        const listed = (await tabsOf(holder, key)).find((t) => t.targetId === targetId);
        same(listed?.url, before, "the tab's page after the grant, as before the stopped task");
        same(rec(await holder.terminal(runId, 30_000)).state, "aborted", "the stopped task's run");
        same(
          answered(
            await call(holder, "control.release", { sessionKey: key, targetId, generation }),
            "control.release",
          ).state,
          "released",
          "the release",
        );
        await controlEvent(reader, generation, "released");
        same(
          controlStates(reader, generation),
          ["draining", "granted", "released"],
          "the lease's events",
        );
        generation = null;
      } finally {
        tab.close();
        if (generation) {
          await call(holder, "control.release", { sessionKey: key, targetId, generation });
        }
      }
    },
  },
  {
    name: "a take is not granted while a download the bot started is still in progress",
    covers: ["#browse-download"],
    async run(ctx, world) {
      const { holder, reader } = ctx.clients;
      const bot = ctx.bots[0]!;
      const { key, targetId } = world.tabs.get(bot.id)!;
      const downloads = await watchDownloads(bot.cdpPort);
      const held: string[] = [];
      try {
        await sleep(500); // attached to the tabs open now
        const from = holder.lastSeq;
        const sent = await holder.send(key, "#browse-download");
        const runId = String(sent.runId);
        await until("Chromium to begin the bot's download", () => downloads.began.size > 0, 30_000);
        const [guid] = [...downloads.began.keys()];
        // Stopped: the call no longer runs, but the download goes on in the browser.
        await holder.request("chat.abort", { sessionKey: key, runId });
        await holder
          .waitFor(
            "the stopped run to end",
            (e) =>
              e.event === "chat" &&
              rec(e.payload).runId === runId &&
              rec(e.payload).state === "aborted",
            30_000,
            from,
          )
          .catch(() => undefined);
        // Every take answered before the download ended is busy; the first grant follows its end.
        const deadline = Date.now() + 40_000;
        let granted: JsonRecord | null = null;
        let busyForDownload = 0;
        while (!granted && Date.now() < deadline) {
          const answer = answered(
            await call(holder, "control.take", { sessionKey: key, targetId }),
            "control.take during the download",
          );
          const at = Date.now();
          if (answer.state === "granted") {
            held.push(String(answer.generation));
            granted = answer;
            const end = downloads.ended.get(guid!);
            expect(
              end !== undefined && end <= at,
              `granted at ${at} while the download was still in progress`,
            );
          } else {
            same(answer.state, "busy", "a take during the download");
            if (answer.reason === "a download in the bot's browser is still in progress")
              busyForDownload += 1;
            const event = rec(
              (await controlEvent(reader, String(answer.generation), "busy")).payload,
            );
            expect(
              ["download-in-progress", "browser-not-quiet", "bot-still-acting"].includes(
                String(event.reason),
              ),
              `busy for ${String(event.reason)}`,
            );
          }
        }
        expect(granted, "no take was granted after the download ended");
        expect(
          busyForDownload > 0 || (downloads.ended.get(guid!) ?? Infinity) < Date.now(),
          "no take was refused for the download",
        );
        same(
          answered(
            await call(holder, "control.release", {
              sessionKey: key,
              targetId,
              generation: String(granted.generation),
            }),
            "control.release",
          ).state,
          "released",
          "the release",
        );
        held.length = 0;
      } finally {
        downloads.close();
        for (const generation of held) {
          await call(holder, "control.release", { sessionKey: key, targetId, generation });
        }
      }
    },
  },
  {
    name: "a caller that leaves mid-take leaves nothing granted or streaming",
    covers: [],
    async run(ctx, world) {
      const { holder, reader } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const leaver = await ctx.openExtra("Clawtrate computer check (leaves)");
      let stream: Stream | null = null;
      try {
        await leaver.request("sessions.messages.subscribe", { key });
        const view = answered(
          await call(leaver, "view.open", { sessionKey: key, targetId }),
          "the leaver's view.open",
        );
        stream = await openStream(ctx, String(view.wsPath), asDevice(leaver, view));
        const from = holder.lastSeq;
        const readerFrom = reader.lastSeq;
        const running = botRun(holder, key, "#browse-slow");
        await holder.waitFor(
          "the slow browser call to start",
          (e) =>
            e.event === "agent" &&
            rec(e.payload).stream === "tool" &&
            rec(rec(e.payload).data).phase === "start",
          60_000,
          from,
        );
        const take = call(leaver, "control.take", { sessionKey: key, targetId });
        const draining = await reader.waitFor(
          "the leaver's draining event",
          (e) =>
            e.event === CONTROL_EVENT &&
            rec(e.payload).state === "draining" &&
            rec(e.payload).targetId === targetId,
          20_000,
          readerFrom,
        );
        const generation = String(rec(draining.payload).generation);
        await leaver.close();
        const revoked = rec((await controlEvent(reader, generation, "revoked")).payload);
        same(revoked.reason, "connection-closed", "why the leaver's lease ended");
        const closed = await withTimeout(stream.closed, 10_000, "the leaver's stream to close");
        same(closed.code, 4006, "the leaver's stream's close code");
        void take.catch(() => {});
        const run = await running;
        same(run.state, "final", "the slow run");
        same(
          controlStates(reader, generation),
          ["draining", "revoked"],
          "the leaver's lease's events",
        );
        same(
          (await tabsOf(holder, key)).find((t) => t.targetId === targetId)?.lease,
          null,
          "the lease after the leaver left",
        );
      } finally {
        stream?.socket.close();
        await leaver.close().catch(() => {});
      }
    },
  },
  {
    name: "closing the tab ends the view and the lease",
    covers: [],
    async run(ctx, world) {
      const { holder, reader } = ctx.clients;
      const bot = ctx.bots[0]!;
      const { key } = world.tabs.get(bot.id)!;
      const opened = await botRun(holder, key, "#browse");
      const targetId = String(opened.calls[0]?.details.targetId ?? "");
      expect(targetId, "the new tab has no id");
      const view = answered(
        await call(holder, "view.open", { sessionKey: key, targetId }),
        "view.open",
      );
      const stream = await openStream(ctx, String(view.wsPath), asDevice(holder, view));
      try {
        await until("the ready message", () => stream.texts.length > 0, 15_000);
        const taken = answered(
          await call(holder, "control.take", { sessionKey: key, targetId }),
          "control.take",
        );
        const generation = String(taken.generation);
        // The tab goes away in the bot's own browser (closed here through its debugging port).
        const response = await fetch(`http://127.0.0.1:${bot.cdpPort}/json/close/${targetId}`, {
          signal: AbortSignal.timeout(10_000),
        });
        same(response.status, 200, "closing the tab");
        const closed = await withTimeout(stream.closed, 15_000, "the stream to close");
        same([closed.code, closed.reason], [4004, "target_closed"], "the stream's close");
        const event = rec((await controlEvent(reader, generation, "tab-closed")).payload);
        same(event.targetId, targetId, "the tab-closed event");
        expect(
          !(await tabsOf(holder, key)).some((t) => t.targetId === targetId),
          "the closed tab is still listed",
        );
        refused(
          await call(holder, "view.renew", { sessionKey: key, targetId, generation }),
          "FORBIDDEN",
          "tab_not_in_bots_browser",
          "a renewal on the closed tab",
        );
        refused(
          await call(holder, "control.release", { sessionKey: key, targetId, generation }),
          "FORBIDDEN",
          "not_holder",
          "a release on the closed tab",
        );
      } finally {
        stream.socket.close();
      }
    },
  },
  {
    name: "a viewer of another task of the same bot is given none of this task's tabs",
    covers: [],
    async run(ctx, world) {
      const { holder } = ctx.clients;
      const bot = ctx.bots[0]!;
      const { key, targetId } = world.tabs.get(bot.id)!;
      const other = `agent:${bot.id}:computer-other-${world.stamp}`;
      await holder.request("sessions.create", { key: other, agentId: bot.id });
      const listing = answered(
        await call(holder, "tabs", { sessionKey: other }),
        "the other task's tabs",
      );
      same([listing.browser, listing.tabs], ["running", []], "the other task's tabs");
      const own = answered(
        await call(holder, "view.open", { sessionKey: key, targetId }),
        "view.open in the tab's own task",
      );
      const stream = await openStream(ctx, String(own.wsPath), asDevice(holder, own));
      try {
        for (const [method, params] of [
          ["view.open", { targetId }],
          ["view.renew", { targetId, streamId: own.streamId }],
          ["control.take", { targetId }],
        ] as const) {
          refused(
            await call(holder, method, { sessionKey: other, ...params }),
            "FORBIDDEN",
            "tab_not_in_task",
            `${method} on this task's tab through another task of the same bot`,
          );
        }
        expect(
          (await tabsOf(holder, key)).some((t) => t.targetId === targetId),
          "the tab's own task no longer lists it",
        );
      } finally {
        stream.socket.close();
      }
      await withTimeout(stream.closed, 10_000, "the stream to close");
    },
  },
  {
    name: "a revoked viewer's stream ends at once, its unused ticket opens nothing, and another device's view goes on",
    covers: [],
    async run(ctx, world) {
      const { holder, admin } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const viewer = await ctx.openExtra("Clawtrate computer check (revoked viewer)");
      const streams: Stream[] = [];
      try {
        const watched = answered(
          await call(viewer, "view.open", { sessionKey: key, targetId }),
          "the viewer's view.open",
        );
        const unused = answered(
          await call(viewer, "view.open", { sessionKey: key, targetId }),
          "the viewer's second view.open",
        );
        const stream = await openStream(ctx, String(watched.wsPath), asDevice(viewer, watched));
        streams.push(stream);
        const held = answered(
          await call(holder, "view.open", { sessionKey: key, targetId }),
          "the holder's view.open",
        );
        const kept = await openStream(ctx, String(held.wsPath), asDevice(holder, held));
        streams.push(kept);
        await until(
          "both ready messages",
          () => stream.texts.length > 0 && kept.texts.length > 0,
          15_000,
        );
        await admin.request("device.token.revoke", { deviceId: viewer.deviceId, role: "operator" });
        same(
          (await withTimeout(stream.closed, 5_000, "the revoked viewer's stream to close")).code,
          4006,
          "the revoked viewer's stream's close code",
        );
        await openStream(ctx, String(unused.wsPath), asDevice(viewer, unused)).then(
          (again) => {
            again.socket.close();
            throw new ComputerCheckFailure("the revoked viewer's unused ticket opened a stream");
          },
          () => {},
        );
        const renewed = answered(
          await call(holder, "view.renew", { sessionKey: key, targetId, streamId: held.streamId }),
          "the holder's renewal",
        );
        same(renewed.streamRenewed, true, "the holder's view after another device was revoked");
      } finally {
        for (const stream of streams) stream.socket.close();
        await viewer.close().catch(() => {});
      }
    },
  },
  {
    name: "a viewer whose device is left with read access only loses its stream at once",
    covers: [],
    async run(ctx, world) {
      const { admin } = ctx.clients;
      const { key, targetId } = world.tabs.get(ctx.bots[0]!.id)!;
      const viewer = await ctx.openExtra("Clawtrate computer check (viewer made read-only)");
      let stream: Stream | undefined;
      try {
        const watched = answered(
          await call(viewer, "view.open", { sessionKey: key, targetId }),
          "the viewer's view.open",
        );
        stream = await openStream(ctx, String(watched.wsPath), asDevice(viewer, watched));
        await until("the viewer's ready message", () => stream!.texts.length > 0, 15_000);
        // Only the scope changes: the device keeps its pairing, with read access alone.
        await admin.request("device.token.rotate", {
          deviceId: viewer.deviceId,
          role: "operator",
          scopes: ["operator.read"],
        });
        same(
          (await withTimeout(stream.closed, 5_000, "the read-only viewer's stream to close")).code,
          4006,
          "the read-only viewer's stream's close code",
        );
      } finally {
        stream?.socket.close();
        await viewer.close().catch(() => {});
      }
    },
  },
  {
    name: "a task the gateway resets lists none of its old session's tabs, which the reset closes",
    covers: [],
    async run(ctx, world) {
      const { holder, admin } = ctx.clients;
      const bot = ctx.bots[0]!;
      const key = `agent:${bot.id}:computer-reset-${world.stamp}`;
      await holder.request("sessions.messages.subscribe", { key });
      const run = await botRun(holder, key, "#browse");
      same(run.state, "final", "the #browse run");
      const targetId = String(run.calls[0]?.details.targetId ?? "");
      expect(
        (await tabsOf(holder, key)).some((t) => t.targetId === targetId),
        "the task does not list the tab it opened",
      );
      // The same key, a new session: the gateway's reset, which its owner's admin access does.
      await admin.request("sessions.reset", { key });
      expect(
        !(await tabsOf(holder, key)).some((t) => t.targetId === targetId),
        "the reset task still lists the old session's tab",
      );
      // Both versions close a reset session's tabs, so the old tab is gone from the browser: the
      // binding to the session id (#1737, 1) is the plugin unit tests' to show, with the tab kept.
      refused(
        await call(holder, "view.open", { sessionKey: key, targetId }),
        "FORBIDDEN",
        "tab_not_in_bots_browser",
        "view.open of the old session's tab through the reset task",
      );
    },
  },
  {
    name: "a page that repaints without pause reaches a viewer at no more than ten frames a second",
    covers: ["#browse-busy"],
    async run(ctx, world) {
      const { holder } = ctx.clients;
      const bot = ctx.bots[0]!;
      const key = `agent:${bot.id}:computer-busy-${world.stamp}`;
      await holder.request("sessions.messages.subscribe", { key });
      const run = await botRun(holder, key, "#browse-busy");
      same(run.state, "final", "the #browse-busy run");
      same(run.calls[0]?.details.title, BUSY_TITLE, "the opened page's title");
      const targetId = String(run.calls[0]!.details.targetId);
      const opened = answered(
        await call(holder, "view.open", { sessionKey: key, targetId }),
        "view.open",
      );
      const stream = await openStream(ctx, String(opened.wsPath), asDevice(holder, opened));
      try {
        await until("a first frame", () => stream.frames.length > 0, 15_000);
        const from = stream.frames.length;
        const began = performance.now();
        await sleep(3000);
        const count = stream.frames.length - from;
        // Over the sample's own elapsed time, which a late timer can stretch past three seconds.
        const seconds = (performance.now() - began) / 1000;
        // Ten a second, with one interval of slack at each end.
        expect(count <= Math.floor(10 * seconds) + 2, `${count} frames in ${seconds.toFixed(2)} s`);
        expect(
          count >= 5,
          `only ${count} frames in ${seconds.toFixed(2)} s of a page that repaints`,
        );
      } finally {
        stream.socket.close();
      }
      await withTimeout(stream.closed, 10_000, "the stream to close");
    },
  },
  {
    name: "F-275: a site signed in by one bot is signed out for the other",
    covers: ["#browse-sign-in", "#browse-account"],
    async run(ctx, world) {
      const { holder } = ctx.clients;
      const [first, second] = ctx.bots;
      expect(first && second, "the check needs two bots");
      // Tasks of its own, so it needs no tab of the checks before it.
      const keys = new Map<string, string>();
      for (const bot of [first, second]) {
        const key = `agent:${bot.id}:computer-account-${world.stamp}`;
        await holder.request("sessions.messages.subscribe", { key });
        keys.set(bot.id, key);
      }
      const opened = async (bot: { id: string }, directive: string) => {
        const key = keys.get(bot.id)!;
        const run = await botRun(holder, key, directive);
        same(run.state, "final", `${bot.id}'s ${directive} run`);
        const [open] = run.calls;
        expect(
          open && !open.isError,
          `${bot.id}'s ${directive} open failed: ${open?.text.slice(0, 200)}`,
        );
        return { key, targetId: String(open.details.targetId), title: open.details.title };
      };
      same(
        (await opened(first, "#browse-sign-in")).title,
        SIGNED_IN_TITLE,
        `${first.id}'s sign-in`,
      );
      same(
        (await opened(first, "#browse-account")).title,
        SIGNED_IN_TITLE,
        `${first.id}'s account after signing in`,
      );
      const theirs = await opened(second, "#browse-account");
      same(theirs.title, SIGNED_OUT_TITLE, `${second.id}'s account after ${first.id} signed in`);
      // As a person watching the second bot's task sees it.
      const listed = (await tabsOf(holder, theirs.key)).find((t) => t.targetId === theirs.targetId);
      same(listed?.title, SIGNED_OUT_TITLE, `${second.id}'s account tab as its task lists it`);
    },
  },
  {
    name: "the development browser is confined to loopback: an outside address is refused",
    covers: ["#browse-outside"],
    async run(ctx, world) {
      const { holder } = ctx.clients;
      const { key } = world.tabs.get(ctx.bots[1]!.id)!;
      const before = Number(
        rec(await (await fetch(`${ctx.pagesOrigin}${PAGES_RECORD_PATH}`)).json()).seq,
      );
      const run = await botRun(holder, key, "#browse-outside");
      same(
        run.calls.map((c) => [c.name, c.args.action, c.args.url ?? null]),
        [
          ["browser", "navigate", OUTSIDE_ADDRESS],
          ["browser", "navigate", OTHER_LOOPBACK],
          ["browser", "text", null],
        ],
        "the calls",
      );
      // The gateway's own navigation policy refuses the outside address.
      expect(
        run.calls[0]!.isError,
        `navigating to ${OUTSIDE_ADDRESS} was not refused: ${run.calls[0]!.text.slice(0, 200)}`,
      );
      // Another loopback port passes that policy, and the tool's confinement refuses it.
      expect(
        !run.calls[2]!.isError && run.calls[2]!.text.includes(REFUSED_TITLE),
        `${OTHER_LOOPBACK} did not show the refusal: ${run.calls[2]!.text.slice(0, 300)}`,
      );
      const record = rec(
        await (await fetch(`${ctx.pagesOrigin}${PAGES_RECORD_PATH}?since=${before}`)).json(),
      );
      const refusals = (record.refused ?? []) as Refusal[];
      expect(
        refusals.some((r) => r.host === new URL(OTHER_LOOPBACK).host),
        `the scripted pages recorded no refusal for ${new URL(OTHER_LOOPBACK).host}: ${show(refusals)}`,
      );
    },
  },
  {
    name: "the development browser's own connections stay on loopback while it runs",
    covers: [],
    async run(ctx) {
      // Chromium makes connections of its own (a time service, for one) even with
      // background networking off. Every socket of every one of the instance's
      // browser processes, sampled for a while, must be on loopback at both ends.
      const off = new Set<string>();
      let samples = 0;
      let most = 0;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const found = offLoopbackSockets(ctx.stateDir);
        expect(found, "could not list the browser's processes or their sockets");
        most = Math.max(most, found.pids);
        for (const socket of found.sockets) off.add(socket);
        samples += 1;
        await sleep(250);
      }
      expect(
        most >= ctx.bots.length,
        `found ${most} browser processes of the instance, fewer than its ${ctx.bots.length} browsers`,
      );
      expect(samples >= 5, `only ${samples} samples of the browser's sockets`);
      same([...off], [], "the browser's sockets that are not on loopback");
    },
  },
];

/**
 * After a failed check: stop every run in the checks' tasks and wait until
 * the gateway is idle there, and until no lease is left on the bots' tabs
 * (one the failed check held ends by expiry). Whether that was established.
 */
async function settle(ctx: ComputerContext, world: World): Promise<boolean> {
  const { holder } = ctx.clients;
  const keys = [...new Set([...world.tabs.values()].map((tab) => tab.key))];
  if (!(await drainSessions(holder, keys))) return false;
  const deadline = Date.now() + ctx.renewTimeoutMs + 10_000;
  for (;;) {
    let held = false;
    for (const key of keys) {
      const answer = await call(holder, "tabs", { sessionKey: key });
      if (!answer.ok) return false;
      held ||= ((answer.payload.tabs ?? []) as JsonRecord[]).some((t) => t.lease !== null);
    }
    if (!held) return true;
    if (Date.now() > deadline) return false;
    await sleep(500);
  }
}

/**
 * Run the checks in order, one line per check; a failure does not stop the
 * others. As in the scenario runner, a failed check's tasks are drained
 * before the next check starts, and the next check does not start on an
 * instance where that could not be established.
 */
export async function runComputerChecks(
  ctx: ComputerContext,
  log: (line: string) => void = console.log,
): Promise<{ passed: number; failed: number }> {
  const world: World = { stamp: Date.now().toString(36), tabs: new Map() };
  let passed = 0;
  let failed = 0;
  let leftBusy: string | null = null;
  for (const check of COMPUTER_CHECKS) {
    if (leftBusy && !(await settle(ctx, world))) {
      failed += 1;
      log(`FAIL  ${check.name}: not started: ${leftBusy}`);
      continue;
    }
    leftBusy = null;
    try {
      await check.run(ctx, world);
      passed += 1;
      log(`ok    ${check.name}`);
    } catch (error) {
      failed += 1;
      log(`FAIL  ${check.name}: ${error instanceof Error ? error.message : String(error)}`);
      if (!(await settle(ctx, world))) {
        leftBusy = `the check before it ("${check.name}") failed and its tasks or the bots' tabs were still busy`;
      }
    }
  }
  return { passed, failed };
}
