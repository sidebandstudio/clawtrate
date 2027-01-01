// The apps as the client keeps them and the page's commands on them, against a real engine in this
// process; and an app open on two devices (`createAppSession`), each through its own connection.
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  createAppSession,
  PAGE_CHANGED,
  parseBridgeCommand,
  reviewOf,
  type AppCollection,
  type AppLink,
  type AppSessionOptions,
  type AppToPage,
  type ChatFile,
  type ClawtrateBridge,
  type PageRecord,
  type PageValues,
} from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { RETRY_FIRST_MS } from "../src/index.ts";
import { openRecord } from "../../engine/src/record.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const SETS: AppCollection = {
  ...{ key: "sets", label: "Sets", one: "set" },
  fields: [
    { key: "lift", label: "Lift", type: "text", required: true },
    { key: "reps", label: "Reps", type: "number" },
    { key: "done", label: "Done", type: "yesno", default: false },
    {
      key: "unit",
      label: "Unit",
      type: "choice",
      options: ["kg", "lb"],
      default: "kg",
      required: true,
    },
  ],
};
const PAGE = "<p>Budget</p><input>";

/** An engine with Lifts, an app its bot made in its chat, and a page the bot published there. */
async function make() {
  const first = await engine([
    [
      {
        ...{ type: "tool", id: "page", tool: "render_page" },
        input: { html: PAGE, title: "Budget" },
      },
      { type: "say", pieces: ["Here."] },
    ],
  ]);
  const maker = await peer(first.address);
  const botId = await bot(maker);
  const { key } = await maker.apply({ type: "createTask", botId, text: "Budget", label: null });
  await maker.apply({ type: "openSession", key });
  await until(maker.client, ({ transcripts }) =>
    transcripts[key]?.items.some((item) => (item.files?.length ?? 0) > 0),
  );
  maker.client.stop();
  await first.close();
  // A bot's tools make an app: no client can.
  const record = openRecord(join(first.home, "record.sqlite"));
  const { receipt } = record.commit({
    ...{ id: "make-lifts", kind: "app.make", at: Date.now() },
    payload: {
      ...{ botId, taskId: key, name: "Lifts", icon: "dumbbell", tint: "green" },
      ...{ collections: [SETS], kind: "html", source: "<p>Lifts</p>" },
    },
  });
  record.close();
  expect(receipt.error).toBeNull();
  return { home: first.home, key, botId, appId: receipt.made[0]! };
}

async function setUp() {
  const { home, key, appId } = await make();
  const { address } = await engine([], { home });
  const me = await peer(address);
  await until(me.client, ({ apps }) => apps);
  return { address, home, me, key, appId };
}

async function savedPage(values: PageValues) {
  const { me, address, key } = await setUp();
  await me.apply({ type: "openSession", key });
  const file = await until(me.client, ({ transcripts }) =>
    transcripts[key]?.items.flatMap((item) => item.files ?? []).at(0),
  );
  const { appId } = await me.apply({
    type: "savePageAsApp",
    key,
    artifactId: file.artifactId!,
    values,
    stamp: stamp(me.client),
  });
  return { me, address, appId };
}

const on = (me: Peer, appId: string) => ({ appId, stamp: stamp(me.client) });
const app = (me: Peer, appId: string) => me.client.state.apps?.find(({ id }) => id === appId);
const add = (id: string, reps = 5) =>
  ({ op: "add", id, collection: "sets", values: { lift: "Squat", reps } }) as const;

/** The app open on a device, and what its page has. */
function open(me: Peer, appId: string, values?: PageValues, store?: AppSessionOptions["store"]) {
  const link: AppLink = {
    values: async () => (await me.apply({ type: "readApp", ...on(me, appId) })).values!,
    records: (after) =>
      me.apply({ type: "readAppRecords", ...on(me, appId), ...(after && { after }) }),
    changes: (after) => me.apply({ type: "readAppChanges", ...on(me, appId), after }),
    write: (writeId, change) =>
      "ops" in change
        ? me.apply({ type: "writeApp", ...on(me, appId), writeId, ...change })
        : me.apply({ type: "setAppValues", ...on(me, appId), writeId, ...change }),
  };
  const gatewayId = me.client.state.connection.gatewayId!;
  const session = createAppSession({
    appId,
    gatewayId,
    link,
    ...(store && { store }),
    ...(values && { values }),
  });
  session.follow(me.client.state);
  const stop = me.client.store.subscribe(() => session.follow(me.client.state));
  onTestFinished(() => {
    stop();
    session.close();
  });
  const records = new Map<string, PageRecord>();
  const replies: AppToPage[] = [];
  const frame = session.open((message) => {
    if ("appReply" in message) replies.push(message);
    if (!("appRecords" in message)) return;
    const { reset, changed, removed } = message.appRecords;
    if (reset) records.clear();
    for (const record of changed) records.set(record.id, record);
    for (const id of removed) records.delete(id);
  });
  let n = 0;
  return {
    session,
    frame,
    records,
    replies,
    say: (op: object) => frame.receive({ appWrite: { n: ++n, ops: [op] } }),
    reps: () => [...records.values()].map(({ values }) => values.reps),
    ids: () => [...records.keys()],
  };
}

describe("apps, against an engine", () => {
  it("#6634: a message keeps the app it is about live and when the chat is opened again", async () => {
    const { me, address, key, appId } = await setUp();
    await me.apply({ type: "openSession", key });
    const { messageId } = await me.apply({
      type: "sendMessage",
      key,
      text: "Add a chart",
      mode: "auto",
      attachmentIds: [],
      app: appId,
    });
    const message = (peer: Peer) =>
      until(peer.client, ({ transcripts }) =>
        transcripts[key]?.items.find((item) => item.messageId === messageId),
      );
    expect((await message(me)).app).toBe(appId);
    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    expect((await message(other)).app).toBe(appId);
  });

  it("#7352: a queued message waits for a press to send it without its removed app", async () => {
    const { home, key, appId } = await make();
    const wait = Promise.withResolvers<void>();
    const { address } = await engine(
      [[{ type: "pause", ms: 1 }], [{ type: "say", pieces: ["OK"] }]],
      {
        home,
        agent: { clock: { sleep: () => wait.promise } },
      },
    );
    const me = await peer(address);
    const other = await peer(address);
    await until(me.client, () => app(me, appId));
    await until(other.client, () => app(other, appId));
    await me.apply({ type: "openSession", key });
    try {
      await me.apply({ type: "sendMessage", key, text: "First", mode: "auto", attachmentIds: [] });
      await until(me.client, () => me.client.record(key)?.turns.at(-1)?.status === "running");
      const { messageId } = await me.apply({
        type: "sendMessage",
        key,
        text: "Add 42",
        mode: "queue",
        attachmentIds: [],
        app: appId,
      });
      await other.apply({ type: "removeApp", ...on(other, appId) });
      wait.resolve();
      const turn = await until(me.client, () =>
        me.client
          .record(key)
          ?.turns.find(
            (t) => t.messageId === messageId && t.status !== "queued" && t.status !== "running",
          ),
      );
      expect(turn).toMatchObject({
        status: "failed",
        failureMessage: "That app is no longer available.",
      });
      const original = () => me.client.record(key)?.messages.filter((m) => m.text === "Add 42");
      expect(original()).toMatchObject([{ app: appId }]);
      await expect(me.apply({ type: "sendAgain", key, messageId })).rejects.toThrow(
        "That app is no longer available.",
      );
      expect(original()).toHaveLength(1);
      await me.apply({ type: "sendAgain", key, messageId, withoutApp: appId });
      await until(me.client, () => original()?.length === 2);
      expect(original()).toHaveLength(2);
      expect(original()?.at(-1)?.app).toBeUndefined();
    } finally {
      wait.resolve();
    }
  });

  it("#6634: editing a queued message keeps the app in an open or closed chat", async () => {
    const { home, key, appId } = await make();
    const wait = Promise.withResolvers<void>();
    const { address } = await engine([[{ type: "pause", ms: 1 }]], {
      home,
      agent: { clock: { sleep: () => wait.promise } },
    });
    const me = await peer(address);
    await until(me.client, ({ apps }) => apps);
    try {
      await me.apply({ type: "openSession", key });
      await me.apply({ type: "sendMessage", key, text: "First", mode: "auto", attachmentIds: [] });
      await until(me.client, () => me.client.record(key)?.turns.at(-1)?.status === "running");
      const { messageId } = await me.apply({
        type: "sendMessage",
        key,
        text: "More",
        mode: "queue",
        attachmentIds: [],
        app: appId,
      });
      const edit = { type: "takeBackMessage", key, messageId } as const;
      const open = await me.apply({ ...edit, look: true });
      await me.apply({ type: "closeSession", key });
      const closed = await me.apply({ ...edit, settling: stamp(me.client) });
      expect([open.app, closed.app]).toEqual([appId, appId]);
    } finally {
      wait.resolve();
    }
  });

  it("#7130: a stale Restore is refused through the bridge and the refreshed row restores", async () => {
    const { me, appId } = await setUp();
    await me.apply({ type: "removeApp", ...on(me, appId) });
    const removed = () => me.apply({ type: "listRemovedApps", stamp: stamp(me.client) });
    const [row] = await removed();
    const restore = { type: "restoreApp", ...on(me, appId), removedAt: row!.removedAt } as const;
    expect(parseBridgeCommand(restore)).toEqual(restore);
    await expect(me.apply({ ...restore, removedAt: row!.removedAt - 1 })).rejects.toThrow(
      "deleted again",
    );
    expect(await removed()).toEqual([row]);
    await me.apply(restore);
    expect(app(me, appId)?.name).toBe("Lifts");
  });

  it("#6634: the state lists them, and each press on one is what the engine then has", async () => {
    const { me, appId } = await setUp();
    expect(me.client.state.connection.apps).toBe(true);
    expect(me.client.state.connection.engineStartId).toEqual(expect.any(String));
    expect(app(me, appId)).toMatchObject({ name: "Lifts", saved: false, version: 1, changed: 0 });
    await me.apply({ type: "saveApp", ...on(me, appId) });
    await me.apply({
      ...{ type: "renameApp", ...on(me, appId), name: "My lifts", icon: "flame", tint: "pink" },
    });
    await me.apply({ type: "pinApp", ...on(me, appId), pinned: true });
    await me.apply({ type: "openedApp", ...on(me, appId) });
    expect(app(me, appId)).toMatchObject({
      ...{ name: "My lifts", icon: "flame", tint: "pink", saved: true },
      ...{ pinnedAt: expect.any(Number), openedAt: expect.any(Number) },
    });
    expect(await me.apply({ type: "readApp", ...on(me, appId) })).toMatchObject({
      ...{ collections: [SETS], recordCount: 0, versions: [{ n: 1, current: true }] },
    });
    expect(await me.apply({ type: "readAppSource", ...on(me, appId) })).toMatchObject({
      ...{ n: 1, source: expect.stringContaining("<p>Lifts</p>"), collections: [SETS] },
    });

    await me.apply({ type: "removeApp", ...on(me, appId) });
    expect(me.client.state.apps).toEqual([]);
    const removed = () => me.apply({ type: "listRemovedApps", stamp: stamp(me.client) });
    expect(await removed()).toMatchObject([{ id: appId, removedAt: expect.any(Number) }]);
    await me.apply({ type: "restoreApp", ...on(me, appId) });
    expect(app(me, appId)).toMatchObject({ name: "My lifts" });
    await me.apply({ type: "removeApp", ...on(me, appId) });
    const [deleted] = await removed();
    await me.apply({ type: "purgeApp", ...on(me, appId), removedAt: deleted!.removedAt });
    expect(await removed()).toEqual([]);
  });

  it("#7342: the delete dialog carries the app warning through to a permanent deletion", async () => {
    const { me, appId } = await setUp();
    const { botId } = app(me, appId)!;
    const read = await me.apply({ type: "readBotDelete", botId });
    const reviewed = reviewOf(read);
    expect(reviewed.reviewedApps).toBe(1);
    expect(
      await me.apply({
        type: "deleteBot",
        botId,
        reviewed,
        deleteFiles: true,
        stamp: read.stamp,
        typed: read.confirm.text,
      }),
    ).toMatchObject({ kind: "answered", purgeFailed: false });
  });

  /** A paired iPhone; `today`: with the app people have, which says nothing of apps in a delete. */
  async function iPhone(me: Peer, address: string, today: boolean) {
    const { code } = (await me.client.call("device.code.create", {})) as { code: string };
    const phone = await peer(address, {
      pair: { code, name: "iPhone" },
      ...(today && {
        rewrite: (frame) =>
          void delete (frame.payload as { reviewedApps?: number } | undefined)?.reviewedApps,
      }),
    });
    await until(phone.client, ({ apps }) => apps);
    const remove = async (botId: string) => {
      const read = await phone.apply({ type: "readBotDelete", botId });
      return phone.apply({
        ...{ type: "deleteBot", botId, reviewed: reviewOf(read), deleteFiles: true },
        ...{ stamp: read.stamp, typed: read.confirm.text },
      });
    };
    return { phone, remove };
  }

  it("#7342: today's iPhone is told where to delete them, and the bot is back on the list with its app", async () => {
    const { me, address, key, appId } = await setUp();
    const { botId } = app(me, appId)!;
    const { phone, remove } = await iPhone(me, address, true);
    const on = `in Clawtrate on ${process.platform === "darwin" ? "your Mac" : "a computer"}.`;
    await expect(
      phone.apply({ type: "deleteTask", key, stamp: stamp(phone.client) }),
    ).rejects.toThrow(
      `This would delete 1 unsaved app and its entries. Saved apps stay in Apps. Delete the chat ${on}`,
    );
    expect(await remove(botId)).toEqual({
      kind: "not-sent",
      message: `This would delete 1 unsaved app and its entries. Saved apps stay in Apps. Delete the bot ${on}`,
    });
    await until(me.client, () => me.client.bot(botId)?.status === "ready" && app(me, appId));
    expect(me.client.state.tasksByBot[botId]?.some((task) => task.key === key)).toBe(true);
    // And there it can be deleted now.
    const read = await me.apply({ type: "readBotDelete", botId });
    expect(
      await me.apply({
        ...{ type: "deleteBot", botId, reviewed: reviewOf(read), deleteFiles: true },
        ...{ stamp: read.stamp, typed: read.confirm.text },
      }),
    ).toMatchObject({ kind: "answered", deleteFiles: true, purgeFailed: false });
  });

  it.each(["saved only", "unsaved only", "both"])(
    "#7342: Undo and a device without a count keep each app and its entries exactly once (%s)",
    async (which) => {
      const { me, address, key, appId } = await setUp();
      const { botId } = app(me, appId)!;
      await me.apply({
        type: "writeApp",
        ...on(me, appId),
        writeId: "first-entry",
        ops: [add("a")],
      });
      if (which === "saved only") {
        await me.apply({ type: "saveApp", ...on(me, appId) });
        await until(me.client, () => app(me, appId)?.saved);
      }
      if (which === "both") {
        await me.apply({ type: "openSession", key });
        const file = await until(me.client, ({ transcripts }) =>
          transcripts[key]?.items.flatMap((item) => (item.files ?? []) as ChatFile[]).at(0),
        );
        await me.apply({
          type: "savePageAsApp",
          key,
          artifactId: file.artifactId!,
          stamp: stamp(me.client),
          values: [["rent", "900"]],
        });
        await until(me.client, ({ apps }) => apps?.length === 2);
      }
      const ids = () => me.client.state.apps!.map(({ id }) => id).sort();
      const before = ids();
      const saved = me.client.state
        .apps!.filter((a) => a.saved)
        .map((a) => a.id)
        .sort();
      const unsaved = which === "saved only" ? 0 : 1;
      const read = await me.apply({ type: "readBotDelete", botId });
      expect(read.apps?.count ?? 0).toBe(saved.length);
      expect(reviewOf(read).reviewedApps ?? 0).toBe(unsaved);
      const exportsNow = () =>
        Promise.all(ids().map((id) => me.apply({ type: "exportApp", ...on(me, id) })));
      const entries = await exportsNow();
      expect(
        await me.apply({
          type: "deleteBot",
          botId,
          stamp: read.stamp,
          reviewed: reviewOf(read),
          typed: read.confirm.text,
          deleteFiles: false,
        }),
      ).toMatchObject({ kind: "answered" });
      expect(ids()).toEqual(saved);
      const undo = () => me.apply({ type: "restoreBot", botId, stamp: read.stamp });
      expect(await undo()).toEqual({ kind: "restored" });
      expect(ids()).toEqual(before);
      expect(await exportsNow()).toEqual(entries);

      const { remove } = await iPhone(me, address, true);
      if (unsaved) {
        expect(await remove(botId)).toMatchObject({
          kind: "not-sent",
          message: expect.stringContaining("1 unsaved app"),
        });
        await until(me.client, () => me.client.bot(botId)?.status === "ready" && app(me, appId));
        // An Undo after the engine has restored the bot must not create another copy.
        expect(await undo()).toEqual({ kind: "restored" });
        expect(ids()).toEqual(before);
      } else {
        expect(await remove(botId)).toMatchObject({ kind: "answered", purgeFailed: false });
        await until(me.client, () => app(me, appId)?.botId === "");
        expect(ids()).toEqual(saved);
      }
      expect(await exportsNow()).toEqual(entries);
    },
  );

  it("#7342: a later iPhone that says how many go deletes both", async () => {
    const { me, address, key, appId } = await setUp();
    const { botId } = app(me, appId)!;
    const { phone, remove } = await iPhone(me, address, false);
    await phone.apply({
      ...{ type: "deleteTask", key, reviewedApps: 1, stamp: stamp(phone.client) },
    });
    await until(me.client, () => !app(me, appId));
    expect(await remove(botId)).toMatchObject({ kind: "answered", purgeFailed: false });
  });

  it("#7342: a number of apps that changed since the question holds the delete, and it comes again with the new one", async () => {
    const { me, appId } = await setUp();
    const { botId } = app(me, appId)!;
    const read = await me.apply({ type: "readBotDelete", botId });
    const before = { ...reviewOf(read), reviewedApps: 2 };
    const send = (reviewed: typeof before) =>
      me.apply({
        ...{ type: "deleteBot", botId, reviewed, deleteFiles: true },
        ...{ stamp: read.stamp, typed: read.confirm.text },
      });
    // The dialog said two, and one is there.
    expect(await send(before)).toMatchObject({
      ...{ kind: "changed", reason: "apps" },
      read: { listed: true, unsavedApps: 1 },
    });
    expect(me.client.bot(botId)?.status).toBe("ready");
    expect(await send({ ...before, reviewedApps: 1 })).toMatchObject({ kind: "answered" });
  });

  it("#7342: another app than the one the question told of holds the delete, though as many go", async () => {
    const { me, key, appId } = await setUp();
    const { botId } = app(me, appId)!;
    const read = await me.apply({ type: "readBotDelete", botId });
    expect(reviewOf(read)).toMatchObject({ reviewedApps: 1, reviewedAppIds: [appId] });
    const gone = { reviewedApps: 1, reviewedAppIds: ["another-app"] };
    await expect(me.apply({ type: "deleteTask", key, stamp: read.stamp, ...gone })).rejects.toThrow(
      "The apps that would go with it have changed.",
    );
    expect(
      await me.apply({
        ...{ type: "deleteBot", botId, reviewed: { ...reviewOf(read), ...gone } },
        ...{ deleteFiles: true, stamp: read.stamp, typed: read.confirm.text },
      }),
    ).toMatchObject({
      ...{ kind: "changed", reason: "apps" },
      read: { listed: true, unsavedApps: 1, unsavedAppIds: [appId] },
    });
    expect(app(me, appId)).toBeDefined();
  });

  it("#7342: apps that change while the bot leaves the list bring it back, and the question comes again with those that go now", async () => {
    const { me, address, appId } = await setUp();
    const { botId } = app(me, appId)!;
    // The engine takes the bot off the list, and by the time its folder is to go one app fewer goes.
    const other = await peer(address, {
      rewrite: ({ kind, payload }) => {
        if (kind === "bot.remove") Object.assign(payload as object, { reviewedApps: 1 });
      },
    });
    await until(other.client, () => app(other, appId));
    const read = await other.apply({ type: "readBotDelete", botId });
    const send = (reviewed: ReturnType<typeof reviewOf>) =>
      other.apply({
        ...{ type: "deleteBot", botId, reviewed, deleteFiles: true },
        ...{ stamp: read.stamp, typed: read.confirm.text },
      });
    const { reviewedAppIds: _, ...before } = reviewOf(read);
    const again = await send({ ...before, reviewedApps: 2 });
    expect(again).toMatchObject({
      ...{ kind: "changed", reason: "apps" },
      read: { listed: true, unsavedApps: 1, unsavedAppIds: [appId] },
    });
    expect(other.client.bot(botId)?.status).toBe("ready");
    if (again.kind !== "changed") return;
    expect(await send(reviewOf(again.read))).toMatchObject({ kind: "answered" });
  });

  it("#7342: a refused purge that brings no bot back is said at once", async () => {
    const { address, appId } = await setUp();
    // Refused before the engine comes to the apps, as for someone whose role changed meanwhile.
    const other = await peer(address, {
      rewrite: ({ kind, payload }) => {
        if (kind === "bot.purge") Object.assign(payload as object, { botId: "none" });
      },
    });
    await until(other.client, () => app(other, appId));
    const { botId } = app(other, appId)!;
    const read = await other.apply({ type: "readBotDelete", botId });
    expect(
      await other.apply({
        ...{ type: "deleteBot", botId, reviewed: reviewOf(read), deleteFiles: true },
        ...{ stamp: read.stamp, typed: read.confirm.text },
      }),
    ).toEqual({ kind: "not-sent", message: "That bot does not exist." });
  });

  it("#7342: a bot that doesn't come back within a few seconds of a refused purge is said to be off the list", async () => {
    const { address, appId } = await setUp();
    let isRefused = false;
    const other = await peer(address, {
      rewrite: ({ kind, payload }) => {
        if (kind === "bot.purge") Object.assign(payload as object, { reviewedAppIds: ["gone"] });
      },
      // The list it would be back on never comes.
      drop: (frame) => {
        if (frame.kind === "bot-kept") isRefused = true;
        return isRefused && frame.t === "shell";
      },
    });
    await until(other.client, () => app(other, appId));
    const { botId } = app(other, appId)!;
    const read = await other.apply({ type: "readBotDelete", botId });
    const kept = Promise.withResolvers<void>();
    other.hold.when = (frame) => frame.kind === "bot-kept";
    other.hold.onHeld = kept.resolve;
    const answer = vi.fn();
    const pending = other.apply({
      ...{ type: "deleteBot", botId, reviewed: reviewOf(read), deleteFiles: true },
      ...{ stamp: read.stamp, typed: read.confirm.text },
    });
    await kept.promise;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const result = pending.then(answer);
      other.hold.frames[0]!.deliver();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(answer).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(answer).toHaveBeenCalledExactlyOnceWith({
        ...{ kind: "unconfirmed", deleteFiles: true, listed: false },
        message: "Its unsaved apps have changed, and it isn't back on the list.",
      });
      await result;
    } finally {
      vi.useRealTimers();
    }
  });

  it("#7342: a bot whose folder is gone comes back on the list with its unsaved app after a refused purge", async () => {
    const { me, address, home, appId } = await setUp();
    const { botId } = app(me, appId)!;
    const { phone, remove } = await iPhone(me, address, true);
    rmSync(join(home, "bots", botId), { recursive: true });
    // The first try finds the folder gone, and the bot stays listed as one that failed.
    expect(await remove(botId)).toMatchObject({ kind: "unconfirmed" });
    expect(phone.client.bot(botId)?.status).toBe("failed");
    expect(await remove(botId)).toMatchObject({
      ...{ kind: "not-sent", message: expect.stringContaining("1 unsaved app") },
    });
    for (const { client } of [phone, me])
      await until(client, ({ apps }) => client.bot(botId)?.status === "failed" && apps?.length);
    expect(app(me, appId)).toMatchObject({ name: "Lifts" });
    // And from the list it can be deleted now.
    const read = await me.apply({ type: "readBotDelete", botId });
    expect(
      await me.apply({
        ...{ type: "deleteBot", botId, reviewed: reviewOf(read), deleteFiles: true },
        ...{ stamp: read.stamp, typed: read.confirm.text },
      }),
    ).toMatchObject({ kind: "answered", purgeFailed: false });
  });

  it("#7014: the question before deleting a bot counts and names the apps saved from it, and says nothing of them for a bot without any", async () => {
    const { me, appId } = await setUp();
    const { botId } = app(me, appId)!;
    const other = await bot(me, "Otto");
    const read = (id: string) => me.apply({ type: "readBotDelete", botId: id });
    // Its chat goes with its bot. Count this app too, without listing an unsaved name.
    expect(await read(botId)).toMatchObject({ unsavedApps: 1 });
    await me.apply({ type: "saveApp", ...on(me, appId) });
    await until(me.client, () => app(me, appId)?.saved);
    expect(await read(botId)).toMatchObject({
      listed: true,
      apps: { count: 1, names: ["Lifts"], stay: true },
    });
    expect(reviewOf(await read(botId))).not.toHaveProperty("reviewedApps");
    expect(await read(other)).not.toHaveProperty("apps");
  });

  it("#7785: an app stays open on a second device through deletion of the bot and its folder", async () => {
    const { me, address, appId } = await setUp();
    const { botId } = app(me, appId)!;
    await me.apply({ type: "saveApp", ...on(me, appId) });
    const phone = await peer(address);
    await until(phone.client, () => app(phone, appId)?.saved);
    const page = open(phone, appId);
    const shown = await me.apply({ type: "readBotDelete", botId });
    expect(
      await me.apply({
        type: "deleteBot",
        botId,
        stamp: shown.stamp,
        deleteFiles: true,
        reviewed: reviewOf(shown),
        typed: shown.confirm.text,
      }),
    ).toMatchObject({ kind: "answered", purgeFailed: false });
    await until(phone.client, () => app(phone, appId)?.botId === "");
    expect(app(phone, appId)?.taskId).toBeNull();
    page.say(add("a"));
    await vi.waitFor(() => expect(page.reps()).toEqual([5]));
    await until(me.client, () => app(me, appId)?.changed === 1);
    expect(await me.apply({ type: "exportApp", ...on(me, appId) })).toMatchObject({
      records: [{ id: page.ids()[0], values: { reps: 5 } }],
    });
    await me.apply({ type: "removeApp", ...on(me, appId) });
    await until(phone.client, (state) => state.removedAppsWithoutBot);
    expect(phone.client.state.apps).toEqual([]);
    await phone.apply({ type: "restoreApp", ...on(phone, appId) });
    expect(phone.client.state.removedAppsWithoutBot).toBeUndefined();
    expect(app(phone, appId)?.botId).toBe("");
  });

  it("#6634: using a version reloads older sets with the new default and keeps omitted field settings", async () => {
    const { home, appId, botId } = await make();
    const record = openRecord(join(home, "record.sqlite"));
    const adds = [
      {
        key: "sets",
        fields: [
          { key: "unit", label: "Weight unit" },
          { key: "rest", type: "number", label: "Rest", default: 90 },
        ],
      },
    ];
    const payload = { botId, appId, kind: "html", source: "<p>Rest</p>", note: "Rest", adds };
    record.commit({ id: "save", kind: "app.save", at: Date.now(), payload: { appId } });
    const { receipt } = record.commit({
      id: "revise",
      kind: "app.revise",
      at: Date.now(),
      payload,
    });
    record.close();
    expect(receipt.error).toBeNull();
    const { address } = await engine([], { home });
    const me = await peer(address);
    await until(me.client, ({ apps }) => apps);
    await me.apply({ type: "writeApp", ...on(me, appId), writeId: "start", ops: [add("a")] });
    const page = open(me, appId);
    await vi.waitFor(() => expect(page.reps()).toEqual([5]));
    const after = app(me, appId)!.changed;
    const accept = { type: "useAppVersion", ...on(me, appId), proposalOnly: true } as const;
    await me.apply({ ...accept, n: 2 });
    await expect(me.apply({ ...accept, n: 1 })).rejects.toThrow("That version isn't waiting");
    expect(await me.apply({ type: "readAppChanges", ...on(me, appId), after })).toEqual({
      reset: true,
    });
    await vi.waitFor(() =>
      expect(page.records.get("a")?.values).toMatchObject({ rest: 90, unit: "kg" }),
    );
    const { collections } = await me.apply({ type: "readApp", ...on(me, appId) });
    expect(collections[0]!.fields).toContainEqual({ ...SETS.fields.at(-1), label: "Weight unit" });
  });

  it("#7139: only a real update confirms its revision and a wrong collection cannot delete it", async () => {
    const { me, appId } = await setUp();
    const write = (writeId: string, op: object) =>
      me.apply({ type: "writeApp", ...on(me, appId), writeId, ops: [op] as never });
    await write("first", add("a"));
    const edit = { op: "update", id: "a", set: { reps: 6 }, was: { reps: 5 } };
    expect(await write("edit", edit)).toEqual({ outcome: "taken", revision: 2 });
    expect(await write("same", edit)).toEqual({ outcome: "taken" });
    expect(
      await write("wrong", { op: "remove", id: "a", revision: 2, collection: "notes" }),
    ).toMatchObject({ outcome: "refused" });
    expect(
      await write("right", { op: "remove", id: "a", revision: 2, collection: "sets" }),
    ).toEqual({ outcome: "taken" });
  });

  it("the client checks an app entry’s pairing at dispatch", async () => {
    const { me, appId } = await setUp();
    const before = app(me, appId)?.changed;
    const entry = { ...on(me, appId), pairingId: "device-a", writeId: "first" };
    expect(await me.apply({ type: "writeApp", ...entry, ops: [add("a")] })).toEqual({
      outcome: "unsent",
    });
    expect(
      await me.apply({ type: "setAppValues", ...entry, was: [], set: [["note", "one"]] }),
    ).toEqual({
      outcome: "unsent",
    });
    expect(app(me, appId)?.changed).toBe(before);
  });

  it("#6634: a write says what became of it, and one sent again under its id lands once", async () => {
    const { me, appId } = await setUp();
    const write = (writeId: string, ops: object[]) =>
      me.apply({ type: "writeApp", ...on(me, appId), writeId, ops: ops as never });
    for (let twice = 0; twice < 2; twice++)
      expect(await write("write-1", [add("a")])).toEqual({ outcome: "taken" });
    expect(app(me, appId)).toMatchObject({ changed: 1 });
    // `was` is what a page reads, a default among it.
    const done = { op: "update", id: "a", set: { done: true }, was: { done: false } };
    expect(await write("write-2", [done])).toEqual({ outcome: "taken", revision: 2 });
    const late = { op: "update", id: "a", set: { lift: "Row" }, was: { lift: "Bench" } };
    expect(await write("write-3", [late])).toEqual({
      ...{ outcome: "refused", why: expect.any(String) },
      record: { id: "a", now: expect.objectContaining({ revision: 2 }) },
    });
    const { changes } = await me.apply({ type: "readAppActivity", ...on(me, appId) });
    expect(changes.map(({ op, title, by }) => [op, title, by])).toEqual([
      ["update", "Squat", { kind: "person", you: true }],
      ["add", "Squat", { kind: "person", you: true }],
    ]);
    await me.apply({ type: "undoAppChange", ...on(me, appId), change: changes[0]!.change });
    const { records } = await me.apply({ type: "readAppRecords", ...on(me, appId) });
    expect(records).toMatchObject([{ id: "a", values: { done: false } }]);
    expect(await me.apply({ type: "exportApp", ...on(me, appId) })).toMatchObject({
      app: { name: "Lifts", collections: [SETS] },
      records,
      next: null,
    });
    expect(await me.apply({ type: "exportApp", ...on(me, appId), after: "a" })).toMatchObject({
      records: [],
      next: null,
    });
  });

  it("#6634: a connection cut as an edit goes out sends it again under its id and edits once", async () => {
    const { me, appId } = await setUp();
    await me.apply({ type: "writeApp", ...on(me, appId), writeId: "start", ops: [add("a")] });
    const page = open(me, appId);
    await vi.waitFor(() => expect(page.reps()).toEqual([5]));
    me.cut.after = ({ kind }) => kind === "app.write";
    page.say({ op: "update", id: "a", set: { reps: 8 } });
    await vi.waitFor(() =>
      expect(page.session.state).toMatchObject({ connected: false, unsaved: 1 }),
    );
    me.clock.advance(RETRY_FIRST_MS);
    await vi.waitFor(() => expect(page.replies).toEqual([{ appReply: { n: 1, ids: [] } }]));
    const writes = me.sockets.flatMap(({ sent }) =>
      sent.filter(({ kind, id }) => kind === "app.write" && id !== "start"),
    );
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
    expect(page.reps()).toEqual([8]);
    expect(app(me, appId)?.changed).toBe(2);
  });

  it("#6634: a refusal without the current record says nothing about whether it was removed", async () => {
    const { me, address, appId } = await setUp();
    await me.apply({ type: "writeApp", ...on(me, appId), writeId: "start", ops: [add("a")] });
    const other = await peer(address, {
      reshape(frame) {
        if (frame.kind === "app-record-changed") delete frame.record;
      },
    });
    await until(other.client, ({ apps }) => apps);
    const result = await other.apply({
      type: "writeApp",
      ...on(other, appId),
      writeId: "late",
      ops: [{ op: "update", id: "a", set: { reps: 7 }, was: { reps: 4 } }],
    });
    expect(result).toEqual({ outcome: "refused", why: expect.any(String) });
  });

  it("#7032: an older engine keeps its saved page until it can compare edits", async () => {
    const { address, me, appId } = await savedPage([]);
    let old = true;
    const other = await peer(address, {
      reshape(frame) {
        if (old && frame.t === "welcome") delete frame.pageEdits;
      },
    });
    await until(other.client, () => app(other, appId));
    const { session, frame } = open(other, appId, []);
    const mine: PageValues = [["note", "mine"]];
    frame.receive({ kept: mine });
    await vi.waitFor(() =>
      expect(session.state.why).toBe("Update the engine to save changes to this page."),
    );
    const saved = async () => (await me.apply({ type: "readApp", ...on(me, appId) })).values;
    expect(await saved()).toEqual([]);
    expect(session.values()).toEqual(mine);
    expect(session.state.review?.canRetry).toBe(false);
    old = false;
    other.sockets.at(-1)!.socket.close();
    await vi.waitFor(() => expect(session.state.connected).toBe(false));
    other.clock.advance(RETRY_FIRST_MS);
    await vi.waitFor(() =>
      expect(session.state.connected && session.state.review?.canRetry).toBe(true),
    );
    expect(session.state.why).toBeNull();
    session.retry(session.state);
    await vi.waitFor(async () => expect(await saved()).toEqual(mine));
  });

  it("#8163: a discarded retry waits for an engine update before later page edits go", async () => {
    const { address, me, appId } = await savedPage([]);
    let old = true;
    const other = await peer(address, {
      reshape(frame) {
        if (old && frame.t === "welcome") delete frame.pageEdits;
      },
    });
    await until(other.client, () => app(other, appId));
    const change = { discarded: true, before: [], values: [] };
    let kept: string | null = JSON.stringify([{ id: "one", attempt: "retry", change }]);
    const { session, frame } = open(other, appId, [], {
      read: () => kept,
      write: (next) => void (kept = next),
    });
    const why = "Update the engine to save changes to this page.";
    await vi.waitFor(() =>
      expect(session.state).toMatchObject({ status: "ready", pending: 0, why }),
    );
    const mine: PageValues = [["note", "mine"]];
    frame.receive({ kept: mine });
    expect(session.state).toMatchObject({
      pending: 1,
      unsaved: 1,
      why,
      review: { canRetry: false },
    });
    old = false;
    other.sockets.at(-1)!.socket.close();
    await vi.waitFor(() => expect(session.state.connected).toBe(false));
    other.clock.advance(RETRY_FIRST_MS);
    await vi.waitFor(() => expect(kept).toBeNull());
    const sent = other.sockets.flatMap(({ sent }) =>
      sent.filter(({ kind }) => kind === "app.values.set"),
    );
    expect(sent).toMatchObject([
      { id: "retry", payload: { was: [], set: [] } },
      { payload: { was: [], set: mine } },
    ]);
    expect((await me.apply({ type: "readApp", ...on(me, appId) })).values).toEqual(mine);
  });

  it("#7032: an open saved page keeps saving after its bot and folder go", async () => {
    const values: PageValues = [["rent", "900"]];
    const { address, me, appId } = await savedPage(values);
    const other = await peer(address);
    const { botId } = await until(other.client, () => app(other, appId));
    const { session, frame } = open(other, appId, values);
    await vi.waitFor(() => expect(session.state.status).toBe("ready"));
    const shown = await me.apply({ type: "readBotDelete", botId });
    await me.apply({
      type: "deleteBot",
      botId,
      stamp: shown.stamp,
      deleteFiles: true,
      reviewed: reviewOf(shown),
      typed: shown.confirm.text,
    });
    await until(other.client, () => app(other, appId)?.botId === "");
    expect(session.values()).toEqual(values);
    const kept = [...values, ["food", "250"]];
    frame.receive({ kept });
    await vi.waitFor(() => expect(session.state.pending).toBe(0));
    expect((await me.apply({ type: "readApp", ...on(me, appId) })).values).toEqual(kept);
  });

  it("#7032: an offline undo survives a restart from the earlier stored edit", async () => {
    const values: PageValues = [["name", "Pear"]];
    const { me, address, appId } = await savedPage(values);
    let stored: string | null = null;
    const store = {
      read: () => stored,
      // Only the first edit reached the device's storage before it restarted.
      write: (next: string | null) => {
        stored ??= next;
      },
    };
    const first = open(me, appId, values, store);
    await vi.waitFor(() => expect(first.session.state.status).toBe("ready"));
    me.sockets.at(-1)!.socket.close();
    await vi.waitFor(() => expect(first.session.state.connected).toBe(false));
    first.frame.receive({ kept: [["name", "Plum"]] });
    const id = first.session.state.review!.id;
    first.frame.receive({ kept: values });
    expect(first.session.state.pending).toBe(1);
    me.clock.advance(RETRY_FIRST_MS);
    await vi.waitFor(() => expect(first.session.state.pending).toBe(0));
    const sent = me.sockets.flatMap(({ sent }) =>
      sent.filter(({ kind }) => kind === "app.values.set"),
    );
    expect(sent).toMatchObject([{ id, payload: { was: [], set: [] } }]);
    first.session.close();
    me.client.stop();
    const again = await peer(address);
    await until(again.client, () => app(again, appId));
    const reopened = open(again, appId, values, store);
    expect(reopened.session.values()).toEqual([["name", "Plum"]]);
    await vi.waitFor(() => expect(reopened.session.state.pending).toBe(0));
    expect((await again.apply({ type: "readApp", ...on(again, appId) })).values).toEqual(values);
  });

  function windows(appId: string) {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      get length() {
        return kept.size;
      },
      key: (i: number) => [...kept.keys()][i] ?? null,
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    });
    onTestFinished(() => void vi.unstubAllGlobals());
    async function tab({ client, apply }: Peer) {
      vi.resetModules();
      const { openApp } = await import("../../ui/src/apps/open-apps.ts");
      const bridge = {
        getState: () => client.state,
        subscribe: client.store.subscribe,
        invoke: apply,
      } as ClawtrateBridge;
      const opened = await openApp(bridge, client.state.connection.gatewayId!, appId, 1, false);
      onTestFinished(() => opened.stop());
      return opened.session;
    }
    return { kept, tab };
  }

  it.each(["first", "last", "last after restart", "gone"])(
    "#8163: a correction survives Discard when the other window's retry is %s",
    async (order) => {
      const apple: PageValues = [["fruit", "Apple"]];
      const plum: PageValues = [["fruit", "Plum"]];
      const pear: PageValues = [["fruit", "Pear"]];
      const { me, address, appId } = await savedPage(pear);
      const { kept, tab } = windows(appId);
      let delay = false;
      let delayed: Record<string, unknown> | undefined;
      const other = await peer(address, {
        withhold(frame) {
          if (!delay || delayed || frame.kind !== "app.values.set") return false;
          delayed = frame;
          return true;
        },
      });
      await until(other.client, () => app(other, appId));
      const first = await tab(other);
      await vi.waitFor(() => expect(first.state.status).toBe("ready"));
      const frame = first.open(() => {});
      frame.receive({ edited: true });
      await me.apply({
        type: "setAppValues",
        ...on(me, appId),
        writeId: "apple",
        was: pear,
        set: apple,
      });
      frame.receive({ kept: plum });
      await vi.waitFor(() => expect(first.state.review?.canRetry).toBe(true));
      frame.receive({ kept: apple });
      let second = await tab(me);
      await vi.waitFor(() => expect(second.state.unsaved).toBe(2));
      delay = true;
      first.retry();
      await vi.waitFor(() => expect(delayed).toBeDefined());
      const deliver = () => other.sockets.at(-1)!.socket.send(JSON.stringify(delayed));
      if (order === "gone") other.client.stop();
      await me.apply({
        type: "setAppValues",
        ...on(me, appId),
        writeId: "news",
        was: [],
        set: [["count", "1"]],
      });
      await vi.waitFor(() => expect(second.state.review?.id).toBe(delayed!.id));
      if (order === "first") {
        other.hold.when = ({ id }) => id === delayed!.id;
        deliver();
        await vi.waitFor(() => expect(other.hold.frames).toHaveLength(1));
      }
      second.discard();
      expect(second.state.review?.canRetry).toBe(false);
      if (order === "last after restart") {
        second.close();
        second = await tab(me);
      }
      await vi.waitFor(() => expect(second.state.review?.canRetry).toBe(true));
      expect(second.state.why).toBe("An earlier change was discarded. Check this one.");
      expect(second.state.review?.page?.before).toEqual([
        ...(order === "first" ? plum : apple),
        ["count", "1"],
      ]);
      second.retry();
      await vi.waitFor(() => expect(second.state.pending).toBe(0));
      if (order.startsWith("last")) deliver();
      if (order === "first") other.hold.frames.shift()!.deliver();
      if (order !== "gone") await vi.waitFor(() => expect(first.state.pending).toBe(0));
      expect((await me.apply({ type: "readApp", ...on(me, appId) })).values).toEqual([
        ...apple,
        ["count", "1"],
      ]);
      expect(kept.size).toBe(0);
    },
  );

  it.each([
    ["edit", "before"],
    ["edit", "after"],
    ["undo", "before"],
    ["undo", "after"],
    ["partial undo", "before"],
    ["partial undo", "after"],
    ["list undo", "before"],
    ["list undo", "after"],
    ["undo", "no other tab"],
  ])(
    "#7032: an offline %s survives reconnect (reply from another tab: %s)",
    async (action, order) => {
      const name = (text: string, count: string): PageValues =>
        action === "partial undo"
          ? [
              ["name", text],
              ["count", count],
            ]
          : [["name", text]];
      const list = action === "list undo";
      const { me, address, appId } = await savedPage(
        list ? [["ticks", "[false,false]"]] : name("Pear", "1"),
      );
      const changed: PageValues = list ? [["ticks", "[true,false]"]] : name("Plum", "2");
      const next: PageValues = list
        ? [["ticks", "[false,true]"]]
        : name(action === "edit" ? "Apple" : "Pear", "2");
      const { kept, tab } = windows(appId);
      const first = await tab(me);
      await vi.waitFor(() => expect(first.state.status).toBe("ready"));
      const frame = first.open(() => {});
      me.sockets.at(-1)!.socket.close();
      await vi.waitFor(() => expect(first.state.connected).toBe(false));
      frame.receive({ kept: changed });
      let answer: () => Promise<void>;
      if (order !== "no other tab") {
        const other = await peer(address);
        await until(other.client, () => app(other, appId));
        const plum = first.state.review!.id;
        other.hold.when = ({ t, id }) => t === "result" && id === plum;
        const second = await tab(other);
        await vi.waitFor(() => expect(other.hold.frames).toHaveLength(1));
        answer = async () => {
          other.hold.frames.shift()!.deliver();
          await vi.waitFor(() => expect(second.state.pending).toBe(0));
        };
      }
      if (list) frame.receive({ kept: [["ticks", "[true,true]"]] });
      frame.receive({ kept: next });
      if (order === "before") await answer!();
      me.clock.advance(RETRY_FIRST_MS);
      if (action === "edit")
        await vi.waitFor(() => expect(first.state.review?.canRetry).toBe(true));
      else await vi.waitFor(() => expect(first.state.pending).toBe(0));
      if (order === "after") await answer!();
      expect(first.values()).toEqual(next);
      if (action === "edit") {
        expect(first.state.review?.page).toEqual({ before: changed, values: next });
        expect([...kept.values()].map((raw) => JSON.parse(raw).change.values)).toEqual([next]);
      } else {
        expect((await me.apply({ type: "readApp", ...on(me, appId) })).values).toEqual(next);
        expect(kept.size).toBe(0);
      }
    },
  );

  it("#7032: deleting a note offline cannot hide a competing move of a card with the same id", async () => {
    const board = (column: string, note = true): PageValues => [
      ...["a", "b", "c"].map((key): [string, string] => [
        key,
        key === column ? '[{"id":1}]' : "[]",
      ]),
      ["notes", note ? '[{"id":1}]' : "[]"],
    ];
    const values = board("a");
    const { address, me, appId } = await savedPage(values);
    const other = await peer(address);
    await until(other.client, () => app(other, appId));
    const first = open(me, appId, values);
    const second = open(other, appId, values);
    await vi.waitFor(() => expect(second.session.state.status).toBe("ready"));
    other.sockets.at(-1)!.socket.close();
    await vi.waitFor(() => expect(second.session.state.connected).toBe(false));
    first.frame.receive({ kept: board("b") });
    await vi.waitFor(() => expect(first.session.state.pending).toBe(0));
    second.frame.receive({ kept: board("c") });
    second.frame.receive({ kept: board("c", false) });
    expect(second.session.state.pending).toBe(1);
    other.clock.advance(RETRY_FIRST_MS);
    await vi.waitFor(() => expect(second.session.state.review?.canRetry).toBe(true));
    expect(second.session.state.why).toBe(PAGE_CHANGED);
    expect(second.session.values()).toEqual(board("c", false));
    expect((await me.apply({ type: "readApp", ...on(me, appId) })).values).toEqual(board("b"));
  });

  it.each(["one key", "many keys"])(
    "#7032: both orders of the packing list survive with %s, including offline",
    async (kind) => {
      const list = (ten: boolean, one: boolean): PageValues => {
        const items = [...Array<boolean>(10).fill(ten), one];
        return kind === "one key"
          ? [["list", JSON.stringify(items)]]
          : items.map((item, i) => [String(i), String(item)]);
      };
      const values = list(false, false);
      const { address, me, appId } = await savedPage(values);
      const other = await peer(address);
      await until(other.client, ({ apps }) => apps);
      const first = open(me, appId, values);
      const second = open(other, appId, values);
      const both = async (expected: PageValues) =>
        vi.waitFor(() => {
          for (const { session } of [first, second]) {
            expect(session.state.pending).toBe(0);
            expect(session.values()).toEqual(expected);
          }
        });
      await vi.waitFor(() => expect(first.session.state.status).toBe("ready"));
      first.frame.receive({ editing: true });
      second.frame.receive({ kept: list(true, false) });
      await both(list(true, false));
      first.frame.receive({ kept: list(false, true) });
      first.frame.receive({ editing: false });
      await both(list(true, true));

      other.sockets.at(-1)!.socket.close();
      await vi.waitFor(() => expect(second.session.state.connected).toBe(false));
      second.frame.receive({ kept: list(false, true) });
      first.frame.receive({ kept: list(true, false) });
      await vi.waitFor(() => expect(first.session.state.pending).toBe(0));
      other.clock.advance(RETRY_FIRST_MS);
      await both(values);

      first.frame.receive({ editing: true });
      second.frame.receive({ kept: [...values, ["note", "home"]] });
      await vi.waitFor(() => expect(second.session.state.pending).toBe(0));
      first.frame.receive({ kept: [...values, ["note", "away"]] });
      first.frame.receive({ editing: false });
      await vi.waitFor(() => expect(first.session.state.review?.canRetry).toBe(true));
      expect(first.session.state.why).toContain("changed elsewhere");
      expect(first.session.values()).toEqual([...values, ["note", "away"]]);
      first.session.discard(first.session.state);
      await both([...values, ["note", "home"]]);
    },
  );

  it("#6634: a page saved as an app has what was set on it, and its file names the app", async () => {
    const { me, key, address } = await setUp();
    await me.apply({ type: "openSession", key });
    const file = await until(me.client, ({ transcripts }) =>
      transcripts[key]?.items.flatMap((item) => (item.files ?? []) as ChatFile[]).at(0),
    );
    expect(file.app).toBeUndefined();
    const other = await peer(address);
    await other.apply({ type: "openSession", key });
    const pageFile = (client: Peer["client"]) =>
      client.state.transcripts[key]?.items
        .flatMap((item) => item.files ?? [])
        .find((each) => each.artifactId === file.artifactId);
    await vi.waitFor(() => expect(pageFile(other.client)).toEqual(file));
    const { appId } = await me.apply({
      ...{ type: "savePageAsApp", key, artifactId: file.artifactId!, stamp: stamp(me.client) },
      values: [["rent", "900"]],
    });
    expect(app(me, appId)).toMatchObject({ saved: true, taskId: key });
    await until(me.client, ({ transcripts }) =>
      transcripts[key]?.items.some((item) => item.files?.some((each) => each.app === appId)),
    );
    await vi.waitFor(() => expect(pageFile(other.client)?.app).toBe(appId));
    const values = async () => (await me.apply({ type: "readApp", ...on(me, appId) })).values;
    expect(await values()).toEqual([["rent", "900"]]);
    expect(
      await me.apply({
        type: "setAppValues",
        ...on(me, appId),
        writeId: "values-1",
        was: [["rent", "900"]],
        set: [["rent", "950"]],
      }),
    ).toEqual({ outcome: "taken" });
    expect(await values()).toEqual([["rent", "950"]]);
    await me.apply({ type: "removeApp", ...on(me, appId) });
    const [deleted] = await me.apply({ type: "listRemovedApps", stamp: stamp(me.client) });
    await me.apply({ type: "purgeApp", ...on(me, appId), removedAt: deleted!.removedAt });
    await vi.waitFor(() => expect(pageFile(other.client)).toEqual(file));
  });

  it("#6634: what one device logs is on the other, and a set changed on both waits for the person", async () => {
    const { me, address, appId } = await setUp();
    const other = await peer(address);
    await until(other.client, ({ apps }) => apps);
    const [mac, phone] = [open(me, appId), open(other, appId)];
    mac.say({ op: "add", collection: "sets", values: { lift: "Squat", reps: 5 } });
    await vi.waitFor(() => expect(phone.reps()).toEqual([5]));
    expect(mac.reps()).toEqual([5]);

    // The phone changes the set the Mac has changed, before it hears of it.
    other.hold.when = ({ t }) => t === "shell";
    const [id] = mac.ids();
    mac.say({ op: "update", id, set: { reps: 6 } });
    await vi.waitFor(() => expect(mac.replies).toHaveLength(2));
    phone.say({ op: "update", id, set: { reps: 7 } });
    await vi.waitFor(() => expect(phone.session.state.unsaved).toBe(1));
    expect(phone.session.state.why).toEqual(expect.any(String));
    expect(phone.reps()).toEqual([6]);
    other.hold.when = null;
    for (const { deliver } of other.hold.frames.splice(0)) deliver();
    // Delivering the change starts a fresh read. Try again waits for the comparison it shows.
    await vi.waitFor(() => {
      expect(app(other, appId)?.changed).toBe(2);
      expect(phone.session.state.review).toMatchObject({
        canRetry: true,
        items: [{ now: { values: { reps: 6 } }, op: { set: { reps: 7 } } }],
      });
    });
    phone.session.retry(phone.session.state);
    await vi.waitFor(() => expect(mac.reps()).toEqual([7]));
    await vi.waitFor(() => expect(phone.session.state.unsaved).toBe(0));
  });
});
