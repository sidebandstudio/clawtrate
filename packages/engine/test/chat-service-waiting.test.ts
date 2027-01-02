// What waits for a person from Slack and Discord, as their apps hear of it (#4187): the shell says
// that something waits, and in which chat, with no word of it. The words are asked for. Stand-ins
// only, on loopback.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ScriptStep } from "@clawtrate/agents";
import { expect, it } from "vitest";
import { openRecord } from "../src/index.ts";
import {
  ENGINE_PROTOCOL,
  type Scope,
  type ServiceWaiting,
  type ShellServiceLinks,
  type ShellTask,
} from "../src/wire/frames.ts";
import { CALL_SCOPES, READ_SCOPES } from "../src/wire/scopes.ts";
import {
  CHANNEL,
  chatEngine,
  chatService,
  DIRECT,
  discord,
  DISCORD_CHANNEL,
  soon,
} from "./chat-service-stand-in.ts";
import { addDevice, addPerson } from "./helpers.ts";
import { connect, owner, SECRET } from "./socket.ts";

type Engine = Awaited<ReturnType<typeof chatEngine>>;

const waits = (engine: Engine) => engine.links()?.waiting;
const inTask = (engine: Engine, taskId: string) =>
  engine.call<ServiceWaiting[]>("waiting", { taskId });

/** An answer that takes more than one post in either service. */
const LONG = Array.from({ length: 80 }, (_, i) =>
  `${i}. ${"The light is on. ".repeat(5)}`.trim(),
).join("\n\n");

/** An answer for #rota that waits for its person's yes. */
async function asked({
  workspace,
  place = "#rota",
  ...over
}: Parameters<typeof chatEngine>[1] & { workspace?: string; place?: string } = {}) {
  const service = await chatService();
  service.placeName = place;
  if (workspace !== undefined) service.slack.workspace = workspace;
  const engine = await chatEngine(service, over);
  const linkId = await engine.link(CHANNEL.placeId);
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() => expect(waits(engine)).toMatchObject([{ stands: "post" }]));
  await soon(() => expect(service.cards()).toHaveLength(1));
  const { seq, taskId } = waits(engine)![0]!;
  const [reply] = await inTask(engine, taskId);
  return { service, engine, linkId, seq, taskId, digest: reply!.reply!.digest };
}

/** The record of a closed engine, changed by hand. */
function changed(home: string, change: (db: DatabaseSync) => void) {
  const db = new DatabaseSync(join(home, "record.sqlite"));
  change(db);
  db.close();
}

it("#4187: a reply that waits is told with its chat and none of its words, which are given when asked for", async () => {
  const { engine, linkId, seq, taskId } = await asked();
  expect(waits(engine)).toEqual([
    { seq, linkId, botId: "maple", taskId, stands: "post", at: expect.any(Number) },
  ]);
  const { turns } = await engine.snapshot(taskId);
  expect(await inTask(engine, taskId)).toEqual([
    {
      seq,
      linkId,
      service: "slack",
      place: "#rota",
      botId: "maple",
      taskId,
      messageId: expect.any(String),
      turnId: turns[0]!.id,
      stands: "post",
      sentAt: expect.any(Number),
      cameAt: expect.any(Number),
      reply: { text: "The light is on.", files: [], stay: [], digest: expect.any(String) },
    },
  ]);
  // Another chat has nothing of it.
  expect(await inTask(engine, "another")).toEqual([]);
});

it("#8767: an app that takes its list in parts has the chat a reply waits in at once, however old", async () => {
  const { engine, taskId } = await asked();
  for (let n = 0; n < 300; n += 1)
    await engine.ask("command", "task.create", { botId: "maple", title: `Chat ${n}` });
  const app = await owner(engine.engine.port);
  app.send({ t: "follow", stream: "shell", changes: true, holds: "", pages: [] });
  let shell = await app.next();
  while (shell.t !== "shell") shell = await app.next();
  expect(shell.more).toBe(true);
  const waiting = (shell.tasks as ShellTask[]).find(({ id }) => id === taskId);
  expect(waiting).toMatchObject({ isMain: false, status: expect.not.stringMatching("waiting") });
});

it("#4187: the words given are the ones that are posted, a table as the lines it goes in", async () => {
  const answer = () => "| Lamp | On |\n|---|---|\n| Hall | yes |";
  const { digest, engine, seq, service, taskId } = await asked({ answer });
  const [card] = await inTask(engine, taskId);
  expect(card!.reply!.text).toBe("- Lamp: Hall · On: yes");
  await engine.call("post", { seq, digest });
  expect(service.texts()).toEqual([card!.reply!.text]);
});

it("#4187: each step of a reply is told, and once posted its chat still says so", async () => {
  const { digest, engine, seq, service, taskId } = await asked();
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  service.sending = ({ what }) =>
    what.as === "post" ? held.then(() => ({ outcome: "posted" })) : { outcome: "posted" };
  const posting = engine.call("post", { seq, digest });
  await soon(() => expect(waits(engine)).toMatchObject([{ seq, stands: "posting" }]));
  expect(await inTask(engine, taskId)).toMatchObject([{ seq, stands: "posting" }]);
  release();
  expect(await posting).toEqual({ outcome: "posted" });
  await soon(() => expect(waits(engine)).toEqual([]));
  expect(await inTask(engine, taskId)).toMatchObject([{ seq, stands: "posted", place: "#rota" }]);
  // What is settled isn't among what waits.
  expect(await engine.waiting()).toEqual([]);
});

it("#4187: a reply posted from its card in Slack no longer waits in Clawtrate, which says it was posted", async () => {
  const { digest, engine, linkId, seq, service, taskId } = await asked();
  service.deliver(linkId, { kind: "press", card: digest, press: "post", threadId: "" } as never);
  await soon(() => expect(service.texts()).toHaveLength(1));
  await soon(() => expect(waits(engine)).toEqual([]));
  expect(await inTask(engine, taskId)).toMatchObject([{ seq, stands: "posted" }]);
  await expect(engine.call("post", { seq, digest })).rejects.toThrow("already settled");
  expect(service.texts()).toHaveLength(1);
});

it("#4187: a reply not posted is told as that, and stays unposted", async () => {
  const { digest, engine, seq, service, taskId } = await asked();
  await engine.call("dismiss", { seq });
  await soon(() => expect(waits(engine)).toEqual([]));
  expect(await inTask(engine, taskId)).toMatchObject([{ seq, stands: "ended" }]);
  await expect(engine.call("post", { seq, digest })).rejects.toThrow("already settled");
  expect(service.texts()).toEqual([]);
});

it("#4187: why a reply isn't there is told, and it can go again while the engine would take it", async () => {
  const { digest, engine, seq, service, taskId } = await asked();
  service.sending = ({ what }) =>
    what.as === "post" ? { outcome: "failed", why: "slow-down" } : { outcome: "posted" };
  expect(await engine.call("post", { seq, digest })).toEqual({ outcome: "failed" });
  const [failed] = await inTask(engine, taskId);
  expect(failed).toMatchObject({ stands: "failed", reply: { why: "slow-down", again: true } });
  expect(failed!.reply).not.toHaveProperty("part");
  service.sending = () => ({ outcome: "posted" });
  expect(await engine.call("again", { seq })).toEqual({ outcome: "posted" });
  const [posted] = await inTask(engine, taskId);
  expect(posted).toMatchObject({ stands: "posted" });
  expect(posted!.reply).not.toHaveProperty("again");
  expect(service.texts()).toEqual(["The light is on."]);
});

it("#4187: of a long reply that went in part, that is told, and only the rest goes again", async () => {
  const { digest, engine, seq, service, taskId } = await asked({ answer: () => LONG });
  let went = 0;
  service.sending = ({ what }) =>
    what.as === "post" && ++went > 1
      ? { outcome: "failed", why: "slow-down" }
      : { outcome: "posted" };
  expect(await engine.call("post", { seq, digest })).toEqual({ outcome: "failed" });
  expect(await inTask(engine, taskId)).toMatchObject([
    { stands: "failed", reply: { part: true, again: true } },
  ]);
  service.sending = () => ({ outcome: "posted" });
  expect(await engine.call("again", { seq })).toEqual({ outcome: "posted" });
  expect(service.texts().join("\n\n")).toBe(LONG);
});

it.each([
  ["first", 1],
  ["second", 2],
] as const)(
  "#4187: a long reply whose %s post nobody confirmed is told as that, and nothing of it goes again",
  async (_which, lost) => {
    const { digest, engine, seq, service, taskId } = await asked({ answer: () => LONG });
    let went = 0;
    service.sending = ({ what }) =>
      what.as === "post" && ++went === lost ? "unknown" : { outcome: "posted" };
    expect(await engine.call("post", { seq, digest })).toEqual({ outcome: "uncertain" });
    const [card] = await inTask(engine, taskId);
    expect(card).toMatchObject({ seq, stands: "uncertain" });
    expect(card!.reply).not.toHaveProperty("again");
    expect(card!.reply).not.toHaveProperty("why");
    // What is surely there is said, and that alone.
    expect(card!.reply!.part).toBe(lost === 2 ? true : undefined);
    await expect(engine.call("again", { seq })).rejects.toThrow("already settled");
    expect(service.texts()).toHaveLength(lost);
  },
);

it("#4187: an engine that stops in the first post of a long reply doesn't call it not posted, and refuses to post the rest", async () => {
  const { digest, engine, seq, service, taskId } = await asked({ answer: () => LONG });
  service.sending = ({ what }) => (what.as === "post" ? "silent" : { outcome: "posted" });
  void engine.call("post", { seq, digest }).catch(() => {});
  await soon(() => expect(service.texts()).toHaveLength(1));
  await engine.close();
  service.sending = () => ({ outcome: "posted" });
  const again = await chatEngine(service, { home: engine.home, clock: engine.clock });
  await soon(() => expect(again.links()?.reachable).toBe(true));
  const [card] = await inTask(again, taskId);
  expect(card).toMatchObject({ seq, stands: "uncertain" });
  expect(card!.reply).not.toHaveProperty("again");
  expect(card!.reply).not.toHaveProperty("why");
  await expect(again.call("again", { seq })).rejects.toThrow("already settled");
  expect(service.texts()).toHaveLength(1);
});

it("#4187: a reply on its way can't be kept back any more, and Don't post says it was settled", async () => {
  const { digest, engine, seq, service, taskId } = await asked();
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  service.sending = ({ what }) =>
    what.as === "post" ? held.then(() => ({ outcome: "posted" })) : { outcome: "posted" };
  const posting = engine.call("post", { seq, digest });
  await soon(() => expect(waits(engine)).toMatchObject([{ seq, stands: "posting" }]));
  await expect(engine.call("dismiss", { seq })).rejects.toThrow("already settled");
  expect(await inTask(engine, taskId)).toMatchObject([{ seq, stands: "posting" }]);
  release();
  expect(await posting).toEqual({ outcome: "posted" });
  await expect(engine.call("dismiss", { seq })).rejects.toThrow("already settled");
  expect(await inTask(engine, taskId)).toMatchObject([{ seq, stands: "posted" }]);
});

it("#4187: an engine that stops in the middle of Post doesn't know if it went, says so, and never posts it again", async () => {
  const { digest, engine, seq, service, taskId } = await asked();
  service.sending = ({ what }) => (what.as === "post" ? "silent" : { outcome: "posted" });
  void engine.call("post", { seq, digest }).catch(() => {});
  await soon(() => expect(service.texts()).toHaveLength(1));
  await engine.close();
  service.sending = () => ({ outcome: "posted" });
  const again = await chatEngine(service, { home: engine.home, clock: engine.clock });
  await soon(() => expect(waits(again)).toEqual([]));
  const [card] = await inTask(again, taskId);
  expect(card).toMatchObject({ seq, stands: "uncertain" });
  expect(card!.reply).not.toHaveProperty("again");
  await expect(again.call("post", { seq, digest })).rejects.toThrow("already settled");
  await expect(again.call("again", { seq })).rejects.toThrow("already settled");
  expect(service.texts()).toHaveLength(1);
});

it("#4187: a reply that got ready while the engine was away stops waiting when its person had pressed Stop in Slack", async () => {
  const service = await chatService();
  service.placeName = "#rota";
  const say: ScriptStep = { type: "say", pieces: ["The light is on."] };
  const engine = await chatEngine(service, { answer: () => [{ type: "pause", ms: 300 }, say] });
  const linkId = await engine.link(CHANNEL.placeId);
  await service.got(service.deliver(linkId, { threadId: "100.1" }));
  service.away = true;
  service.cut();
  await soon(() => expect(waits(engine)).toMatchObject([{ stands: "post" }]));
  const { seq, taskId } = waits(engine)![0]!;
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  service.away = false;
  service.ready = { stopped: [{ linkId, threadId: "100.1" }] };
  engine.clock.advance(60_000);
  await soon(() => expect(waits(engine)).toEqual([]));
  expect(await inTask(engine, taskId)).toMatchObject([{ seq, stands: "ended" }]);
  const digest = (await inTask(engine, taskId))[0]!.reply!.digest;
  await expect(engine.call("post", { seq, digest })).rejects.toThrow("already settled");
  expect(service.texts()).toEqual([]);
});

it("#4187: a reply still waits a day later, after the engine was started again", async () => {
  const { digest, engine, seq, service, taskId } = await asked();
  await engine.close();
  engine.clock.advance(24 * 60 * 60_000);
  const again = await chatEngine(service, { home: engine.home, clock: engine.clock });
  await soon(() => expect(waits(again)).toMatchObject([{ seq, taskId, stands: "post" }]));
  await soon(() => expect(again.links()?.reachable).toBe(true));
  expect(await inTask(again, taskId)).toMatchObject([{ reply: { digest } }]);
});

it("#5898: an unmarked file leaves the bot's words alone and a Post for different words cannot send them", async () => {
  const service = await chatService();
  const first = await chatEngine(service);
  const linkId = await first.link(CHANNEL.placeId);
  const file = {
    id: "F1",
    name: "notes.txt",
    type: "text/plain",
    size: 0,
    unreadable: true as const,
  };
  service.deliver(linkId, { files: [file] });
  await soon(() => expect(service.cards()).toHaveLength(1));
  const { card } = service.cards()[0]!;
  const [waiting] = await first.waiting();
  const { seq, turnId } = waiting!;
  await first.close();
  changed(first.home, (db) => {
    const row = db.prepare("SELECT files FROM chat_files WHERE seq = ?").get(seq)!;
    expect(JSON.parse(String(row.files))).toEqual([{ ...file, missingFor: turnId }]);
    db.prepare("UPDATE chat_files SET files = ? WHERE seq = ?").run(JSON.stringify([file]), seq);
  });
  const again = await chatEngine(service, { home: first.home, clock: first.clock });
  await soon(() => expect(again.links()?.reachable).toBe(true));
  await expect(again.call("post", { seq, digest: card })).rejects.toThrow(
    "The answer has changed.",
  );
  const pressed = service.deliver(linkId, {
    kind: "press",
    card,
    press: "post",
    threadId: "",
  } as never);
  expect(await service.got(pressed)).toBe("waiting");
  await soon(() => expect(again.links()?.waiting).toMatchObject([{ seq, stands: "post" }]));
  const [now] = await again.waiting();
  expect(now!.reply!.text).toBe("The light is on.");
  expect(now!.reply!.digest).not.toBe(card);
  expect(service.texts()).toEqual([]);
});

it("#4187: a reply whose answer changed meanwhile isn't posted until its person has seen the new words", async () => {
  const { digest, engine, seq, service, taskId } = await asked();
  await engine.close();
  changed(engine.home, (db) =>
    db.exec("UPDATE messages SET text = 'The light is off.' WHERE role = 'bot'"),
  );
  const again = await chatEngine(service, { home: engine.home, clock: engine.clock });
  await soon(() => expect(again.links()?.reachable).toBe(true));
  await expect(again.call("post", { seq, digest })).rejects.toThrow("The answer has changed.");
  expect(service.texts()).toEqual([]);
  const [now] = await inTask(again, taskId);
  expect(now).toMatchObject({ stands: "post", reply: { text: "The light is off." } });
  expect(now!.reply!.digest).not.toBe(digest);
  await again.call("post", { seq, digest: now!.reply!.digest });
  expect(service.texts()).toEqual(["The light is off."]);
});

it("#4187: a yes to an answer with other files than its own posts nothing", async () => {
  const { digest, engine, seq, service, taskId } = await asked();
  const seen = [digest];
  let last = engine;
  // The words stay the same: a file more, and then another file of the same name.
  for (const id of ["file-1", "file-2"]) {
    await last.close();
    const file = { id, name: "plan.txt", type: "text/plain", size: 0 };
    changed(engine.home, (db) =>
      db.prepare("UPDATE messages SET file_json = ? WHERE role = 'bot'").run(JSON.stringify(file)),
    );
    last = await chatEngine(service, { home: engine.home, clock: engine.clock });
    await soon(() => expect(last.links()?.reachable).toBe(true));
    for (const old of seen)
      await expect(last.call("post", { seq, digest: old })).rejects.toThrow(
        "The answer has changed.",
      );
    const [now] = await inTask(last, taskId);
    expect(now).toMatchObject({ stands: "post", reply: { files: [{ id }] } });
    seen.push(now!.reply!.digest);
  }
  expect(new Set(seen).size).toBe(3);
  expect(service.texts()).toEqual([]);
});

it("#4187: a reply that wasn't posted doesn't come back when its place goes to another bot and back again", async () => {
  const { digest, engine, linkId, seq, service, taskId } = await asked();
  service.sending = ({ what }) =>
    what.as === "post" ? { outcome: "failed", why: "slow-down" } : { outcome: "posted" };
  await engine.call("post", { seq, digest });
  expect(await inTask(engine, taskId)).toMatchObject([{ stands: "failed" }]);
  service.sending = () => ({ outcome: "posted" });
  engine.clock.advance(1_000);
  await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
  await engine.call("bot", { linkId, botId: "maple", was: "cedar" });
  expect(await inTask(engine, taskId)).toEqual([]);
  await expect(engine.call("again", { seq })).rejects.toThrow("already settled");
  expect(service.texts()).toEqual([]);
});

it("#4187: nothing of a chat waits any more once its link ends or goes to another bot", async () => {
  for (const end of [
    (engine: Engine, linkId: string) => engine.call("unlink", { linkId }),
    (engine: Engine, linkId: string) =>
      engine.call("bot", { linkId, botId: "cedar", was: "maple" }),
  ]) {
    const { digest, engine, linkId, seq, service, taskId } = await asked();
    await end(engine, linkId);
    await soon(() => expect(waits(engine)).toEqual([]));
    expect(await inTask(engine, taskId)).toEqual([]);
    await expect(engine.call("post", { seq, digest })).rejects.toThrow("already settled");
    expect(service.texts()).toEqual([]);
  }
});

it("#4187: a late message waits for its start, with when it was asked and when it came", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  service.ahead += 20 * 60_000;
  engine.clock.advance(20 * 60_000);
  await soon(() => expect(service.signedIn).toHaveLength(2));
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  const sentAt = engine.clock.now() - 15 * 60_000;
  for (const text of ["Is the light on?", "Is the door shut?"])
    await service.got(service.deliver(linkId, { sentAt, text, threadId: "100.1" }));
  await soon(() => expect(waits(engine)).toMatchObject([{ stands: "start" }, { stands: "start" }]));
  const [first, second] = waits(engine)!;
  const { taskId } = first!;
  const cards = await inTask(engine, taskId);
  expect(cards).toMatchObject([
    { place: null, turnId: null, stands: "start", sentAt },
    { place: null, turnId: null, stands: "start", sentAt },
  ]);
  expect(cards[0]!.cameAt - sentAt).toBeGreaterThanOrEqual(15 * 60_000);
  expect(cards[0]).not.toHaveProperty("reply");

  await engine.call("dismiss", { seq: second!.seq });
  await soon(() => expect(waits(engine)).toMatchObject([{ seq: first!.seq }]));
  await engine.call("run", { seq: first!.seq });
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  await soon(() => expect(waits(engine)).toEqual([]));
  // Its own person alone reads the answer, so nothing was asked of them about it.
  expect(await inTask(engine, taskId)).toEqual([]);
  await expect(engine.call("run", { seq: first!.seq })).rejects.toThrow("already settled");
});

it("#4187: a reply Discord no longer takes stops waiting by itself, and is told as too late", async () => {
  const service = await chatService();
  service.placeName = "#rota";
  const at = discord();
  const config = { origin: service.origin, discordKey: at.key };
  const engine = await chatEngine(service, { config });
  const linkId = await engine.link(DISCORD_CHANNEL.placeId);
  service.deliver(linkId, at.interaction());
  await soon(() => expect(waits(engine)).toMatchObject([{ stands: "post" }]));
  const { seq, taskId } = waits(engine)![0]!;
  engine.clock.advance(16 * 60_000);
  await soon(() => expect(waits(engine)).toEqual([]));
  expect(await inTask(engine, taskId)).toMatchObject([{ seq, stands: "expired" }]);
});

it("#4187: a reply whose time in Discord ends between two posts is told as there in part, and never goes on", async () => {
  const service = await chatService();
  service.placeName = "#rota";
  const at = discord();
  const config = { origin: service.origin, discordKey: at.key };
  const engine = await chatEngine(service, { config, answer: () => LONG });
  const linkId = await engine.link(DISCORD_CHANNEL.placeId);
  service.deliver(linkId, at.interaction());
  await soon(() => expect(waits(engine)).toMatchObject([{ stands: "post" }]));
  const { seq, taskId } = waits(engine)![0]!;
  const [asks] = await inTask(engine, taskId);
  // To the engine that was a sleep, so it signs in again.
  engine.clock.advance(14 * 60_000 + 40_000);
  await soon(() => expect(service.signedIn).toHaveLength(2));
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  service.sending = ({ what }) => {
    if (what.as === "post") engine.clock.advance(30_000);
    return { outcome: "posted" };
  };
  await engine.call("post", { seq, digest: asks!.reply!.digest });
  expect(await inTask(engine, taskId)).toMatchObject([
    { seq, stands: "ended", reply: { part: true } },
  ]);
  await expect(engine.call("again", { seq })).rejects.toThrow("already settled");
  expect(service.texts()).toHaveLength(1);
});

it("#4187: nobody but the person who linked it hears that something waits", async () => {
  const { digest, engine, seq, service, taskId } = await asked();
  // A phone nobody said is theirs.
  const stranger = await engine.device();
  await soon(() => expect(stranger.shell().t).toBe("shell"));
  const said = stranger.shell().serviceLinks as ShellServiceLinks | undefined;
  expect(said?.waiting ?? []).toEqual([]);
  const read = await stranger.ask("call", "serviceLinks.waiting", { taskId });
  expect(read.ok === true ? read.value : []).toEqual([]);
  expect((await stranger.ask("call", "serviceLinks.post", { seq, digest })).ok).toBe(false);
  await stranger.ask("call", "serviceLinks.dismiss", { seq });
  await engine.close();

  // The link is another Owner's: this one is told nothing, though they own the machine.
  changed(engine.home, (db) => {
    addPerson(db, "sam", "owner");
    db.exec("UPDATE chat_links SET person_id = 'sam'");
    db.exec("UPDATE chat_service_links SET person_id = 'sam'");
  });
  const again = await chatEngine(service, { home: engine.home, clock: engine.clock });
  await soon(() => expect(again.links()?.links).toMatchObject([{ by: "sam" }]));
  expect(waits(again)).toEqual([]);
  expect(await inTask(again, taskId)).toEqual([]);
  await expect(again.call("post", { seq, digest })).rejects.toThrow("already settled");
  await expect(again.call("dismiss", { seq })).rejects.toThrow("already settled");
  expect(service.texts()).toEqual([]);
  await again.close();
  changed(again.home, (db) =>
    expect(db.prepare("SELECT state FROM chat_events WHERE seq = ?").get(seq)).toEqual({
      state: "asking",
    }),
  );
});

it("#9534: no answer names a link, a workspace, a place or a person there to a device that isn't marked, or to a Manager's or a Member's", async () => {
  const over = { workspace: "Harbour Press", place: "#harbour-rota" };
  const { digest, engine: first, linkId, seq, service, taskId } = await asked(over);
  const named = [...Object.values(over), linkId, "slack:W1", '"W1"', '"C1"', '"U1"'];
  const ids = { botId: "maple", taskId, linkId, seq, digest, id: taskId, query: "light" };
  const payload = { ...ids, service: "slack", placeId: "C1", was: "maple", request: "r", on: true };
  /** All that a connection is sent: its shell, the chat, and what every read and link call says. */
  const heard = async (engine: Engine, credential: string) => {
    const peer = await connect(engine.engine.port);
    peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
    peer.send({ t: "follow", stream: "shell" });
    peer.send({ t: "follow", stream: "task", taskId });
    const kinds = [
      ...Object.keys(READ_SCOPES).map((kind) => ["read", kind]),
      ...Object.keys(CALL_SCOPES)
        .filter((kind) => kind.startsWith("serviceLinks."))
        // Made by the owner, these would change what the others are asked about.
        .filter((kind) => credential !== SECRET || kind === "serviceLinks.waiting")
        .map((kind) => ["call", kind]),
    ];
    for (const [t, kind] of kinds) peer.send({ t, id: kind, kind, payload });
    const frames: Record<string, unknown>[] = [];
    const left = new Set<unknown>(kinds.map(([, kind]) => kind));
    while (left.size > 0) {
      const frame = await peer.next();
      frames.push(frame);
      left.delete(frame.id);
    }
    peer.socket.close();
    const shell = frames.find(({ t }) => t === "shell");
    expect(frames.some(({ t }) => t === "task.snapshot")).toBe(true);
    const all = JSON.stringify(frames);
    return { shell, names: named.filter((each) => all.includes(each)) };
  };
  const again = async () => {
    const engine = await chatEngine(service, { home: first.home, clock: first.clock });
    await soon(() => expect(waits(engine)).toMatchObject([{ seq, stands: "post" }]));
    return engine;
  };
  const scopes: Scope[] = ["read", "operate", "manage"];
  const joins = (...people: (string | null)[]) => {
    const record = openRecord(join(first.home, "record.sqlite"));
    const tokens: string[] = [];
    changed(first.home, (db) => {
      for (const person of people) {
        if (person !== null) addPerson(db, person, person);
        tokens.push(addDevice(record, db, person, scopes));
      }
    });
    record.close();
    return tokens;
  };

  await first.close();
  const [unmarked] = joins(null);
  const alone = await again();
  // The owner's own app is told of them, so each of these would be found.
  expect((await heard(alone, SECRET)).names).toEqual(
    expect.arrayContaining([...Object.values(over), linkId, '"W1"', '"C1"']),
  );
  const told = await heard(alone, unmarked!);
  expect(told.names).toEqual([]);
  expect(told.shell).toMatchObject({ servicesOnceMarked: ["slack"] });
  await alone.close();

  const [manager, member] = joins("manager", "member");
  const team = await again();
  for (const token of [manager!, member!, unmarked!]) {
    const { names, shell } = await heard(team, token);
    expect(names).toEqual([]);
    expect(shell).not.toHaveProperty("serviceLinks");
    expect(shell).not.toHaveProperty("servicesOnceMarked");
  }
  // Nothing they sent changed the link or what waits.
  expect(team.links()?.links).toMatchObject([{ id: linkId, botId: "maple", trouble: null }]);
  expect(waits(team)).toMatchObject([{ seq, stands: "post" }]);
});

it("#4187: an answer that goes to its person alone never waits", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link(DIRECT.placeId);
  service.deliver(linkId);
  await soon(() => expect(service.texts()).toHaveLength(1));
  expect(waits(engine)).toEqual([]);
});
