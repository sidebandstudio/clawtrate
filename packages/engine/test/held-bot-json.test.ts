// A bot's `bot.json` that can't be opened for a while, as while another program holds it: its runs go
// without its connected accounts and its Slack and Discord links, and all of them are back once the
// file can be read (#8612). A whole engine before stand-ins of Google and of the channel service.
import { publicEncrypt, randomUUID } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ScriptStep } from "@clawtrate/agents";
import { expect, it, onTestFinished } from "vitest";
import { scopeUrl, type GoogleScope, type ServiceWaiting } from "../src/wire/frames.ts";
import { CHANNEL, chatEngine, chatService, soon } from "./chat-service-stand-in.ts";
import { googleServer } from "./google-server.ts";
import { owner, type Frame } from "./socket.ts";

const DESK = "desk@example.com";
const calendar: ScriptStep = {
  type: "tool",
  id: "calendar",
  tool: "read_calendar",
  input: { account: DESK },
};
const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });

/** Connects the stand-in Google's account, as an app does once its browser has brought the code. */
async function signIn(
  { google, redirect }: Awaited<ReturnType<typeof googleServer>>,
  call: (kind: string, payload: Frame) => Promise<unknown>,
) {
  const port = 49_152;
  const start = (await call("connection.connect", { groups: google.groups, port })) as {
    scopes: GoogleScope[];
  } & Record<"id" | "clientId" | "nonce" | "challenge" | "publicKey", string>;
  const asked = new URLSearchParams({
    response_type: "code",
    client_id: start.clientId,
    redirect_uri: `http://127.0.0.1:${port}/`,
    access_type: "offline",
    prompt: "consent",
    nonce: start.nonce,
    scope: ["openid", "email", ...start.scopes.map(scopeUrl)].join(" "),
    code_challenge_method: "S256",
    code_challenge: start.challenge,
    state: "state",
  });
  // Nothing listens at the port: the code is read from where the browser would be sent.
  const { searchParams } = await redirect(`${google.testOrigin}/authorize?${asked}`);
  const code = Buffer.from(searchParams.get("code")!);
  const sealed = publicEncrypt({ key: start.publicKey, oaepHash: "sha256" }, code);
  await call("connection.finish", { id: start.id, sealed: sealed.toString("base64") });
}

async function setup() {
  const remote = await googleServer();
  onTestFinished(remote.close);
  Object.assign(remote.fake, { address: DESK, events: [{ id: "ev1", summary: "Harbour lunch" }] });
  const service = await chatService();
  /** What each run does, in the order they start. One it has to wait for holds its run until then. */
  const turns: (ScriptStep[] | Promise<ScriptStep[]>)[] = [];
  /** Whether sessions stay unopened until the engine closes. */
  let stuck = false;
  const options = {
    google: remote.google,
    answer: () => turns.shift() ?? [say("Done.")],
    opening: ({ signal }: { signal?: AbortSignal }) =>
      stuck
        ? new Promise<void>((resolve) => signal!.addEventListener("abort", () => resolve()))
        : undefined,
  };
  let engine = await chatEngine(service, options);
  const file = join(engine.home, "bots", "maple", "bot.json");
  onTestFinished(() => chmodSync(file, 0o600));
  const call = async (kind: string, payload: Frame): Promise<unknown> => {
    const answered = await engine.ask("call", kind, payload);
    if (answered.ok !== true) throw new Error(String(answered.reason));
    return answered.value;
  };
  await signIn(remote, call);
  const account = await soon(() => {
    const { connections } = engine.shell() as { connections?: { id: string }[] };
    expect(connections).toHaveLength(1);
    return connections![0]!.id;
  });
  const granted = await engine.ask("command", "grant.set", {
    connectionId: account,
    botId: "maple",
    capability: "calendar-read",
    mode: "allow",
    reviewed: engine.shell().sequence,
  });
  expect(granted.ok).toBe(true);
  const linkId = await engine.link();
  /** Under an id of its own: a command sent again after a restart only gets its first answer. */
  const command = async (kind: string, payload: Frame): Promise<Frame> => {
    const peer = await owner(engine.engine.port);
    const id = randomUUID();
    peer.send({ t: "command", id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.id !== id) continue;
      peer.socket.close();
      expect(frame, String(frame.reason)).toMatchObject({ ok: true });
      return frame;
    }
  };
  /** A chat as it is once its last run is over. */
  const ended = (taskId: string, runs = 1) =>
    soon(async () => {
      const snapshot = await engine.snapshot(taskId);
      expect(snapshot.turns).toHaveLength(runs);
      expect(snapshot.turns.at(-1)?.status).toMatch(/finished|failed|stopped/);
      return { ...snapshot, taskId };
    });
  return {
    remote,
    service,
    turns,
    linkId,
    get engine() {
      return engine;
    },
    account,
    file,
    command,
    hold: () => chmodSync(file, 0o000),
    release: () => chmodSync(file, 0o600),
    /** What the person gave the bot, as their app shows it. */
    given: () => ({
      grants: (engine.shell().connections as { grants: unknown[] }[])[0]!.grants,
      links: engine.links()?.links.map(({ id }) => id),
    }),
    ended,
    async run(...steps: ScriptStep[]) {
      turns.push([...steps, say("Done.")]);
      const { made } = await command("task.create", { botId: "maple", text: "Go" });
      return ended((made as string[])[0]!);
    },
    /** A run left as its session opens, before it is given anything. The next engine goes on with it. */
    async leftOpening(...steps: ScriptStep[]) {
      stuck = true;
      const before = engine.opened.length;
      const { made } = await command("task.create", { botId: "maple", text: "Go" });
      await soon(() => expect(engine.opened.length).toBe(before + 1));
      turns.push([...steps, say("Done.")]);
      const taskId = (made as string[])[0]!;
      return { taskId, turnId: (await engine.snapshot(taskId)).turns[0]!.id };
    },
    async restart() {
      await engine.close();
      stuck = false;
      engine = await chatEngine(service, { ...options, home: engine.home, clock: engine.clock });
    },
  };
}

const kept = (linkId: string) => ({
  grants: [{ botId: "maple", capability: "calendar-read", mode: "allow" }],
  links: [linkId],
});
type Ended = Awaited<ReturnType<Awaited<ReturnType<typeof setup>>["ended"]>>;
const WITHOUT =
  "Clawtrate couldn't open Maple's settings file. This run went without its connected accounts. They come back once the file can be opened.";
const NOT_ANSWERED =
  "Clawtrate couldn't open Maple's settings file, so it didn't answer this. Close any program using the file, then send it again.";
/** The lines of Clawtrate's own in a chat. */
const lines = ({ messages }: Ended) =>
  messages.filter(({ role }) => role === "system").map(({ text }) => text);
/** The words of a run that ended. */
const failure = ({ turns }: Ended) => turns.at(-1)!.failureMessage;

/** A step that ends when the test says so. */
function gate() {
  let open = (): void => {};
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open: () => open(), then: (steps: ScriptStep[]) => opened.then(() => steps) };
}

it("#8612: a run that can't open bot.json keeps the bot's accounts and links", async () => {
  const f = await setup();
  expect(f.given()).toEqual(kept(f.linkId));
  f.hold();
  const held = await f.run(calendar);
  // The run went on without them, and its chat says so, in words any app shows.
  expect(held.turns[0]!.status).toBe("finished");
  expect(lines(held)).toEqual([WITHOUT]);
  expect(held.messages.find(({ role }) => role === "system")!.line).toBeNull();
  expect(f.remote.fake.api).toHaveLength(0);
  expect(f.given()).toEqual(kept(f.linkId));
  f.release();
  const after = await f.run(calendar);
  expect(f.given()).toEqual(kept(f.linkId));
  expect(f.remote.fake.api).toHaveLength(1);
  expect(lines(after)).toEqual([]);
});

it("#8612: a start of the engine that can't open bot.json keeps the bot's accounts and links", async () => {
  const f = await setup();
  f.hold();
  await f.restart();
  expect(lines(await f.run(calendar))).toEqual([WITHOUT]);
  expect(f.remote.fake.api).toHaveLength(0);
  // Closed the next time too, and open at the one after that.
  await f.restart();
  f.release();
  await f.restart();
  await f.run(calendar);
  expect(f.given()).toEqual(kept(f.linkId));
  expect(f.remote.fake.api).toHaveLength(1);
});

it("#8612: a chat is told once while bot.json stays closed, and again the next time", async () => {
  const f = await setup();
  f.hold();
  const { taskId } = await f.run();
  await f.command("message.send", { taskId, text: "Again" });
  expect(lines(await f.ended(taskId, 2))).toEqual([WITHOUT]);
  expect(lines(await f.run())).toEqual([WITHOUT]);
  f.release();
  await f.run();
  f.hold();
  await f.command("message.send", { taskId, text: "Once more" });
  expect(lines(await f.ended(taskId, 3))).toEqual([WITHOUT, WITHOUT]);
});

it("#8612: a run that can't look at the bot's folder at all says so, and never that the bot is gone", async () => {
  const f = await setup();
  const bots = join(f.engine.home, "bots");
  onTestFinished(() => chmodSync(bots, 0o700));
  chmodSync(bots, 0);
  const held = await f.run(calendar);
  chmodSync(bots, 0o700);
  expect(failure(held)).toBe(NOT_ANSWERED);
  expect(f.given()).toEqual(kept(f.linkId));
  f.turns.splice(0);
  expect((await f.run(calendar)).turns[0]!.status).toBe("finished");
  expect(f.remote.fake.api).toHaveLength(1);
});

it("#8612: a bot that was given no account says nothing of one", async () => {
  const f = await setup();
  await f.command("grant.set", {
    connectionId: f.account,
    botId: "maple",
    capability: "calendar-read",
    mode: "off",
    reviewed: f.engine.shell().sequence,
  });
  f.hold();
  const held = await f.run();
  expect(held.turns[0]!.status).toBe("finished");
  expect(lines(held)).toEqual([]);
});

it("#8612: a run without accounts stays without when another run can open bot.json again", async () => {
  const f = await setup();
  const first = gate();
  f.hold();
  f.turns.push(first.then([calendar, say("Done.")]));
  const { made } = await f.command("task.create", { botId: "maple", text: "Go" });
  const taskId = (made as string[])[0]!;
  await soon(async () =>
    expect(lines((await f.engine.snapshot(taskId)) as Ended)).toEqual([WITHOUT]),
  );
  f.release();
  await f.run(calendar);
  expect(f.remote.fake.api).toHaveLength(1);
  first.open();
  await f.ended(taskId);
  expect(f.remote.fake.api).toHaveLength(1);
});

it("#8612: a run without accounts stays without when a restart goes on with it and can open bot.json", async () => {
  const f = await setup();
  f.hold();
  const { taskId, turnId } = await f.leftOpening(calendar);
  expect(lines((await f.engine.snapshot(taskId)) as Ended)).toEqual([WITHOUT]);
  f.release();
  await f.restart();
  // The same run, which now read what it could.
  expect((await f.ended(taskId)).turns).toMatchObject([{ id: turnId, status: "finished" }]);
  expect([f.engine.opened.length, f.turns.length]).toEqual([1, 0]);
  expect(f.remote.fake.api).toHaveLength(0);
  await f.run(calendar);
  expect(f.remote.fake.api).toHaveLength(1);
});

it("#8612: a run a restart goes on with while bot.json can't be opened gets no account later either", async () => {
  const f = await setup();
  const { taskId } = await f.leftOpening();
  const first = gate();
  f.turns.splice(0, 1, first.then([calendar, say("Done.")]));
  f.hold();
  await f.restart();
  await soon(async () => {
    expect(f.turns).toHaveLength(0);
    expect(lines((await f.engine.snapshot(taskId)) as Ended)).toEqual([WITHOUT]);
  });
  f.release();
  await f.run(calendar);
  first.open();
  await f.ended(taskId);
  expect(f.remote.fake.api).toHaveLength(1);
});

it("#8612: a run that began before gets no account while another run can't open bot.json", async () => {
  const f = await setup();
  const first = gate();
  f.turns.push(first.then([calendar, say("Done.")]));
  const { made } = await f.command("task.create", { botId: "maple", text: "Go" });
  const taskId = (made as string[])[0]!;
  await soon(() => expect(f.turns).toHaveLength(0));
  f.hold();
  await f.run();
  first.open();
  await f.ended(taskId);
  expect(f.remote.fake.api).toHaveLength(0);
  expect(f.given()).toEqual(kept(f.linkId));
});

it("#8612: a routine runs without accounts while bot.json can't be opened, and with them after", async () => {
  const f = await setup();
  const made = await f.command("checkin.create", {
    botId: "maple",
    name: "Morning",
    text: "Look at the day",
    schedule: { kind: "every", ms: 86_400_000, anchor: 0 },
  });
  const checkInId = (made.made as string[])[0]!;
  const run = async (nth: number) => {
    f.turns.push([calendar, say("Done.")]);
    await f.command("checkin.run", { checkInId });
    await soon(() => expect(f.engine.tasks()).toHaveLength(nth));
    const ran = await Promise.all(f.engine.tasks().map(({ id }) => f.ended(id)));
    return ran.toSorted((a, b) => a.turns[0]!.startedAt! - b.turns[0]!.startedAt!).at(-1)!;
  };
  f.hold();
  expect(lines(await run(1))).toContain(WITHOUT);
  expect(f.remote.fake.api).toHaveLength(0);
  f.release();
  await run(2);
  expect(f.remote.fake.api).toHaveLength(1);
});

for (const work of [false, true])
  it(`#8612: a message from Slack${work ? " that may do real work" : ""} isn't answered while bot.json can't be opened, and is after`, async () => {
    const f = await setup();
    if (work) await f.engine.call("use", { linkId: f.linkId, on: true });
    f.hold();
    const send = async (runs: number) => {
      f.service.deliver(f.linkId, { threadId: "100.1" });
      const { id } = await soon(() => {
        expect(f.engine.tasks()).toHaveLength(1);
        return f.engine.tasks()[0]!;
      });
      return f.ended(id, runs);
    };
    for (const runs of [1, 2]) {
      expect(failure(await send(runs))).toBe(NOT_ANSWERED);
      await soon(() =>
        expect(f.service.posted.at(-1)?.what).toEqual({
          as: "status",
          status: "failed",
          why: "again",
        }),
      );
    }
    expect(f.service.texts()).toEqual([]);
    expect(f.given()).toEqual(kept(f.linkId));
    f.release();
    await send(3);
    await soon(() => expect(f.service.texts()).toEqual(["Done."]));
    expect(f.engine.links()!.links[0]!.use).toBe(work ? "on" : "off");
  });

for (const work of [false, true])
  it(`#8612: a run from Slack${work ? " that does real work" : ""} ends when another run can't open bot.json, and its chat and Slack say why`, async () => {
    const f = await setup();
    if (work) await f.engine.call("use", { linkId: f.linkId, on: true });
    const first = gate();
    f.turns.push(first.then([say("The light is on.")]));
    f.service.deliver(f.linkId, { threadId: "100.1" });
    await soon(() => expect([f.turns.length, f.engine.tasks().length]).toEqual([0, 1]));
    const { id } = f.engine.tasks()[0]!;
    f.hold();
    await f.run();
    first.open();
    const ended = await f.ended(id);
    expect(ended.turns[0]!.status).toBe("stopped");
    await soon(() =>
      expect(f.service.posted.at(-1)?.what).toEqual({
        as: "status",
        status: "failed",
        why: "again",
      }),
    );
    expect(f.service.texts()).toEqual([]);
    expect(f.given()).toEqual(kept(f.linkId));
    // Once, whatever other runs find after it.
    await f.run();
    expect(lines(await f.ended(id)).filter((line) => line === NOT_ANSWERED)).toHaveLength(1);
    f.release();
    f.service.deliver(f.linkId, { threadId: "100.1" });
    await soon(() => expect(f.service.texts()).toEqual(["Done."]));
  });

it("#8612: real work that ended as bot.json closed is given nothing more of its chat, even if its program goes on", async () => {
  const f = await setup();
  await f.engine.call("use", { linkId: f.linkId, on: true });
  const first = gate();
  f.turns.push(first.then([say("The light is on.")]));
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await soon(() => expect([f.turns.length, f.engine.tasks().length]).toEqual([0, 1]));
  const { id } = f.engine.tasks()[0]!;
  const { bearerToken, url } = f.engine.opened.at(-1)!.toolServer!;
  const readTask = async () => {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "read_task", arguments: {} },
      }),
    });
    return JSON.stringify(await response.json());
  };
  expect(await readTask()).toContain("Is the light on?");
  f.hold();
  await f.run();
  expect((await f.engine.snapshot(id)).turns[0]).toMatchObject({
    status: "running",
    stopRequested: true,
  });
  expect(await readTask()).not.toContain("Is the light on?");
  first.open();
  expect((await f.ended(id)).turns[0]!.status).toBe("stopped");
});

it("#8612: the files of a Slack message aren't fetched while bot.json can't be opened", async () => {
  const f = await setup();
  f.service.files.set("F1", "Nine boats.");
  const fetched: string[] = [];
  f.service.filing = (method) => void fetched.push(method);
  const send = () =>
    f.service.deliver(f.linkId, {
      threadId: "100.1",
      files: [{ id: "F1", name: "plan.txt", type: "text/plain", size: 11 }],
    });
  // Nothing found the file closed before this message.
  f.hold();
  send();
  await soon(() =>
    expect(f.service.posted.at(-1)?.what).toEqual({ as: "status", status: "failed", why: "again" }),
  );
  expect(fetched).toEqual([]);
  // The next one looks again by itself.
  f.release();
  send();
  await soon(() => expect(f.service.texts()).toEqual(["Done."]));
  expect(fetched).toEqual(["GET"]);
});

it("#8612: once another run can't open bot.json, no other file of a Slack message is fetched", async () => {
  const f = await setup();
  const fetched: string[] = [];
  f.service.filing = async (method) => {
    fetched.push(method);
    f.hold();
    await f.run();
    return undefined;
  };
  const file = { type: "text/plain", size: 11 };
  for (const id of ["F1", "F2"]) f.service.files.set(id, "Nine boats.");
  f.service.deliver(f.linkId, {
    threadId: "100.1",
    files: [
      { id: "F1", name: "plan.txt", ...file },
      { id: "F2", name: "list.txt", ...file },
    ],
  });
  await soon(() =>
    expect(f.service.posted.at(-1)?.what).toEqual({ as: "status", status: "failed", why: "again" }),
  );
  expect(fetched).toEqual(["GET"]);
});

it("#8612: once the link of a Slack message is moved to another bot, no other file of it is fetched", async () => {
  const f = await setup();
  let fetched = 0;
  f.service.filing = async () => {
    fetched++;
    if (fetched === 1)
      await f.engine.call("bot", { linkId: f.linkId, botId: "cedar", was: "maple" });
    return undefined;
  };
  const send = (...ids: string[]) => {
    for (const id of ids) f.service.files.set(id, "Nine boats.");
    const files = ids.map((id) => ({ id, name: `${id}.txt`, type: "text/plain", size: 11 }));
    f.service.deliver(f.linkId, { threadId: "100.1", files });
  };
  send("F1", "F2");
  await soon(() =>
    expect(f.engine.links()?.links).toMatchObject([
      { id: f.linkId, botId: "cedar", trouble: null },
    ]),
  );
  expect(fetched).toBe(1);
  // The files of the next message there come only once those of the first are done with.
  send("F3");
  await soon(() => expect(f.service.texts()).toEqual(["Done."]));
  expect(fetched).toBe(2);
});

it("#8612: a Slack message's files aren't fetched when the look finds another bot's bot.json", async () => {
  const f = await setup();
  f.service.files.set("F1", "Nine boats.");
  const fetched: string[] = [];
  f.service.filing = (method) => void fetched.push(method);
  f.hold();
  await f.run();
  f.release();
  writeFileSync(
    f.file,
    JSON.stringify({ ...JSON.parse(readFileSync(f.file, "utf8")), createdAt: 7 }),
  );
  f.service.deliver(f.linkId, {
    files: [{ id: "F1", name: "plan.txt", type: "text/plain", size: 11 }],
  });
  // The engine lets go of its row once the service has answered.
  await soon(() => expect(f.given()).toEqual({ grants: [], links: [] }));
  expect(f.service.links.has(f.linkId)).toBe(false);
  expect(fetched).toEqual([]);
});

it("#8612: a long answer stopped part way, as bot.json closed, can be sent again, and each part is there once", async () => {
  const f = await setup();
  const channel = await f.engine.link(CHANNEL.placeId);
  const long = ["First part. ".repeat(800).trim(), "Second part. ".repeat(800).trim()].join("\n\n");
  f.turns.push([say(long)]);
  f.service.deliver(channel, { threadId: "100.1" });
  const { seq, taskId } = await soon(() => {
    expect(f.engine.links()!.waiting).toHaveLength(1);
    return f.engine.links()!.waiting![0]!;
  });
  const reply = async () =>
    (await f.engine.call<ServiceWaiting[]>("waiting", { taskId }))[0]!.reply!;
  // Another run finds the file closed while the first part is on its way.
  f.service.calling = async (call) => {
    if (call.kind !== "send" || call.what.as !== "post") return undefined;
    f.service.calling = () => undefined;
    f.hold();
    await f.run();
    return undefined;
  };
  const { digest } = await reply();
  expect(await f.engine.call("post", { seq, digest })).toEqual({ outcome: "failed" });
  expect(f.service.texts()).toHaveLength(1);
  f.release();
  expect(await reply()).toMatchObject({ part: true, again: true });
  expect(await f.engine.call("again", { seq })).toEqual({ outcome: "posted" });
  expect(f.service.texts().join(" ").replace(/\s+/g, " ")).toBe(long.replace(/\s+/g, " "));
});

it("#8612: an answer that waits for Post goes out only once bot.json can be opened", async () => {
  const f = await setup();
  const channel = await f.engine.link(CHANNEL.placeId);
  f.service.deliver(channel, { threadId: "100.1" });
  await soon(() => expect(f.service.cards()).toHaveLength(1));
  const { seq, taskId } = f.engine.links()!.waiting![0]!;
  const [waits] = await f.engine.call<ServiceWaiting[]>("waiting", { taskId });
  const { digest } = waits!.reply!;
  // Nothing found the file closed before this Post.
  f.hold();
  await expect(f.engine.call("post", { seq, digest })).rejects.toThrow(
    "Clawtrate couldn't open this bot's settings file, so nothing was posted. Close any program using it, then try again.",
  );
  f.service.deliver(channel, {
    kind: "press",
    card: digest,
    press: "post",
    threadId: "",
    eventId: "press-1",
  } as never);
  expect(await f.service.got("press-1")).toBe("waiting");
  expect(f.service.texts()).toEqual([]);
  expect(f.engine.links()!.waiting).toMatchObject([{ seq, stands: "post" }]);
  f.release();
  expect(await f.engine.call("post", { seq, digest })).toEqual({ outcome: "posted" });
  expect(f.service.texts()).toEqual(["Done."]);
});

it("#8612: Post pressed in Slack looks at bot.json itself", async () => {
  const f = await setup();
  const channel = await f.engine.link(CHANNEL.placeId);
  f.service.deliver(channel, { threadId: "100.1" });
  const [card] = await soon(() => {
    expect(f.service.cards()).toHaveLength(1);
    return f.service.cards();
  });
  const press = (eventId: string) => {
    const pressed = { kind: "press", card: card!.card, press: "post", threadId: "", eventId };
    f.service.deliver(channel, pressed as never);
    return f.service.got(eventId);
  };
  f.hold();
  expect(await press("press-1")).toBe("waiting");
  expect(f.service.texts()).toEqual([]);
  f.release();
  expect(await press("press-2")).toBe("running");
  await soon(() => expect(f.service.texts()).toEqual(["Done."]));
});

it("#8612: an answer that failed to post isn't sent again until bot.json can be opened", async () => {
  const f = await setup();
  f.service.sending = ({ what }) =>
    what.as === "post" ? { outcome: "failed", why: "slow-down" } : { outcome: "posted" };
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await soon(() =>
    expect(f.service.posted.at(-1)?.what).toEqual({ as: "status", status: "failed", why: "kept" }),
  );
  f.service.sending = () => ({ outcome: "posted" });
  f.hold();
  await expect(f.engine.call("again", { seq: 1 })).rejects.toThrow("so nothing was posted");
  expect(f.service.texts()).toEqual([]);
  f.release();
  expect(await f.engine.call("again", { seq: 1 })).toEqual({ outcome: "posted" });
  expect(f.service.texts()).toEqual(["Done."]);
});

it("#8823: the owner's app is told that a bot's access is paused while bot.json can't be opened, and its grants stay", async () => {
  const f = await setup();
  const paused = () => (f.engine.shell().connections as { heldBots?: string[] }[])[0]!.heldBots;
  expect(paused()).toBeUndefined();
  f.hold();
  await f.run();
  await soon(() => expect(paused()).toEqual(["maple"]));
  expect(f.given()).toEqual(kept(f.linkId));
  f.release();
  await f.run();
  await soon(() => expect(paused()).toBeUndefined());
  expect(f.given()).toEqual(kept(f.linkId));
});
