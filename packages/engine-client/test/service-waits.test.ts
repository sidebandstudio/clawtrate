// What waits for the person from Slack and Discord, as an app hears of it and answers it (#4187):
// a whole engine, the stand-in of the channel service, and the app's own client.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MAX_SERVICE_LINKS, type ServiceWaitCard, type ServiceWaitDecision } from "@clawtrate/core";
import { expect, it } from "vitest";
import {
  CHANNEL,
  chatEngine,
  chatService,
  DIRECT,
  discord,
  DISCORD_CHANNEL,
  OTHER_CHANNEL,
  OTHER_DIRECT,
  soon,
} from "../../engine/test/chat-service-stand-in.ts";
import { SECRET } from "../../engine/test/socket.ts";
import { serviceWaitCardOf } from "../src/fold/service-links.ts";
import { peer, until, type Peer } from "./engine.ts";

const stampOf = ({ client }: Peer) => {
  const { gatewayId, hello, target } = client.state.connection;
  return { gatewayId, hello, target };
};
const tasksOf = ({ client }: Peer) => Object.values(client.state.tasksByBot).flat();
/** The one chat something waits in, or undefined. */
const waiting = (each: Peer) => tasksOf(each).find(({ serviceWaits }) => serviceWaits);
const read = (each: Peer, key: string): Promise<ServiceWaitCard[]> =>
  each.apply({ type: "readServiceWaits", key, stamp: stampOf(each) });
const decide = (
  each: Peer,
  seq: number,
  decision: ServiceWaitDecision,
  digest: string | null = null,
) => each.apply({ type: "decideServiceWait", seq, decision, digest, stamp: stampOf(each) });

type Options = NonNullable<Parameters<typeof peer>[1]>;

/** An engine whose bot answered in #rota, and a window of its person's. */
async function asked(options: Options = {}, over: Parameters<typeof chatEngine>[1] = {}) {
  const service = await chatService();
  service.placeName = "#rota";
  const engine = await chatEngine(service, over);
  const address = `ws://127.0.0.1:${engine.engine.port}/ws`;
  const window = (more: Options = {}) =>
    peer(address, { credential: SECRET, showsServiceWaits: true, ...options, ...more });
  const linkId = await engine.link(CHANNEL.placeId);
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() => expect(engine.links()?.waiting).toMatchObject([{ stands: "post" }]));
  return { service, engine, linkId, window };
}

/** What the window shows of the one reply that waits. */
async function shown(each: Peer) {
  const { key, serviceWaits } = await until(each.client, () => waiting(each));
  const [card] = await read(each, key);
  return { key, seq: serviceWaits![0]!.seq, card: card!, digest: card!.reply!.digest };
}

it("#4187: a reply that waits is on its chat, with its place and no word of it, and is read for that chat", async () => {
  const { window } = await asked();
  const me = await window();
  const { card, key, seq } = await shown(me);
  const task = waiting(me)!;
  expect(task.serviceWaits).toEqual([
    {
      seq,
      stands: "post",
      service: "slack",
      place: "#rota",
      channel: { linkedAt: expect.any(Number) },
      at: expect.any(Number),
    },
  ]);
  // Its own run is over: only the reply waits.
  expect(task.status).toBe("done");
  expect(JSON.stringify(task.serviceWaits)).not.toContain("light");
  expect(card).toEqual({
    seq,
    stands: "post",
    service: "slack",
    place: "#rota",
    workspace: "Harbour",
    channel: task.serviceWaits![0]!.channel,
    link: me.client.state.serviceLinks!.links[0],
    at: task.serviceWaits![0]!.at,
    messageId: expect.any(String),
    turnId: expect.any(String),
    sentAt: expect.any(Number),
    reply: {
      text: "The light is on.",
      files: [],
      digest: expect.any(String),
      part: false,
      why: null,
      again: false,
    },
  });
  expect(await read(me, tasksOf(me).find((each) => each.key !== key)!.key)).toEqual([]);
});

it.each(["slack", "discord"] as const)(
  "#5898: two %s channels keep their own descriptions and Post goes to each original thread once",
  async (name) => {
    const service = await chatService();
    const signed = discord();
    const engine = await chatEngine(service, {
      config: { origin: service.origin, discordKey: signed.key },
    });
    const places =
      name === "slack"
        ? [CHANNEL, { ...CHANNEL, placeId: "C2" }]
        : [
            DISCORD_CHANNEL,
            {
              ...DISCORD_CHANNEL,
              workspaceId: "200000000000000005",
              placeId: "300000000000000006",
            },
          ];
    const destinations = [];
    for (const [index, place] of places.entries()) {
      const server = index === 0 ? "Garden" : "Harbour";
      if (name === "discord") {
        service.placeName = "#general";
        service.linkedAs = { server };
      }
      const { request } = await engine.call<{ request: string }>("start", { service: name });
      await engine.call("finish", { request, code: "good" });
      service.mention(request, place);
      const { placeId, workspaceId } = place;
      await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm", placeId }));
      const { linkId } = await engine.call<{ linkId: string }>("confirm", {
        request,
        placeId,
        botId: "maple",
        replaces: null,
      });
      const event =
        name === "discord"
          ? signed.interaction({ channel_id: placeId, guild_id: workspaceId })
          : { threadId: `100.${index + 1}` };
      service.deliver(linkId, event);
      await soon(() => expect(engine.links()?.waiting).toHaveLength(index + 1));
      destinations.push({ linkId, threadId: event.threadId, place, server });
    }
    const me = await peer(`ws://127.0.0.1:${engine.engine.port}/ws`, {
      credential: SECRET,
      showsServiceWaits: true,
    });
    await until(me.client, () => tasksOf(me).filter((task) => task.serviceWaits).length === 2);
    const waits = await engine.waiting();
    const cards = [];
    for (const { linkId, place, server } of destinations) {
      const { taskId, seq } = waits.find((wait) => wait.linkId === linkId)!;
      const summary = tasksOf(me).find((task) => task.key === taskId)!.serviceWaits![0]!;
      const [card] = await read(me, taskId);
      const link = me.client.state.serviceLinks!.links.find((each) => each.id === linkId)!;
      expect(link).toMatchObject({ placeId: place.placeId, workspaceId: place.workspaceId });
      expect(summary.channel).toEqual({
        linkedAt: link.linkedAt,
        ...(name === "discord" && { sameName: true, server }),
      });
      expect(card).toMatchObject({ ...summary, link });
      expect(summary).not.toHaveProperty("link");
      cards.push({ seq, digest: card!.reply!.digest });
    }
    for (const [i, card] of cards.entries())
      await expect(decide(me, card.seq, "post", cards[1 - i]!.digest)).rejects.toThrow(
        "has changed",
      );
    expect(service.texts()).toEqual([]);
    for (const { seq, digest } of cards.reverse()) await decide(me, seq, "post", digest);
    expect(
      service.posted
        .filter((each) => each.what.as === "post")
        .map(({ linkId, threadId }) => ({ linkId, threadId })),
    ).toEqual(destinations.reverse().map(({ linkId, threadId }) => ({ linkId, threadId })));
  },
);

it("#5898: what waits in a channel says which one it is after a post there lacked a permission", async () => {
  const { linkId, service, window } = await asked();
  const me = await window();
  const { card, digest, key, seq } = await shown(me);
  service.deliver(linkId, { threadId: "100.2" });
  const other = await until(me.client, () =>
    tasksOf(me).find((task) => task.serviceWaits && task.key !== key),
  );
  service.sending = ({ what }) =>
    what.as === "post" ? { outcome: "failed", why: "permission-missing" } : { outcome: "posted" };
  await decide(me, seq, "post", digest);
  const link = await until(me.client, () =>
    me.client.state.serviceLinks!.links.find(({ trouble }) => trouble === "permission-missing"),
  );
  const { channel } = card;
  expect(channel).toEqual({ linkedAt: link.linkedAt });
  const waits = tasksOf(me).find((task) => task.key === other.key)!.serviceWaits;
  expect(waits).toMatchObject([{ channel }]);
  expect(await read(me, other.key)).toMatchObject([{ channel, link }]);
});

it("#4187: why an answer waits is on its card as the engine said it", async () => {
  const { engine } = await asked();
  const [waits] = await engine.waiting();
  const card = (readFirst?: { accounts: string[]; canAllow?: true }) =>
    serviceWaitCardOf({ ...waits!, ...(readFirst && { readFirst }) }, [], (text) => text);
  expect(card()).not.toHaveProperty("readFirst");
  expect(card()).not.toHaveProperty("read");
  expect(serviceWaitCardOf({ ...waits!, read: "thread" }, [], String)?.read).toBe("thread");
  const accounts = ["desk@example.com"];
  expect(card({ accounts, canAllow: true })?.readFirst).toEqual({ accounts, canAllow: true });
  expect(card({ accounts })?.readFirst).toEqual({ accounts, canAllow: false });
});

it("#4187: Post sends the reply once, and each window of its person says so", async () => {
  const { service, window } = await asked();
  const [me, other] = [await window(), await window()];
  const { digest, key, seq } = await shown(me);
  await shown(other);
  const pressed = await Promise.allSettled([
    decide(me, seq, "post", digest),
    decide(other, seq, "post", digest),
  ]);
  expect(pressed.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(service.texts()).toEqual(["The light is on."]);
  for (const each of [me, other]) {
    await until(each.client, () => waiting(each) === undefined);
    expect(await read(each, key)).toMatchObject([{ seq, stands: "posted" }]);
  }
});

it("#4187: a reply posted from its card in Slack stops waiting in the app that shows it", async () => {
  const { linkId, service, window } = await asked();
  const me = await window();
  const { digest, key, seq } = await shown(me);
  const press = { kind: "press", card: digest, press: "post", threadId: "" } as never;
  service.deliver(linkId, press);
  await until(me.client, () => waiting(me) === undefined);
  expect(await read(me, key)).toMatchObject([{ seq, stands: "posted" }]);
  await expect(decide(me, seq, "post", digest)).rejects.toThrow("already settled");
  expect(service.texts()).toHaveLength(1);
});

it("#4187: Don't post posts nothing, and a reply is posted only under its own words", async () => {
  const { service, window } = await asked();
  const me = await window();
  const { key, seq } = await shown(me);
  await expect(decide(me, seq, "post", "of-other-words")).rejects.toThrow("has changed");
  expect(waiting(me)).toBeDefined();
  await decide(me, seq, "dismiss");
  await until(me.client, () => waiting(me) === undefined);
  expect(await read(me, key)).toMatchObject([{ seq, stands: "ended" }]);
  expect(service.texts()).toEqual([]);
});

it("#4187: a reply with something the app hides is told as that, and is never offered to go again", async () => {
  const { service, window } = await asked({}, { answer: () => `Use ${SECRET} there.` });
  const me = await window();
  const { card, digest, key, seq } = await shown(me);
  expect(card.reply).toMatchObject({ hidden: true });
  expect(card.reply!.text).not.toContain(SECRET);
  service.sending = ({ what }) =>
    what.as === "post" ? { outcome: "failed", why: "slow-down" } : { outcome: "posted" };
  await decide(me, seq, "post", digest);
  await until(me.client, () => waiting(me) === undefined);
  expect(await read(me, key)).toMatchObject([
    { stands: "failed", reply: { hidden: true, again: false } },
  ]);
});

it("#4187: a file that can't go is told to the app as one that stays", async () => {
  const { engine, service } = await asked();
  await engine.close();
  const file = { id: "file-1", name: "plan.txt", type: "text/plain", size: 0 };
  const db = new DatabaseSync(join(engine.home, "record.sqlite"));
  db.prepare("UPDATE messages SET file_json = ? WHERE role = 'bot'").run(JSON.stringify(file));
  db.close();
  const { engine: again } = await chatEngine(service, { home: engine.home, clock: engine.clock });
  const me = await peer(`ws://127.0.0.1:${again.port}/ws`, {
    credential: SECRET,
    showsServiceWaits: true,
  });
  const { card } = await shown(me);
  expect(card.reply!.files).toEqual([{ id: "file-1", name: "plan.txt", stays: true }]);
});

it("#4187: a reply that surely didn't go can go again from the app, and says why it didn't", async () => {
  const { service, window } = await asked();
  const me = await window();
  const { digest, key, seq } = await shown(me);
  service.sending = ({ what }) =>
    what.as === "post" ? { outcome: "failed", why: "slow-down" } : { outcome: "posted" };
  await decide(me, seq, "post", digest);
  await until(me.client, () => waiting(me) === undefined);
  expect(await read(me, key)).toMatchObject([
    { stands: "failed", reply: { why: "slow-down", again: true } },
  ]);
  service.sending = () => ({ outcome: "posted" });
  await decide(me, seq, "again");
  expect(await read(me, key)).toMatchObject([{ stands: "posted", reply: { again: false } }]);
  expect(service.texts()).toHaveLength(1);
});

it("#4187: a connection cut in the middle of Post posts once, and the app says how it went once it is back", async () => {
  const { service, window } = await asked();
  const me = await window();
  const { digest, key, seq } = await shown(me);
  me.cut.after = ({ kind }) => kind === "serviceLinks.post";
  await expect(decide(me, seq, "post", digest)).rejects.toMatchObject({
    name: "OutcomeUnknownError",
  });
  // The chat stays as it was last seen until the engine says how it is.
  me.clock.advance(60_000);
  await until(me.client, ({ connection }) => connection.status === "connected");
  await until(me.client, () => waiting(me) === undefined);
  expect(await read(me, key)).toMatchObject([{ seq, stands: "posted" }]);
  expect(service.texts()).toHaveLength(1);
});

it("#4187: once its link ends or goes to another bot the reply no longer waits in the app", async () => {
  for (const end of ["unlink", "bot"]) {
    const { engine, linkId, service, window } = await asked();
    const me = await window();
    const { digest, key, seq } = await shown(me);
    await engine.call(end, { linkId, botId: "cedar", was: "maple" });
    await until(me.client, () => waiting(me) === undefined);
    expect(await read(me, key)).toEqual([]);
    await expect(decide(me, seq, "post", digest)).rejects.toThrow("already settled");
    expect(service.texts()).toEqual([]);
  }
});

it("#4187: a late message waits in a chat of its own, and Answer starts it", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link(DIRECT.placeId);
  const me = await peer(`ws://127.0.0.1:${engine.engine.port}/ws`, {
    credential: SECRET,
    showsServiceWaits: true,
  });
  service.ahead += 20 * 60_000;
  engine.clock.advance(20 * 60_000);
  await soon(() => expect(service.signedIn).toHaveLength(2));
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  const sentAt = engine.clock.now() - 15 * 60_000;
  await service.got(service.deliver(linkId, { sentAt, threadId: "100.1" }));
  const { key, serviceWaits } = await until(me.client, () => waiting(me));
  expect(serviceWaits).toMatchObject([{ stands: "start", service: "slack", place: null }]);
  const [card] = await read(me, key);
  expect(card).toMatchObject({ stands: "start", turnId: null, sentAt, direct: true });
  expect(card).not.toHaveProperty("reply");
  await decide(me, card!.seq, "answer");
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  await until(me.client, () => waiting(me) === undefined);
});

it("#4187: a message from Slack says so in its chat, and one written there in Clawtrate doesn't", async () => {
  const { window } = await asked();
  const me = await window();
  const { key } = await shown(me);
  await me.apply({ type: "openSession", key });
  const text = "And the lamp?";
  await me.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
  const items = await until(me.client, (state) => {
    const all = state.transcripts[key]?.items.filter(({ role }) => role === "user");
    return all?.length === 2 ? all : undefined;
  });
  expect(items.map(({ via }) => via)).toEqual(["slack", undefined]);
  // A search says the same of each it finds, by the message's id.
  const { hits } = await me.apply({ type: "searchMessages", query: "the", botId: null });
  const found = hits.filter(({ role }) => role === "user");
  expect(new Map(found.map(({ messageId, via }) => [messageId, via]))).toEqual(
    new Map(items.map(({ messageId, via }) => [messageId, via])),
  );
});

it("#4187: an app that has no place for it says nothing waits, and so does one before an engine that doesn't tell", async () => {
  const { window } = await asked();
  const phone = await window({ showsServiceWaits: false });
  const before = await window({
    reshape: ({ serviceLinks }) => {
      if (serviceLinks) delete (serviceLinks as { waiting?: unknown }).waiting;
    },
  });
  const newer = await window({
    reshape: ({ serviceLinks }) => {
      const said = serviceLinks as { waiting?: { stands: string }[] } | undefined;
      for (const each of said?.waiting ?? []) each.stands = "translating";
    },
  });
  for (const each of [phone, before, newer]) {
    await until(each.client, (state) => state.serviceLinks !== undefined);
    expect(tasksOf(each).length).toBeGreaterThan(0);
    expect(waiting(each)).toBeUndefined();
  }
});

it("#4187: someone else's device hears of nothing that waits and can answer none of it", async () => {
  const { engine, service, window } = await asked();
  const me = await window();
  const { digest, key, seq } = await shown(me);
  const made = await engine.ask("call", "device.code.create");
  const { code } = made.value as { code: string };
  const stranger = await peer(`ws://127.0.0.1:${engine.engine.port}/ws`, {
    pair: { code, name: "Phone" },
    showsServiceWaits: true,
  });
  await until(stranger.client, (state) => state.discovery.status === "ready");
  expect(waiting(stranger)).toBeUndefined();
  const none = await read(stranger, key).catch(() => []);
  expect(none).toEqual([]);
  await expect(decide(stranger, seq, "post", digest)).rejects.toThrow();
  await decide(stranger, seq, "dismiss").catch(() => {});
  expect(waiting(me)).toBeDefined();
  expect(service.texts()).toEqual([]);
});

/** What waits in each chat of the window, by its workspace. */
const byWorkspace = (each: Peer) =>
  new Map(
    tasksOf(each).flatMap(({ key, serviceWaits }) =>
      (serviceWaits ?? []).map((wait) => [wait.workspace, { key, ...wait }] as const),
    ),
  );

it("#6454: two channels of one name are told apart by their workspace, also when the app opens again, and a yes posts only in its own", async () => {
  const { engine, linkId, service, window } = await asked({ showsWorkspaces: true });
  service.slack = { workspace: "Bakery", direct: OTHER_DIRECT };
  const other = await engine.link(OTHER_CHANNEL.placeId);
  service.deliver(other, { threadId: "200.1" });
  await soon(() => expect(engine.links()?.waiting).toHaveLength(2));
  const first = await window();
  await until(first.client, () => byWorkspace(first).size === 2);
  const before = byWorkspace(first);
  first.client.stop();

  const me = await window();
  await until(me.client, () => byWorkspace(me).size === 2);
  expect(byWorkspace(me)).toEqual(before);
  const [harbour, bakery] = [before.get("Harbour")!, before.get("Bakery")!];
  expect([harbour.place, bakery.place]).toEqual(["#rota", "#rota"]);
  expect(harbour.key).not.toBe(bakery.key);
  // The chat's own card says the same as the list, whichever is opened.
  for (const { key, seq, workspace } of [harbour, bakery, harbour])
    expect(await read(me, key)).toMatchObject([{ seq, place: "#rota", workspace }]);

  const [card] = await read(me, bakery.key);
  await decide(me, bakery.seq, "post", card!.reply!.digest);
  await until(me.client, () => byWorkspace(me).size === 1);
  expect(
    service.posted.filter(({ what }) => what.as === "post").map((sent) => sent.linkId),
  ).toEqual([other]);
  expect(other).not.toBe(linkId);
  expect(byWorkspace(me).get("Harbour")).toEqual(harbour);
  expect(await read(me, harbour.key)).toMatchObject([{ stands: "post", workspace: "Harbour" }]);
});

/** Puts 64 other links of the person's before those the engine has: as many as the state holds. */
const behindOthers: NonNullable<Options["reshape"]> = ({ serviceLinks }) => {
  const said = serviceLinks as { links: { id: string }[] } | undefined;
  const [first] = said?.links ?? [];
  if (!said || !first) return;
  const other = { ...first, place: "#rota", workspace: "Elsewhere", direct: false };
  const others = Array.from({ length: MAX_SERVICE_LINKS }, (_, at) => ({ ...other, id: `o${at}` }));
  said.links = [...others, ...said.links];
};

it("#6583: beyond the first 64 links a reply's card names the same workspace as its row, and a yes posts only in its own", async () => {
  const { engine, linkId, service, window } = await asked({ showsWorkspaces: true });
  service.slack = { workspace: "Bakery", direct: OTHER_DIRECT };
  const other = await engine.link(OTHER_CHANNEL.placeId);
  service.deliver(other, { threadId: "200.1" });
  await soon(() => expect(engine.links()?.waiting).toHaveLength(2));
  const me = await window({ reshape: behindOthers });
  await until(me.client, () => byWorkspace(me).size === 2);
  // What the state holds, and its bound, stay as they are.
  const held = me.client.state.serviceLinks!.links;
  expect(held).toHaveLength(MAX_SERVICE_LINKS);
  expect(held.some(({ id }) => id === linkId || id === other)).toBe(false);
  const [harbour, bakery] = [byWorkspace(me).get("Harbour")!, byWorkspace(me).get("Bakery")!];
  for (const { key, seq, workspace } of [harbour, bakery, harbour])
    expect(await read(me, key)).toMatchObject([{ seq, place: "#rota", workspace }]);

  const [card] = await read(me, bakery.key);
  await decide(me, bakery.seq, "post", card!.reply!.digest);
  await until(me.client, () => byWorkspace(me).size === 1);
  const posts = service.posted.filter(({ what }) => what.as === "post");
  expect(posts.map((sent) => sent.linkId)).toEqual([other]);
  expect(await read(me, harbour.key)).toMatchObject([{ stands: "post", workspace: "Harbour" }]);
});

it("#6583: beyond the first 64 links a message from direct messages still says so, with no workspace", async () => {
  const { engine, service, window } = await asked({ showsWorkspaces: true });
  const linkId = await engine.link(DIRECT.placeId);
  const me = await window({ reshape: behindOthers });
  service.ahead += 20 * 60_000;
  engine.clock.advance(20 * 60_000);
  await soon(() => expect(service.signedIn).toHaveLength(2));
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  const sentAt = engine.clock.now() - 15 * 60_000;
  await service.got(service.deliver(linkId, { sentAt, threadId: "300.1" }));
  const { key } = await until(me.client, () =>
    tasksOf(me).find(({ serviceWaits }) => serviceWaits?.some(({ stands }) => stands === "start")),
  );
  const [card] = await read(me, key);
  expect(card).toMatchObject({ stands: "start", place: null, direct: true });
  expect(card).not.toHaveProperty("workspace");
});

it("#6583: a card whose link is gone names the channel alone, never the workspace of another, and the links go with the connection", async () => {
  const { linkId, window } = await asked({ showsWorkspaces: true });
  let gone = false;
  const me = await window({
    reshape: (frame) => {
      behindOthers(frame);
      const said = frame.serviceLinks as { links: { id: string }[] } | undefined;
      if (gone && said) said.links = said.links.filter(({ id }) => id !== linkId);
    },
  });
  const { card, key } = await shown(me);
  expect(card.workspace).toBe("Harbour");
  expect(me.client.serviceLinks()).toHaveLength(MAX_SERVICE_LINKS + 1);
  // It comes back to a list without that link.
  gone = true;
  me.sockets.at(-1)!.socket.terminate();
  await until(me.client, ({ connection }) => connection.status !== "connected");
  expect(me.client.serviceLinks()).toEqual([]);
  me.clock.advance(60_000);
  await until(me.client, ({ serviceLinks }) => serviceLinks !== undefined);
  const [now] = await read(me, key);
  expect(now).toMatchObject({ place: "#rota", stands: "post" });
  expect(now).not.toHaveProperty("workspace");
});

it("#6454: a computer that gives no workspace, and an app that doesn't ask for it, name the channel alone", async () => {
  const { window } = await asked();
  const older = (workspace: null | undefined) =>
    window({
      showsWorkspaces: true,
      reshape: ({ serviceLinks }) => {
        const said = serviceLinks as { links?: { workspace?: string | null }[] } | undefined;
        for (const link of said?.links ?? []) {
          if (workspace === null) link.workspace = null;
          else delete link.workspace;
        }
      },
    });
  for (const each of [await older(null), await older(undefined)]) {
    const { card } = await shown(each);
    expect(waiting(each)!.serviceWaits![0]).toMatchObject({ place: "#rota" });
    expect(waiting(each)!.serviceWaits![0]).not.toHaveProperty("workspace");
    expect(card).not.toHaveProperty("workspace");
  }
  const phone = await window();
  await until(phone.client, () => waiting(phone));
  expect(waiting(phone)!.serviceWaits![0]).not.toHaveProperty("workspace");
});

it("#6454: what waits from direct messages names no workspace", async () => {
  const { engine } = await asked();
  const [waits] = await engine.waiting();
  const [link] = engine.links()!.links;
  const own = { ...link!, placeId: DIRECT.placeId, place: null, direct: true };
  expect(link!.workspace).toBe("Harbour");
  const card = serviceWaitCardOf({ ...waits!, place: null }, [own], String);
  expect(card).toMatchObject({ direct: true, place: null });
  expect(card).not.toHaveProperty("workspace");
});
