// What F-557's Simulator check prints when your picture didn't load at the protected address
// (#878): the front's requests, each with its status and time, and the app's reasons from its
// log, which CI makes public. The check only prints them when a read fails there, so how they are
// kept, written and gathered is proven here.

import { once } from "node:events";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import {
  Agent,
  createServer,
  globalAgent,
  request,
  type ClientRequest,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { openInstance } from "../../../tools/dev-gateway/src/cli.ts";
import {
  closeWithin,
  describeFrontRequests,
  endUpstreams,
  formatSetupHandshake,
  gatewayHandshakePhase,
  gatewayLog,
  passToGateway,
  pictureFailure,
  pictureReasons,
  saveDevLogs,
  screenText,
  serveFront,
  SETUP_HANDSHAKE_FILE,
  setupHandshakeFailure,
  trackAnswer,
  type FrontRequest,
  KILLED_MS,
  maestroRun,
  type MaestroChild,
  type MaestroRun,
  type PictureFailureReads,
} from "../simulator/harness.ts";
import { SENT_PICTURE_LINES } from "../src/presentation/sent-files.ts";

it("F-034: New bot's relay reports replies and pending calls on their own sockets", async () => {
  const gateway = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(gateway, "listening");
  const front = await serveFront(
    createServer(),
    "127.0.0.1",
    (gateway.address() as { port: number }).port,
  );
  const start = Date.now();
  const url = `ws://127.0.0.1:${front.port}`;
  const id = "correlation-id-to-keep-private";
  const payload = "payload-to-keep-private";
  try {
    const firstUpstream = once(gateway, "connection");
    const first = new WebSocket(url);
    await once(first, "open");
    const [before] = (await firstUpstream) as [WebSocket];
    const gotPairing = once(before, "message");
    first.send(JSON.stringify({ type: "req", id, method: "device.pair.request", params: payload }));
    await gotPairing;
    const gotReply = once(first, "message");
    before.send(JSON.stringify({ type: "res", id, ok: true, payload }));
    await gotReply;
    const closed = once(first, "close");
    first.close();
    await closed;
    await expect.poll(() => front.rpcReport(start)).toMatch(/TLS socket 1.*\(closed at \d+ ms\)/);

    const secondUpstream = once(gateway, "connection");
    const second = new WebSocket(url);
    await once(second, "open");
    const [after] = (await secondUpstream) as [WebSocket];
    const gotWrite = once(after, "message");
    second.send(JSON.stringify({ type: "req", id, method: "agents.create", params: payload }));
    await gotWrite;

    const report = front.rpcReport(start);
    const [oldSocket, newSocket] = report.split("TLS socket 2");
    expect(oldSocket).toMatch(/device\.pair\.request: ok reply header after \d+ ms/);
    expect(newSocket).toMatch(/\(open\)/);
    expect(newSocket).toMatch(/agents\.create: no reply header after \d+ ms/);
    expect(report).not.toContain(id);
    expect(report).not.toContain(payload);
  } finally {
    await front.close();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
  }
});

it("F-043: a frame the front holds reaches the gateway once let go, after the frames behind it", async () => {
  const gateway = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(gateway, "listening");
  let release = () => {};
  const front = await serveFront(
    createServer(),
    "127.0.0.1",
    (gateway.address() as { port: number }).port,
    undefined,
    undefined,
    undefined,
    (frame) =>
      frame.method === "config.patch"
        ? new Promise((resolve) => (release = () => resolve(null)))
        : null,
  );
  try {
    const upstream = once(gateway, "connection");
    const phone = new WebSocket(`ws://127.0.0.1:${front.port}`);
    await once(phone, "open");
    const [socket] = (await upstream) as [WebSocket];
    const methods: string[] = [];
    socket.on("message", (data) =>
      methods.push((JSON.parse(String(data)) as { method: string }).method),
    );
    for (const method of ["config.get", "config.patch", "config.get"])
      phone.send(JSON.stringify({ type: "req", id: method, method }));
    await expect.poll(() => methods).toEqual(["config.get", "config.get"]);
    release();
    await expect.poll(() => methods).toEqual(["config.get", "config.get", "config.patch"]);
    phone.close();
  } finally {
    await front.close();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
  }
});

const SOURCE = "media://inbound/shot---0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0.png";
const TICKET = ["v1", "c2NvcGU", "c2lnbmF0dXJl"].join(".");
const ROUTE = "/__openclaw__/assistant-media";
/** A session key in the gateway's form. Made up. */
const SESSION = "agent:pip:check";
const asked = (query: Record<string, string>, more: Partial<FrontRequest>): FrontRequest => ({
  method: "GET",
  url: `${ROUTE}?${new URLSearchParams(query)}`,
  authorization: undefined,
  authorizations: 0,
  cookie: undefined,
  at: 0,
  ...more,
});

/**
 * A clock from `start`, which only the test moves (`set`): the wall clock (`Date.now`), which the
 * front reads, or `performance.now`, which deadlines read. Not fake timers: `expect.poll` would
 * move those.
 */
const clockAt = (start: number, clock: { now: () => number } = Date) => {
  let now = start;
  vi.spyOn(clock, "now").mockImplementation(() => now);
  return { set: (to: number) => void (now = to) };
};

describe("F-557: the protected front's log of a picture's read", () => {
  it("F-557: names each request's route, picture, status and time, and never a path or a query", () => {
    const requests = [
      asked(
        { meta: "1", source: SOURCE, sessionKey: "agent:pip:check" },
        { at: 1_200, status: 200, ms: 340, ended: "sent" },
      ),
      asked(
        { source: SOURCE, sessionKey: "agent:pip:check", mediaTicket: TICKET },
        { at: 1_600, ms: 30_004, ended: "closed" },
      ),
      asked(
        { meta: "1", source: "media://inbound/moved---1a2b.png" },
        { at: 1_250, status: 302, ms: 3, ended: "sent" },
      ),
      asked(
        { source: SOURCE, mediaTicket: TICKET },
        { at: 2_000, status: 200, ms: 90, ended: "closed" },
      ),
      asked({ source: SOURCE, mediaTicket: TICKET }, { at: 31_000 }),
      { ...asked({}, { at: 400, status: 404, ms: 2, ended: "sent" }), url: "/elsewhere" },
      // A picture that isn't one of F-557's own, by a name that could be anyone's.
      asked(
        { meta: "1", source: "media://inbound/agent-pip-check---1a2b.png" },
        { at: 2_500, status: 200, ms: 5, ended: "sent" },
      ),
      // Clawtrate's outgoing media route, whose path holds the task's session key; a path that
      // starts as the media route's; and an address that isn't one, with a method Node allows.
      {
        ...asked({}, { at: 3_000, status: 404, ms: 1, ended: "sent" }),
        url: `/api/chat/media/outgoing/${encodeURIComponent(SESSION)}/a1/full?mediaTicket=${TICKET}`,
      },
      {
        ...asked({}, { at: 3_100, status: 404, ms: 1, ended: "sent" }),
        url: `${ROUTE}/${SESSION}?source=${encodeURIComponent(SOURCE)}`,
      },
      {
        ...asked({}, { at: 3_200, status: 400, ms: 1, ended: "sent" }),
        method: "M-SEARCH",
        url: `http://[${SESSION}/`,
      },
    ];
    const log = describeFrontRequests(requests);
    expect(log.split("\n")).toEqual([
      "+1.2 s GET ticket for shot -> 200 in 340 ms",
      "+1.6 s GET media for shot -> no answer: closed after 30004 ms",
      "+1.3 s GET ticket for moved -> 302 in 3 ms",
      "+2.0 s GET media for shot -> 200, cut off: closed after 90 ms",
      "+31.0 s GET media for shot -> no answer yet",
      "+0.4 s GET elsewhere -> 404 in 2 ms",
      "+2.5 s GET ticket -> 200 in 5 ms",
      "+3.0 s GET elsewhere -> 404 in 1 ms",
      "+3.1 s GET elsewhere -> 404 in 1 ms",
      "+3.2 s other elsewhere -> 400 in 1 ms",
    ]);
    // No path, query, ticket, task or picture reference: the log is public in CI.
    for (const secret of [
      TICKET,
      "agent",
      "pip",
      "check",
      "0b1c2d3e",
      "mediaTicket",
      "sessionKey",
      "/",
      "?",
      "%",
      "__openclaw__",
    ])
      expect(log).not.toContain(secret);
    expect(describeFrontRequests([])).toBe("(no requests)");
  });

  it("F-557: a request passed to the gateway says when the gateway answered, or that it hadn't, and the gateway log's lines then by their time and a fixed tag alone", () => {
    const opened = Date.UTC(2026, 10, 28, 12, 0, 0, 0);
    // Made up, and built here: a home folder, a session key and a device in the log's own words.
    const home = ["", "Users", "someone"].join("/");
    const ticketFor = { meta: "1", source: SOURCE, sessionKey: SESSION };
    const requests = [
      // Answered by the gateway 11.6 s after the app gave up.
      asked(ticketFor, {
        at: 542_400,
        ms: 29_610,
        ended: "closed",
        gateway: { status: 200, ms: 41_200 },
      }),
      // Not answered by the end of the step, after the app gave up, or with the app still waiting.
      asked(ticketFor, { at: 600_000, ms: 30_000, ended: "closed", gateway: {} }),
      asked(
        { source: SOURCE, sessionKey: SESSION, mediaTicket: TICKET },
        { at: 670_000, gateway: {} },
      ),
      // The gateway couldn't be reached; and it answered as the app gave up, with nothing logged.
      asked(ticketFor, { at: 10_000, ms: 3, ended: "closed", gateway: { failed: true, ms: 2 } }),
      asked(ticketFor, { at: 30_000, ms: 5, ended: "closed", gateway: { status: 503, ms: 4 } }),
      // Sent whole: the gateway's answer is the one the app had.
      asked(ticketFor, {
        at: 20_000,
        status: 200,
        ms: 40,
        ended: "sent",
        gateway: { status: 200, ms: 38 },
      }),
    ];
    const log = [
      "2026-11-28T12:09:02.000+00:00 [ws] ⇄ res ✓ chat.history 275ms conn=ed8357e0…c78c",
      `2026-11-28T12:09:03.000+00:00 [sqlite/transaction] slow SQLite transaction step database=${home}/.openclaw-clawtrate-dev-ios/state/openclaw.sqlite`,
      `[sqlite/transaction] slow SQLite transaction hold database=${home}/.openclaw-clawtrate-dev-ios/state/openclaw.sqlite`,
      `2026-11-28T07:09:10.500-05:00 [session-events] session event execution failed sessionKey=${SESSION}`,
      `2026-11-28T12:09:20.000Z [gateway] GET ${ROUTE}?source=${encodeURIComponent(SOURCE)}&mediaTicket=${TICKET}`,
      `2026-11-28T12:09:30.000+00:00 [plugins/clawtrate-${SESSION}] started`,
      `2026-11-28T12:09:31.000+00:00 [${home}/notes] read`,
      "2026-11-28T12:09:50.000+00:00 [diagnostic] liveness heartbeat delayed: overdue=2091ms",
      "2026-11-28T12:10:30.000+00:00 [admission] closed: suspend phase",
      "2026-11-28T12:11:12.000+00:00 [diagnostic] liveness heartbeat delayed: overdue=3496ms",
      "2026-11-28T12:11:20.000+00:00 [ws] ⇄ res ✓ device.pair.list 577ms",
      "2026-11-28T12:00:10.001+00:00 [gateway] device pairing approved device=ee1dcb79509c9ab2",
      "2026-11-28T12:00:20.010+00:00 [ws] ⇄ res ✓ chat.send 443ms runId=7d0b2f93",
      "2026-11-28T12:09:04.000+00:00 not a tag",
    ].join("\n");
    const described = describeFrontRequests(requests, {
      opened,
      now: opened + 675_000,
      gatewayLog: log,
    });
    expect(described.split("\n")).toEqual([
      "+542.4 s GET ticket for shot -> no answer: closed after 29610 ms; the gateway answered 200 after 41200 ms",
      "  The gateway's log then:",
      "    +543.0 s 12:09:03.000Z [sqlite/transaction]",
      "    +550.5 s 12:09:10.500Z [session-events]",
      "    +560.0 s 12:09:20.000Z [gateway]",
      "    +570.0 s 12:09:30.000Z [other]",
      "    +571.0 s 12:09:31.000Z [other]",
      "+600.0 s GET ticket for shot -> no answer: closed after 30000 ms; the gateway hadn't answered after 75000 ms",
      "  The gateway's log then:",
      "    +630.0 s 12:10:30.000Z [admission]",
      "    +672.0 s 12:11:12.000Z [diagnostic]",
      "+670.0 s GET media for shot -> no answer yet; the gateway hadn't answered after 5000 ms",
      "  The gateway's log then:",
      "    +672.0 s 12:11:12.000Z [diagnostic]",
      "+10.0 s GET ticket for shot -> no answer: closed after 3 ms; the gateway's connection failed after 2 ms",
      "  The gateway's log then:",
      "    +10.0 s 12:00:10.001Z [gateway]",
      "+30.0 s GET ticket for shot -> no answer: closed after 5 ms; the gateway answered 503 after 4 ms",
      "  The gateway's log then: (no lines)",
      "+20.0 s GET ticket for shot -> 200 in 40 ms",
    ]);
    // Nothing of a log line's words, nor of an address: the log is public in CI.
    for (const secret of [
      TICKET,
      SESSION,
      home,
      "agent",
      "pip",
      "someone",
      "clawtrate",
      "database",
      "sqlite ",
      "mediaTicket",
      "sessionKey",
      "device=",
      "ee1dcb79",
      "conn=",
      "runId",
      "chat.",
      "?",
      "%",
      "__openclaw__",
    ])
      expect(described).not.toContain(secret);
  });

  it("F-557: a long stretch of the gateway's log prints its first 20 lines and its last 20", () => {
    const opened = Date.UTC(2026, 10, 28, 12, 0, 0, 0);
    const log = Array.from(
      { length: 45 },
      (_, i) => `2026-11-28T12:00:${String(i).padStart(2, "0")}.000Z [ws] line ${i}`,
    ).join("\n");
    const [request] = [asked({}, { at: 0, ms: 100, ended: "closed", gateway: {} })];
    const lines = describeFrontRequests([request!], {
      opened,
      now: opened + 60_000,
      gatewayLog: log,
    }).split("\n");
    expect(lines).toHaveLength(2 + 20 + 1 + 20);
    expect(lines.slice(2, 4)).toEqual([
      "    +0.0 s 12:00:00.000Z [ws]",
      "    +1.0 s 12:00:01.000Z [ws]",
    ]);
    expect(lines[22]).toBe("    (5 more)");
    expect(lines.at(-1)).toBe("    +44.0 s 12:00:44.000Z [ws]");
  });
});

describe("F-557: the protected front keeps each answer's end", () => {
  let server: Server | null = null;
  afterEach(async () => {
    vi.restoreAllMocks();
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  /**
   * A server that keeps each request's end. It answers `/quick` at once, and hands `/slow` to the
   * test (`held`) once it has it, unanswered: the test says when, and whether, it is answered.
   */
  async function front() {
    const requests: FrontRequest[] = [];
    const opened = Date.now();
    let hold: (res: ServerResponse) => void = () => {};
    server = createServer((req, res) => {
      const each = asked({}, { url: req.url ?? "", at: Date.now() - opened });
      requests.push(each);
      trackAnswer(each, res, opened);
      if (req.url === "/slow") hold(res);
      else res.writeHead(201).end("ok");
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    /** The next `/slow` request's answer, once the server has the request. */
    const held = () => new Promise<ServerResponse>((resolve) => (hold = resolve));
    return { requests, port, opened, held };
  }

  /** The app's GET, and the status it was answered, once its answer ended, or null. */
  const ask = (port: number, path: string) => {
    const app = request({ host: "127.0.0.1", port, path, agent: false });
    const answered = new Promise<number | null>((resolve) => {
      app.on("response", (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? null));
      });
      app.on("error", () => resolve(null));
    });
    app.end();
    return { app, answered };
  };

  /** When the test's clock starts (`clockAt`). */
  const T0 = Date.UTC(2026, 10, 28, 12, 0, 0);

  it("F-557: an answer sent whole keeps its status and how long it took", async () => {
    const clock = clockAt(T0);
    const { requests, port, held } = await front();
    const slow = held();
    const app = ask(port, "/slow");
    const res = await slow;
    // The server has the request: 250 ms pass, then it answers.
    clock.set(T0 + 250);
    res.writeHead(200).end("late");
    expect(await app.answered).toBe(200);
    expect(await ask(port, "/quick").answered).toBe(201);
    await expect.poll(() => requests.map(({ ended }) => ended)).toEqual(["sent", "sent"]);
    expect(requests.map(({ url, status, at, ms }) => ({ url, status, at, ms }))).toEqual([
      { url: "/slow", status: 200, at: 0, ms: 250 },
      { url: "/quick", status: 201, at: 250, ms: 0 },
    ]);
  });

  it("F-557: a connection closed before any answer keeps no status, and when it closed", async () => {
    const clock = clockAt(T0);
    const { requests, port, held } = await front();
    const slow = held();
    const { app } = ask(port, "/slow");
    // The server has the request, and doesn't answer it: 250 ms pass, then the app gives up.
    await slow;
    clock.set(T0 + 250);
    app.destroy();
    await expect.poll(() => requests[0]?.ended).toBe("closed");
    expect(requests[0]!.status).toBeUndefined();
    expect(requests[0]).toMatchObject({ at: 0, ms: 250 });
  });
});

describe("F-557: the protected front keeps the gateway's side of what it passed on", () => {
  const servers: Server[] = [];
  // The app keeps its connections open between requests, as the iPhone does, and asks for the
  // same of the gateway: the front passes that on.
  let phone = new Agent({ keepAlive: true });
  /** Folders of the tests' own, removed after each. */
  const folders: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    phone.destroy();
    phone = new Agent({ keepAlive: true });
    for (const server of servers.splice(0).filter((each) => each.listening)) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const listen = async (server: Server) => {
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as { port: number }).port;
  };

  /**
   * A front that passes each request to the gateway on `gatewayPort` (`passToGateway`), as the
   * protected front does, and keeps what it was asked.
   */
  async function front(gatewayPort: number) {
    const requests: FrontRequest[] = [];
    const upstreams = new Set<ClientRequest>();
    const opened = Date.now();
    const port = await listen(
      createServer((req, res) => {
        const each = asked({}, { url: req.url ?? "", at: Date.now() - opened });
        requests.push(each);
        trackAnswer(each, res, opened);
        passToGateway(each, req, res, gatewayPort, opened, upstreams);
      }),
    );
    return { requests, upstreams, opened, port };
  }

  /** A gateway that holds each request it is asked until the test answers it. */
  async function holdingGateway() {
    const held: ServerResponse[] = [];
    const server = createServer((_req, res) => void held.push(res));
    return { server, held, port: await listen(server) };
  }

  /** The app asks the front, and gives up once the gateway holds its request, as at its limit. */
  async function giveUp(port: number, held: ServerResponse[], requests: FrontRequest[]) {
    const app = request({ host: "127.0.0.1", port, path: "/ticket", agent: phone });
    app.on("error", () => {});
    app.end();
    await expect.poll(() => held.length).toBe(1);
    app.destroy();
    await expect.poll(() => requests[0]?.ended).toBe("closed");
  }

  it("F-557: a gateway that answers after the app gave up is kept with its status and time, and its request then ends", async () => {
    const clock = clockAt(Date.UTC(2026, 10, 28, 12, 0, 0));
    const gateway = await holdingGateway();
    const { requests, upstreams, opened, port } = await front(gateway.port);
    await giveUp(port, gateway.held, requests);
    // Still asked of the gateway after the app gave up, which answers 1 s later.
    expect(upstreams.size).toBe(1);
    clock.set(opened + 1_000);
    gateway.held[0]!.writeHead(200, { "content-type": "application/json" }).end("{}");
    await expect.poll(() => requests[0]!.gateway?.status).toBe(200);
    const [late] = requests;
    expect(late).toMatchObject({
      at: 0,
      ms: 0,
      ended: "closed",
      gateway: { status: 200, ms: 1_000 },
    });
    expect(late!.status).toBeUndefined();
    const described = describeFrontRequests(requests, { opened, now: Date.now(), gatewayLog: "" });
    expect(described.split("\n")[0]).toBe(
      "+0.0 s GET elsewhere -> no answer: closed after 0 ms; the gateway answered 200 after 1000 ms",
    );
    // With no app to send it to, the answer's request ends.
    await expect.poll(() => upstreams.size).toBe(0);
  });

  it("F-557: a gateway that hasn't answered by the end of the step is said so, and the front's close ends its request so nothing waits on it", async () => {
    const gateway = await holdingGateway();
    const { requests, upstreams, opened, port } = await front(gateway.port);
    await giveUp(port, gateway.held, requests);
    const [waiting] = requests;
    const now = Date.now();
    expect(describeFrontRequests(requests, { opened, now, gatewayLog: "" }).split("\n")[0]).toBe(
      `+${(waiting!.at / 1000).toFixed(1)} s GET elsewhere -> no answer: closed after ${waiting!.ms} ms; the gateway hadn't answered after ${now - opened - waiting!.at} ms`,
    );
    expect(upstreams.size).toBe(1);
    // The front's close ends it: the gateway's side closes, and the gateway can close without
    // its connections cut for it.
    const ended = new Promise<void>((resolve) => gateway.held[0]!.on("close", () => resolve()));
    endUpstreams(upstreams);
    await ended;
    await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
    expect(upstreams.size).toBe(0);
    // Ending it isn't the gateway's failure.
    expect(waiting!.gateway).toEqual({});
  });

  it("F-557: a gateway that can't be reached is said so, with when", async () => {
    const gone = createServer();
    const gonePort = await listen(gone);
    await new Promise<void>((resolve) => gone.close(() => resolve()));
    const { requests, upstreams, opened, port } = await front(gonePort);
    const app = request({ host: "127.0.0.1", port, path: "/ticket", agent: phone });
    app.on("error", () => {});
    app.end();
    await expect.poll(() => requests[0]?.ended).toBe("closed");
    const [refused] = requests;
    expect(refused!.gateway).toEqual({ failed: true, ms: expect.any(Number) });
    expect(
      describeFrontRequests(requests, { opened, now: Date.now(), gatewayLog: "" }).split("\n")[0],
    ).toMatch(/ -> no answer: closed after \d+ ms; the gateway's connection failed after \d+ ms$/);
    await expect.poll(() => upstreams.size).toBe(0);
  });

  it("F-557: the front's close ends a request to the gateway still running, and keeps no socket in Node's pool", async () => {
    const gateway = await holdingGateway();
    const server = createServer();
    servers.push(server);
    const front = await serveFront(server, "127.0.0.1", gateway.port);
    const ask = (path: string) => {
      const app = request({ host: "127.0.0.1", port: front.port, path, agent: phone });
      const answered = new Promise<number | undefined>((resolve) => {
        app.on("response", (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode));
        });
        app.on("error", () => resolve(undefined));
      });
      app.end();
      return { app, answered };
    };

    // An answer the gateway gives whole: its connection closes with it, kept in no pool.
    const whole = ask("/whole");
    await expect.poll(() => gateway.held.length).toBe(1);
    gateway.held[0]!.writeHead(200).end("{}");
    expect(await whole.answered).toBe(200);
    const pooled = [...Object.keys(globalAgent.sockets), ...Object.keys(globalAgent.freeSockets)];
    expect(pooled.filter((name) => name.includes(`:${gateway.port}:`))).toEqual([]);

    // A request the gateway still holds when the front closes, after the app gave up.
    const kept = ask("/kept");
    await expect.poll(() => gateway.held.length).toBe(2);
    // The connection the request came on: an answer ends the response, not the connection,
    // which closes when the front lets go of it, at the front's close, or once its answer came.
    const connection = gateway.held[1]!.socket!;
    const letGo = new Promise<void>((resolve) => connection.once("close", () => resolve()));
    kept.app.destroy();
    await expect.poll(() => front.requests[1]?.ended).toBe("closed");
    await front.close();
    // An answer the gateway gives now reaches nothing: the close ended the request.
    gateway.held[1]!.writeHead(200).end("{}");
    await letGo;
    expect(front.requests[1]!.gateway).toEqual({});
    // Nothing of the front holds the gateway.
    await new Promise<void>((resolve) => gateway.server.close(() => resolve()));
  });

  /** A folder of the test's own for a gateway log, removed after it. */
  const logFolder = () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-gateway-log-"));
    folders.push(dir);
    return dir;
  };

  it("saves both development logs for the current run and redacts its gateway token", () => {
    const instance = "ios-test";
    const runRoot = logFolder();
    const output = join(runRoot, "saved");
    const paths = { runRoot, output };
    const { connectionFile, runDir } = openInstance(instance, paths);
    const token = "fixture-gateway-token";
    mkdirSync(runDir, { recursive: true });
    writeFileSync(connectionFile, JSON.stringify({ runId: "this-run", token }));
    writeFileSync(join(runDir, "gateway.log"), "[diagnostic] session lane wait\n");

    saveDevLogs(instance, "another-run", paths);
    expect(existsSync(output)).toBe(false);
    saveDevLogs(instance, "this-run", paths);
    expect(readFileSync(join(output, "gateway.log"), "utf8")).toBe(
      "[diagnostic] session lane wait\n",
    );
    expect(existsSync(join(output, "provider.log"))).toBe(false);

    writeFileSync(join(runDir, "gateway.log"), `[agent/embedded] turn ended with ${token}\n`);
    writeFileSync(join(runDir, "provider.log"), `completion last=assistant:"${token}"\n`);
    saveDevLogs(instance, "this-run", paths);
    expect(readFileSync(join(output, "gateway.log"), "utf8")).toBe(
      "[agent/embedded] turn ended with [redacted]\n",
    );
    expect(readFileSync(join(output, "provider.log"), "utf8")).toBe(
      'completion last=assistant:"[redacted]"\n',
    );
  });

  it("F-557: described as it was when the step failed, an answer the gateway gave afterwards is told as later, and its log is the one there was then", async () => {
    const start = Date.UTC(2026, 10, 28, 12, 0, 0);
    const clock = clockAt(start);
    const log = join(logFolder(), "gateway.log");
    writeFileSync(
      log,
      "2026-11-28T12:00:30.000Z [sqlite/transaction] slow SQLite transaction step\n",
    );
    const gateway = await holdingGateway();
    const server = createServer();
    servers.push(server);
    const front = await serveFront(server, "127.0.0.1", gateway.port, undefined, () =>
      gatewayLog(log),
    );
    const app = request({ host: "127.0.0.1", port: front.port, path: "/ticket", agent: phone });
    app.on("error", () => {});
    app.end();
    await expect.poll(() => gateway.held.length).toBe(1);
    // The step fails 60 s on, with the gateway's answer still to come.
    clock.set(start + 60_000);
    const failed = front.snapshot();
    // Right after, in the same millisecond, the gateway writes a line; and later another.
    appendFileSync(
      log,
      "2026-11-28T12:01:00.000Z [ws] in the same millisecond, after the snapshot\n",
    );
    appendFileSync(log, "2026-11-28T12:01:03.000Z [ws] after the step failed\n");
    // 5 s later, during the reads that explain the failure, the gateway answers.
    clock.set(start + 65_000);
    gateway.held[0]!.writeHead(200, { "content-type": "application/json" }).end("{}");
    await expect.poll(() => front.requests[0]!.ended).toBe("sent");
    expect(front.describe(failed).split("\n")).toEqual([
      "+0.0 s GET elsewhere -> no answer yet; the gateway hadn't answered after 60000 ms; it answered 200 after 65000 ms, after the step failed",
      "  The gateway's log then:",
      "    +30.0 s 12:00:30.000Z [sqlite/transaction]",
    ]);
    // Described as it is now, the same request was answered.
    expect(front.describe().split("\n")).toEqual(["+0.0 s GET elsewhere -> 200 in 65000 ms"]);
    await front.close();
  });

  it("F-557: a gateway log that can't be read leaves the front's requests as they were, and says it couldn't be read", async () => {
    // A folder where the log should be: it is there, and can't be read as a file.
    const log = join(logFolder(), "gateway.log");
    mkdirSync(log);
    expect(gatewayLog(log)).toBeNull();
    expect(gatewayLog(join(logFolder(), "none.log"))).toBe("");
    const start = Date.UTC(2026, 10, 28, 12, 0, 0);
    const clock = clockAt(start);
    const gateway = await holdingGateway();
    const server = createServer();
    servers.push(server);
    const front = await serveFront(server, "127.0.0.1", gateway.port, undefined, () =>
      gatewayLog(log),
    );
    const app = request({ host: "127.0.0.1", port: front.port, path: "/ticket", agent: phone });
    app.on("error", () => {});
    app.end();
    await expect.poll(() => gateway.held.length).toBe(1);
    clock.set(start + 60_000);
    expect(front.describe(front.snapshot()).split("\n")).toEqual([
      "+0.0 s GET elsewhere -> no answer yet; the gateway hadn't answered after 60000 ms",
      "  The gateway's log then: (it couldn't be read)",
    ]);
    await front.close();
  });

  it("F-557: a close bounded in time leaves no timer once it is done", async () => {
    const timers = () => process.getActiveResourcesInfo().filter((each) => each === "Timeout");
    // Done at once, so nothing but the close runs in between: no other timer comes or goes.
    const before = timers().length;
    await closeWithin(Promise.resolve(), 60_000);
    expect(timers()).toHaveLength(before);
  });
});

describe("F-557: the app's reasons, from its log", () => {
  it("F-557: keeps only lines that end with exactly the app's record, and only the record", () => {
    const at =
      "2026-11-28 10:00:00.123 E  Clawtrate[4021:7f1a] [com.facebook.react.log:javascript]";
    const log = [
      `${at} [picture] reason=too-slow`,
      `${at} [picture] reason=gateway-answered status=503`,
      "[picture] reason=parts-missing",
      // The app's old line, and any other line holding the marker, whatever it carries.
      `${at} [picture] A sent picture didn't load: Bearer tok-4f1c9a`,
      `${at} [picture] reason=too-slow https://gateway.example/?mediaTicket=${TICKET}`,
      `${at} [picture] reason=too-slow status=503 ${SESSION}`,
      `${at} [picture] reason=agent:pip:check`,
      `${at} [picture] reason=no-such-reason`,
      `${at} [picture] reason=gateway-answered status=5031`,
      `${at} [picture] reason=gateway-answered status=abc`,
      `${at} [picture]  reason=too-slow`,
      `${at} x[picture] reason=too-slow`,
      `${at} [picture] reason=too-slow\u0000/private/var/mobile`,
      `${at} [core] could not start: ${SESSION}`,
    ].join("\n");
    expect(pictureReasons(log)).toEqual([
      "[picture] reason=too-slow",
      "[picture] reason=gateway-answered status=503",
      "[picture] reason=parts-missing",
    ]);
    expect(pictureReasons("")).toEqual([]);
  });
});

describe("F-557: what explains a failure never takes Maestro's place", () => {
  const MAESTRO = 'Steps "picture-far" failed: sent-picture not found';
  const FAILED_SCREEN = `{"text":"shot.png, 1 KB. ${SENT_PICTURE_LINES.failed}"}`;
  const LOG = "2026-11-28 E  Clawtrate[1:2] [picture] reason=too-slow";
  const FRONT = [
    asked(
      { meta: "1", source: SOURCE, sessionKey: SESSION },
      { at: 1_000, status: 200, ms: 4, ended: "sent" },
    ),
  ];
  const reads = (more: Partial<PictureFailureReads>): PictureFailureReads => ({
    screen: async () => FAILED_SCREEN,
    front: () => describeFrontRequests(FRONT),
    log: () => LOG,
    ...more,
  });
  const never = () => new Promise<never>(() => {});
  const printed = () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    return { text: () => spy.mock.calls.map((call) => call.join(" ")).join("\n"), spy };
  };
  /** What a test leaves to be undone after it, whether it passed or not. */
  const cleanups: Array<() => unknown> = [];
  /**
   * Whether `file` exists, waited for until it does: no longer once `done` says so, nor past
   * `ms`, nor once the test's cleanup runs, so a stand-in that never starts holds nothing.
   */
  async function appeared(file: string, done: () => boolean, ms = 10_000): Promise<boolean> {
    const stop = new AbortController();
    cleanups.push(() => stop.abort());
    const waiting = AbortSignal.any([AbortSignal.timeout(ms), stop.signal]);
    while (!existsSync(file) && !done() && !waiting.aborted)
      await new Promise((resolve) => setImmediate(resolve));
    return existsSync(file);
  }
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });
  /** Whether a process runs, by its PID: one killed and reaped is gone. */
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /** A Maestro run's process, standing in: what it does when killed, and how it has exited. */
  type FakeChild = {
    kill: MaestroChild["kill"];
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
  };
  type FakeRun = {
    args: string[];
    running: boolean;
    child: FakeChild;
    end: (error: Error) => void;
  };
  const driverNotStarted = () =>
    Object.assign(new Error("hierarchy failed"), { stderr: "iOS driver not ready in time" });

  /**
   * Maestro, standing in for `screenText`'s runner. Its first run says that the driver didn't
   * start, at once with `first`, or when the test calls `tell`, or else runs until it is killed;
   * any later run runs until killed. `killed` says what a SIGKILL does to a run: by default its
   * process exits and the run ends at once. `runs` keeps what each run was asked, and whether it
   * still runs.
   */
  function standIn(
    options: {
      first?: "driver didn't start" | "driver didn't start, when told";
      killed?: (run: FakeRun) => void;
    } = {},
  ) {
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO", "maestro");
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    const killed =
      options.killed ??
      ((run: FakeRun) => {
        run.child.signalCode = "SIGKILL";
        run.end(new Error("killed"));
      });
    const runs: FakeRun[] = [];
    const maestro: MaestroRun = (_file, args) => {
      const child: FakeChild = {
        exitCode: null,
        signalCode: null,
        kill: () => {
          killed(run);
          return true;
        },
      };
      const run: FakeRun = { args, running: true, child, end: () => {} };
      runs.push(run);
      const done = new Promise<never>((_resolve, reject) => {
        run.end = (error) => {
          run.running = false;
          reject(error);
        };
      });
      if (runs.length === 1 && options.first === "driver didn't start") run.end(driverNotStarted());
      if (runs.length === 1 && options.first === "driver didn't start, when told")
        tell = () => run.end(driverNotStarted());
      return { child, done };
    };
    let tell = () => {};
    return { runs, maestro, tell: () => tell() };
  }

  it("F-557: a screen read past its time is stopped before the guard returns, its second try included", async () => {
    printed();
    // The clock deadlines read stands still, so a slow machine can't pass the deadline before the
    // second try; the guard's timer still runs.
    clockAt(1_000, performance);
    const { runs, maestro } = standIn({ first: "driver didn't start" });
    const error = new Error(MAESTRO);
    const screen = (signal: AbortSignal, deadline: number) => screenText(signal, deadline, maestro);
    expect(await pictureFailure(error, reads({ screen }), 50)).toBe(error);
    // The driver didn't start, so the screen was read again, and that read ended with the guard.
    expect(runs.map(({ args }) => args.at(-1))).toEqual([
      "--no-reinstall-driver",
      "--reinstall-driver",
    ]);
    expect(runs.filter(({ running }) => running)).toEqual([]);
  });

  it("F-557: a screen read stopped by the guard starts no second try after it", async () => {
    printed();
    // Killed, the first try says the driver didn't start, as a try would that hadn't yet.
    const { runs, maestro } = standIn({ killed: (run) => run.end(driverNotStarted()) });
    const error = new Error(MAESTRO);
    const screen = (signal: AbortSignal, deadline: number) => screenText(signal, deadline, maestro);
    expect(await pictureFailure(error, reads({ screen }), 50)).toBe(error);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.running).toBe(false);
  });

  it("F-557: a screen read that begins past the guard's deadline, before its timer has run, starts no try", async () => {
    const out = printed();
    const start = 1_000;
    const clock = clockAt(start, performance);
    const { runs, maestro } = standIn();
    const error = new Error(MAESTRO);
    const screen = (signal: AbortSignal, deadline: number) => {
      clock.set(start + 60_000);
      return screenText(signal, deadline, maestro);
    };
    expect(await pictureFailure(error, reads({ screen }), 60_000)).toBe(error);
    expect(runs).toEqual([]);
    expect(out.text()).toContain("F-557: the screen couldn't be read (it timed out).");
  });

  it("F-557: a first try that fails past the guard's deadline, before its timer has run, starts no second try", async () => {
    const out = printed();
    // The clock deadlines read, which only the test moves, and a guard whose timer won't run
    // during the test.
    const start = 1_000;
    const clock = clockAt(start, performance);
    const { runs, maestro, tell } = standIn({ first: "driver didn't start, when told" });
    const error = new Error(MAESTRO);
    const guard = pictureFailure(
      error,
      reads({ screen: (signal, deadline) => screenText(signal, deadline, maestro) }),
      60_000,
    );
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    // The deadline passes, and the first try says the driver didn't start before the timer runs.
    clock.set(start + 60_000);
    tell();
    // A second try would start before anything else ran: once the queue is empty, there is none.
    await new Promise((resolve) => setImmediate(resolve));
    expect(runs).toHaveLength(1);
    expect(await guard).toBe(error);
    expect(out.text()).toContain("F-557: the screen couldn't be read (it timed out).");
  });

  it("F-557: a wall clock moved forward doesn't make the guard's deadline pass: the second try still starts", async () => {
    const out = printed();
    // The clock deadlines read stands still, with a guard whose timer won't run during the test;
    // the wall clock jumps an hour ahead.
    clockAt(1_000, performance);
    const wall = clockAt(Date.UTC(2026, 10, 28, 12, 0, 0));
    const { runs, maestro, tell } = standIn({ first: "driver didn't start, when told" });
    const error = new Error(MAESTRO);
    const guard = pictureFailure(
      error,
      reads({ screen: (signal, deadline) => screenText(signal, deadline, maestro) }),
      60_000,
    );
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    wall.set(Date.UTC(2026, 10, 28, 13, 0, 0));
    tell();
    // A second try starts before anything else runs.
    await new Promise((resolve) => setImmediate(resolve));
    expect(runs.map(({ args }) => args.at(-1))).toEqual([
      "--no-reinstall-driver",
      "--reinstall-driver",
    ]);
    // It fails too, within the read's time: the read threw, and didn't time out.
    runs[1]!.end(new Error("hierarchy failed"));
    expect(await guard).toBe(error);
    expect(out.text()).toContain("F-557: the screen couldn't be read (it threw).");
  });

  it("F-557: the guard waits for a stopped screen read until its run has ended, though that takes longer than the read's time", async () => {
    const out = printed();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // Killed, the run's process takes 5 s to go, and the run ends then.
    const { runs, maestro } = standIn({
      killed: (run) =>
        void setTimeout(() => {
          run.child.signalCode = "SIGKILL";
          run.end(new Error("killed"));
        }, 5_000),
    });
    const error = new Error(MAESTRO);
    let returned = false;
    const guard = pictureFailure(
      error,
      reads({ screen: (signal, deadline) => screenText(signal, deadline, maestro) }),
      1_000,
    ).finally(() => (returned = true));
    // The read's time runs out, and the run is killed; the read's time passes once more.
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(runs.map(({ running }) => running)).toEqual([true]);
    expect(returned).toBe(false);
    // The run ends, and only then does the guard return.
    await vi.advanceTimersByTimeAsync(1);
    expect(await guard).toBe(error);
    expect(runs.map(({ running }) => running)).toEqual([false]);
    expect(out.text()).toContain("F-557: the screen couldn't be read (it timed out).");
  });

  it("F-557: a stopped screen read whose process is still alive after its SIGKILL is said not to have stopped, never ended", async () => {
    for (const [killed, line] of [
      // Alive: no exit code and no signal.
      [() => {}, "F-557: the screen couldn't be read (it didn't stop after SIGKILL)."],
      // Exited by its SIGKILL, with its output still held open by something else.
      [
        (run: FakeRun) => {
          run.child.signalCode = "SIGKILL";
        },
        "F-557: the screen couldn't be read (it was killed, but its output stayed open).",
      ],
    ] as const) {
      const out = printed();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { runs, maestro } = standIn({ killed });
      const error = new Error(MAESTRO);
      let returned = false;
      const guard = pictureFailure(
        error,
        reads({ screen: (signal, deadline) => screenText(signal, deadline, maestro) }),
        1_000,
      ).finally(() => (returned = true));
      await vi.advanceTimersByTimeAsync(1_000 + KILLED_MS - 1);
      expect(returned).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await guard).toBe(error);
      expect(runs.map(({ running }) => running)).toEqual([true]);
      expect(out.text()).toContain(line);
      expect(out.text()).not.toContain("timed out");
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  /**
   * Maestro, standing in as a real process: a shell script in a temporary folder that ignores
   * SIGTERM, as a process can, and says it runs, by its PID, in `started`, unless `silent`, then
   * runs on far longer than a test may. Each run is launched by the harness's own runner, and
   * owned from its launch: the test's cleanup kills one still running and waits for it to end,
   * then removes the folder.
   */
  function realStandIn(options: { silent?: true } = {}) {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-maestro-"));
    const started = join(dir, "started");
    const script = join(dir, "maestro");
    const says = options.silent
      ? ""
      : `echo $$ > "${started}.part" && mv "${started}.part" "${started}"\n`;
    writeFileSync(script, `#!/bin/sh\ntrap '' TERM\n${says}exec sleep 600\n`, { mode: 0o755 });
    vi.stubEnv("CLAWTRATE_IOS_MAESTRO", script);
    vi.stubEnv("CLAWTRATE_IOS_DEVICE", "booted");
    const launched: Array<ReturnType<MaestroRun>> = [];
    const maestro: MaestroRun = (file, args, runOptions) => {
      const run = maestroRun(file, args, runOptions);
      launched.push(run);
      return run;
    };
    cleanups.push(async () => {
      for (const { child, done } of launched) {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await done.catch(() => {});
      }
      rmSync(dir, { recursive: true, force: true });
    });
    return { dir, started, maestro, launched };
  }

  // A shell script with a shebang runs on POSIX alone.
  it.skipIf(process.platform === "win32")(
    "F-557: a real screen read past its time is killed though it ignores SIGTERM, and has exited before the guard returns",
    { timeout: 15_000 },
    async () => {
      printed();
      const { started, maestro } = realStandIn();
      // The guard's time runs out only once the stand-in runs: no timer decides the order.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const error = new Error(MAESTRO);
      let returned = false;
      const guard = pictureFailure(
        error,
        reads({ screen: (signal, deadline) => screenText(signal, deadline, maestro) }),
        60_000,
      ).finally(() => (returned = true));
      // Waited for until it runs, and no longer once the guard has returned, as it would if the
      // stand-in didn't start.
      expect(await appeared(started, () => returned), "the stand-in Maestro started").toBe(true);
      const pid = Number(readFileSync(started, "utf8"));
      expect(alive(pid)).toBe(true);
      vi.advanceTimersByTime(60_000);
      expect(await guard).toBe(error);
      expect(alive(pid)).toBe(false);
    },
  );

  it.skipIf(process.platform === "win32")(
    "F-557: a real stand-in whose start is never seen is killed and waited for by the test's cleanup",
    { timeout: 15_000 },
    async () => {
      printed();
      const { dir, started, maestro, launched } = realStandIn({ silent: true });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const guard = pictureFailure(
        new Error(MAESTRO),
        reads({ screen: (signal, deadline) => screenText(signal, deadline, maestro) }),
        60_000,
      );
      // The start isn't seen in time.
      expect(await appeared(started, () => false, 200)).toBe(false);
      expect(launched).toHaveLength(1);
      // The test's cleanup leaves no process and no folder.
      for (const cleanup of cleanups.splice(0)) await cleanup();
      const [run] = launched;
      expect(run!.child.exitCode !== null || run!.child.signalCode !== null).toBe(true);
      expect(existsSync(dir)).toBe(false);
      await guard;
    },
  );

  it("F-557: the wait for a stand-in's start ends with its time, with the guard, or with the test's cleanup", async () => {
    const missing = join(tmpdir(), `clawtrate-never-started-${process.pid}`);
    expect(await appeared(missing, () => false, 50)).toBe(false);
    let returned = false;
    const byGuard = appeared(missing, () => returned, 60_000);
    returned = true;
    expect(await byGuard).toBe(false);
    const byCleanup = appeared(missing, () => false, 60_000);
    for (const cleanup of cleanups.splice(0)) await cleanup();
    expect(await byCleanup).toBe(false);
  });

  it("F-557: with the line on screen, the front's requests and the app's reason join Maestro's failure", async () => {
    const out = printed();
    const maestro = new Error(MAESTRO);
    const thrown = (await pictureFailure(maestro, reads({}))) as Error;
    expect(thrown.cause).toBe(maestro);
    expect(thrown.message.split("\n")).toEqual([
      MAESTRO,
      "The protected front's requests:",
      "+1.0 s GET ticket for shot -> 200 in 4 ms",
      "The app's reason:",
      "[picture] reason=too-slow",
    ]);
    expect(out.text()).toContain("+1.0 s GET ticket for shot -> 200 in 4 ms");
  });

  it("F-557: a description that throws is noted, and the app's reason and Maestro's failure stand", async () => {
    printed();
    const maestro = new Error(MAESTRO);
    const thrown = (await pictureFailure(
      maestro,
      reads({
        front: () => {
          throw new Error(`Invalid URL /api/chat/media/outgoing/${SESSION}`);
        },
      }),
    )) as Error;
    expect(thrown.cause).toBe(maestro);
    expect(thrown.message.split("\n")).toEqual([
      MAESTRO,
      "The protected front's requests:",
      "(they couldn't be described: it threw)",
      "The app's reason:",
      "[picture] reason=too-slow",
    ]);
    expect(thrown.message).not.toContain(SESSION);
  });

  it(
    "F-557: a screen that can't be read, or doesn't answer, still prints the front's requests, and Maestro's failure is thrown as it was",
    { timeout: 2_000 },
    async () => {
      // One that doesn't answer ends once stopped, as Maestro's run does once killed.
      const stalls = (signal: AbortSignal) =>
        new Promise<never>((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("killed")), { once: true }),
        );
      for (const screen of [async () => Promise.reject(new Error("driver stopped")), stalls]) {
        const out = printed();
        const maestro = new Error(MAESTRO);
        expect(await pictureFailure(maestro, reads({ screen }), 50)).toBe(maestro);
        expect(out.text()).toContain(
          "The protected front's requests:\n+1.0 s GET ticket for shot -> 200 in 4 ms",
        );
        expect(out.text()).toContain("[picture] reason=too-slow");
        expect(out.text()).not.toContain("driver stopped");
        vi.restoreAllMocks();
      }
    },
  );

  it(
    "F-557: an app log that can't be read, or doesn't answer, is noted, and the front's requests and Maestro's failure stand",
    { timeout: 2_000 },
    async () => {
      for (const [log, note] of [
        [
          () => {
            throw new Error("log show: /private/var/mobile");
          },
          "(the app's log couldn't be read: it threw)",
        ],
        [never, "(the app's log couldn't be read: it timed out)"],
      ] as const) {
        printed();
        const maestro = new Error(MAESTRO);
        const thrown = (await pictureFailure(maestro, reads({ log }), 50)) as Error;
        expect(thrown.cause).toBe(maestro);
        expect(thrown.message.split("\n")).toEqual([
          MAESTRO,
          "The protected front's requests:",
          "+1.0 s GET ticket for shot -> 200 in 4 ms",
          "The app's reason:",
          note,
        ]);
        vi.restoreAllMocks();
      }
    },
  );

  it("F-557: a screen that shows another failure leaves Maestro's failure as it was, and prints nothing", async () => {
    const out = printed();
    const maestro = new Error(MAESTRO);
    expect(await pictureFailure(maestro, reads({ screen: async () => "{}" }))).toBe(maestro);
    expect(out.spy).not.toHaveBeenCalled();
  });
});

describe("F-507 F-509: confirm-code failure captures front counts and gateway handshake phase", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const tempDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-setup-handshake-"));
    folders.push(dir);
    return dir;
  };

  it("writes the uploaded hierarchy artifact and appends counts, closer and port-matched phase to the failure", async () => {
    const dir = tempDir();
    const logFile = join(dir, "gateway.log");
    const artifact = join(dir, "confirm-code", "screen-hierarchy", "setup-handshake.json");
    const gateway = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(gateway, "listening");
    const gwPort = (gateway.address() as { port: number }).port;
    const front = await serveFront(createServer(), "127.0.0.1", gwPort, undefined, () =>
      gatewayLog(logFile),
    );
    const bootstrapSecret = "bootstrap-token-secret-never-logged";
    const deviceId = "device-id-never-logged";
    const requestId = "request-id-never-logged";
    const started = Date.now();
    try {
      const incoming = once(gateway, "connection");
      const phone = new WebSocket(`ws://127.0.0.1:${front.port}`);
      await once(phone, "open");
      const [upstream, req] = (await incoming) as [WebSocket, { socket: { remotePort?: number } }];
      const upstreamPort = req.socket.remotePort!;
      const gotConnect = once(upstream, "message");
      phone.send(
        JSON.stringify({
          type: "req",
          id: "1:connect",
          method: "connect",
          params: { auth: { bootstrapToken: bootstrapSecret } },
        }),
      );
      await gotConnect;
      const phoneClosed = once(phone, "close");
      upstream.terminate();
      await phoneClosed;

      const tsEarlier = new Date(started - 5_000).toISOString();
      const tsOther = new Date(started + 100).toISOString();
      const tsTimeout = new Date(started + 200).toISOString();
      const tsClosed = new Date(started + 300).toISOString();
      writeFileSync(
        logFile,
        [
          `${tsEarlier} [ws] closed before connect conn=old peer=127.0.0.1:${upstreamPort}->127.0.0.1:${gwPort} code=1008 phase=auth_validated handshake=failed remotePort=${upstreamPort}`,
          `${tsOther} [ws] closed before connect conn=other peer=127.0.0.1:65500->127.0.0.1:${gwPort} code=1008 phase=auth_validated cause=pairing-required handshake=failed remotePort=65500 deviceId=${deviceId}`,
          `${tsTimeout} [ws] handshake timeout conn=mine peer=127.0.0.1:${upstreamPort}->127.0.0.1:${gwPort} remote=127.0.0.1 phase=auth_credentials_received`,
          `${tsClosed} [ws] closed before connect conn=mine peer=127.0.0.1:${upstreamPort}->127.0.0.1:${gwPort} remote=127.0.0.1 code=1006 reason=n/a phase=auth_credentials_received cause=handshake-timeout durationMs=16434 handshake=failed phase=auth_credentials_received remotePort=${upstreamPort} deviceId=${deviceId} requestId=${requestId} handshakeMs=15741`,
        ].join("\n"),
      );

      const maestro = new Error('Steps "confirm-code" failed: pairing-device-code not visible');
      const thrown = setupHandshakeFailure(maestro, () => front.setupHandshake(started), artifact);
      expect(thrown.cause).toBe(maestro);
      expect(thrown.message).toBe(
        [
          maestro.message,
          "Setup handshake capture: upgrades=1, bootstrapFrames=1, firstClose=gateway (code=1006), gateway phase=auth_credentials_received, handshake=failed, cause=handshake-timeout, code=1006, durationMs=16434, handshakeMs=15741 (matched by port)",
        ].join("\n"),
      );
      const written = readFileSync(artifact, "utf8");
      expect(JSON.parse(written)).toEqual({
        upgrades: 1,
        bootstrapFrames: 1,
        sockets: [
          expect.objectContaining({
            upstreamPort,
            firstClose: "gateway",
            firstCloseCode: 1006,
          }),
        ],
        gateway: {
          phase: "auth_credentials_received",
          handshake: "failed",
          cause: "handshake-timeout",
          code: 1006,
          durationMs: 16434,
          handshakeMs: 15741,
          matchedBy: "port",
        },
      });
      for (const secret of [bootstrapSecret, deviceId, requestId]) {
        expect(thrown.message).not.toContain(secret);
        expect(written).not.toContain(secret);
      }
    } finally {
      await front.close();
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
    }
  });

  it("distinguishes a phone-initiated close and avoids matching gateway lines when no upgrade happened", async () => {
    const dir = tempDir();
    const logFile = join(dir, "gateway.log");
    const gateway = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    await once(gateway, "listening");
    const gwPort = (gateway.address() as { port: number }).port;
    const front = await serveFront(createServer(), "127.0.0.1", gwPort, undefined, () =>
      gatewayLog(logFile),
    );
    const started = Date.now();
    try {
      const ts = new Date(started + 50).toISOString();
      writeFileSync(
        logFile,
        `${ts} [ws] closed before connect conn=other peer=127.0.0.1:65432->127.0.0.1:${gwPort} code=1006 reason=n/a phase=ws_upgrade_started cause=n/a handshake=pending remotePort=65432`,
      );
      // Before any phone upgrade, unrelated gateway closes stay unmatched.
      expect(front.setupHandshake(started)).toEqual({
        upgrades: 0,
        bootstrapFrames: 0,
        sockets: [],
        gateway: {
          phase: null,
          handshake: null,
          cause: null,
          code: null,
          durationMs: null,
          handshakeMs: null,
          matchedBy: "none",
        },
      });

      const incoming = once(gateway, "connection");
      const phone = new WebSocket(`ws://127.0.0.1:${front.port}`);
      await once(phone, "open");
      const [upstream] = (await incoming) as [WebSocket];
      const upstreamClosed = once(upstream, "close");
      phone.close(1000);
      await upstreamClosed;

      const captured = front.setupHandshake(started);
      expect(captured.upgrades).toBe(1);
      expect(captured.bootstrapFrames).toBe(0);
      expect(captured.sockets[0]?.firstClose).toBe("phone");
      expect(captured.sockets[0]?.firstCloseCode).toBe(1000);
      // Without a port match, falls back to the latest post-start `[ws]` phase and ignores `n/a`.
      expect(captured.gateway).toEqual({
        phase: "ws_upgrade_started",
        handshake: "pending",
        cause: null,
        code: 1006,
        durationMs: null,
        handshakeMs: null,
        matchedBy: "latest",
      });
    } finally {
      await front.close();
      await new Promise<void>((resolve) => gateway.close(() => resolve()));
    }
  });

  it("handles unreadable logs, write failures, and targets the workflow's uploaded screen-hierarchy path", () => {
    expect(SETUP_HANDSHAKE_FILE.replaceAll("\\", "/")).toMatch(
      /\/apps\/mobile\/build\/maestro\/confirm-code\/screen-hierarchy\/setup-handshake\.json$/,
    );
    expect(gatewayHandshakePhase(null)).toEqual({
      phase: null,
      handshake: null,
      cause: null,
      code: null,
      durationMs: null,
      handshakeMs: null,
      matchedBy: "unreadable",
    });
    expect(
      formatSetupHandshake({
        upgrades: 1,
        bootstrapFrames: 0,
        sockets: [
          {
            openedAt: 1,
            closedAt: null,
            upstreamPort: null,
            firstClose: null,
            firstCloseCode: null,
          },
        ],
        gateway: gatewayHandshakePhase(null),
      }),
    ).toBe(
      "Setup handshake capture: upgrades=1, bootstrapFrames=0, firstClose=none (still open), gateway phase=(log unreadable)",
    );

    const maestro = new Error('Steps "confirm-code" failed');
    // Unwritable path (target is an existing directory): message still carries the capture.
    const dir = tempDir();
    const withWriteError = setupHandshakeFailure(
      maestro,
      () => ({
        upgrades: 0,
        bootstrapFrames: 0,
        sockets: [],
        gateway: gatewayHandshakePhase(""),
      }),
      dir,
    );
    expect(withWriteError.cause).toBe(maestro);
    expect(withWriteError.message).toContain(
      "Setup handshake capture: upgrades=0, bootstrapFrames=0, gateway phase=(none)",
    );

    // If capture itself throws, Maestro's original error is returned unchanged.
    expect(
      setupHandshakeFailure(
        maestro,
        () => {
          throw new Error("boom");
        },
        join(dir, "unused.json"),
      ),
    ).toBe(maestro);
  });
});
