// F-560 and F-590 on the iPhone, through what a person does: open a task's chat, read it, leave,
// a quiet line arrives, Home. After a reply read on the phone, a skill note the gateway marks and
// an update line this device followed are quiet, as on the desktop: no unread dot, and not the
// bot's preview. The client is the phone's own, read-only, against fake gateways that write rows
// as development gateways do (packages/core/test/quiet-gateway.ts). The chat's open and leave
// are its `openSession` and `closeSession`, so its history comes and goes as on the phone, and
// the phone's reads are its own hook (`usePhoneReads`), run here without a native runtime.

import type { ClawtrateClient, Task } from "@clawtrate/core";
import type * as ReactModule from "react";
import { describe, expect, it, vi } from "vitest";
import { sleep, until } from "../../../packages/core/test/fake-gateway.ts";
import {
  followedRun,
  NOTE_LISTED,
  NOTE_TEXT,
  note,
  phoneClient,
  phoneStorage,
  QuietGateway,
  reply,
  T,
  UPDATE_TEXT,
  updateNotice,
  URL_A,
  URL_B,
} from "../../../packages/core/test/quiet-gateway.ts";
import { INTERACTIVE_SCOPES } from "@clawtrate/core";
import { tokenKey } from "../../../packages/core/test/fake-gateway.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
import { homeModel, taskRows, unreadSeenOnPhone } from "../src/lists.ts";
import {
  createReadsForget,
  hasRead,
  MAX_READ_GATEWAYS,
  READS_KEY,
  readsOn,
  readTask,
  usePhoneReads,
  type Reads,
  type ReadsForget,
  type ReadsStore,
} from "../src/reads.ts";

// A hook's state cells and effects, run as React runs them: render, then effects, again until
// nothing changes.
const hooks = vi.hoisted(() => ({
  cells: [] as unknown[],
  cursor: 0,
  changed: false,
  effects: [] as Array<() => void>,
}));
vi.mock("react", async (load) => ({
  ...(await load<typeof ReactModule>()),
  useState: (initial: unknown) => {
    const at = hooks.cursor++;
    if (!(at in hooks.cells))
      hooks.cells[at] = typeof initial === "function" ? (initial as () => unknown)() : initial;
    const set = (next: unknown) => {
      const value =
        typeof next === "function" ? (next as (was: unknown) => unknown)(hooks.cells[at]) : next;
      if (!Object.is(value, hooks.cells[at])) {
        hooks.cells[at] = value;
        hooks.changed = true;
      }
    };
    return [hooks.cells[at], set];
  },
  useCallback: (fn: unknown) => fn,
  useEffect: (effect: () => void) => {
    hooks.effects.push(effect);
  },
}));

const NOW = T + 120_000;
const KEY = "agent:pip:trail";
const MAIN = "agent:pip:main";
const REPLY = "The trail is open.";

/** The phone: its client, its settings, and the screens its state draws. */
function phone(client: ClawtrateClient, store: ReadsStore, forgets?: ReadsForget) {
  hooks.cells = [];
  const render = () => {
    let out: ReturnType<typeof usePhoneReads>;
    let rounds = 0;
    do {
      hooks.changed = false;
      hooks.cursor = 0;
      hooks.effects = [];
      out = usePhoneReads(client.state, store, forgets);
      for (const effect of hooks.effects) effect();
    } while (hooks.changed && (rounds += 1) < 10);
    return out;
  };
  const task = (key: string) =>
    Object.values(client.state.tasksByBot)
      .flat()
      .find((each) => each.key === key)!;
  return {
    /** Home's row for the bot, and the bot's task list's row for the task. */
    home(key = KEY) {
      const { seen } = render();
      const bot = homeModel(client.state, seen, NOW).rows[0]!;
      const [row] = taskRows([task(key)], seen, NOW, true, unreadSeenOnPhone(client.state, seen));
      return { botUnread: bot.unread, preview: bot.preview, taskUnread: row!.unread };
    },
    /** The chat opens, its history loads, and what it shows has been read (`Chat.tsx`). */
    async open(key = KEY) {
      client.openSession(key);
      await until(() => client.state.transcripts[key]?.status === "ready");
      render().onRead(task(key));
      render();
    },
    /** The chat is left: its history goes (`closeSession`). */
    leave(key = KEY) {
      client.closeSession(key);
      render();
    },
  };
}

/** The phone's settings, as a map. */
function settings(): ReadsStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: (key) => data.get(key) ?? null,
    set: (key, value) => void data.set(key, value),
  };
}

/** A phone's client on `gateway`, as `runtime.ts` makes it, with the settings it keeps its reads in. */
async function onPhone(
  gateway: QuietGateway,
  options: Parameters<typeof phoneClient>[1] & { store?: ReturnType<typeof settings> } = {},
) {
  const { store = settings(), ...rest } = options;
  const readQuietTail = (id: string, key: string) => hasRead(store, id, key);
  return {
    ...(await phoneClient(gateway, { ...rest, client: { ...rest.client, readQuietTail } })),
    store,
  };
}

/** A gateway with Pip's task, which ends with a reply the gateway calls unread. */
function replied(identity = "gw-a", key = KEY, extra: Record<string, unknown> = {}) {
  const gateway = new QuietGateway(identity);
  gateway.task(key, extra);
  gateway.write(key, reply(REPLY, T + 2_000));
  return gateway;
}

/** The note the gateway writes after a review, and the next event, which reads the list again. */
async function noteArrives(gateway: QuietGateway, client: ClawtrateClient, key = KEY) {
  gateway.write(key, note(T + 40_000));
  gateway.relist();
  await until(
    () => client.state.tasksByBot.pip?.some((each) => each.preview === NOTE_LISTED) === true,
  );
}

describe("the iPhone's Home after a quiet line", () => {
  it("F-560: open the chat, read the reply, leave; the gateway's note arrives: Home shows no dot and the reply as the bot's preview", async () => {
    const gateway = replied();
    const { client, store } = await onPhone(gateway);
    const iphone = phone(client, store);
    expect(iphone.home()).toEqual({ botUnread: true, preview: REPLY, taskUnread: true });
    await iphone.open();
    iphone.leave();
    expect(client.state.transcripts[KEY]).toBeUndefined();
    await noteArrives(gateway, client);
    await until(() => client.state.quietTails?.[KEY]?.end != null);
    expect(iphone.home()).toEqual({ botUnread: false, preview: REPLY, taskUnread: false });
    client.stop();
  });

  it("F-560: the same when the chat is opened after the note and left, with no other event", async () => {
    const gateway = replied();
    const { client, store } = await onPhone(gateway);
    const iphone = phone(client, store);
    await noteArrives(gateway, client);
    expect(iphone.home()).toEqual({ botUnread: true, preview: NOTE_LISTED, taskUnread: true });
    await iphone.open();
    expect(iphone.home()).toEqual({ botUnread: false, preview: REPLY, taskUnread: false });
    iphone.leave();
    await until(() => client.state.quietTails?.[KEY]?.end != null);
    expect(iphone.home()).toEqual({ botUnread: false, preview: REPLY, taskUnread: false });
    client.stop();
  });

  it("F-560: the same when the note came while the app was closed, after a cold launch", async () => {
    const gateway = replied();
    const store = settings();
    const storage = phoneStorage();
    const first = await onPhone(gateway, { storage, store });
    const before = phone(first.client, store);
    await before.open();
    before.leave();
    first.client.stop();
    // The read is kept on the phone, under the gateway's identity.
    expect(Object.keys(JSON.parse(store.data.get(READS_KEY)!))).toEqual(["gw-a"]);
    gateway.write(KEY, note(T + 40_000));
    const { client } = await onPhone(gateway, { storage, store });
    const after = phone(client, store);
    await until(() => client.state.quietTails?.[KEY]?.end != null);
    expect(after.home()).toEqual({ botUnread: false, preview: REPLY, taskUnread: false });
    // The time passed to is kept as a read too, so the next launch needs no read for unread.
    expect(JSON.parse(store.data.get(READS_KEY)!)["gw-a"].seen[KEY]).toBe(T + 40_005);
    client.stop();
  });

  it("F-560: a newer reply whose preview reads as the note, or a change with no preview, is unread until a read after it shows otherwise", async () => {
    const gateway = replied();
    const { client, store } = await onPhone(gateway);
    const iphone = phone(client, store);
    await iphone.open();
    iphone.leave();
    await noteArrives(gateway, client);
    await until(() => client.state.quietTails?.[KEY]?.end != null);
    expect(iphone.home().botUnread).toBe(false);
    // The bot sends the note's very words as its reply. While the read of the task's last rows for
    // the moved row is on its way, what was read for the note's row says nothing of it: unread.
    let release = () => {};
    gateway.holdTails = new Promise((resolve) => (release = resolve));
    gateway.write(KEY, { ...reply(NOTE_TEXT, T + 60_000) });
    gateway.relist();
    await until(() => gateway.tailReads() === 2);
    expect(iphone.home()).toEqual({ botUnread: true, preview: NOTE_LISTED, taskUnread: true });
    // Read after the list moved, the reply is what came last: still unread.
    release();
    gateway.holdTails = null;
    await until(() => client.state.quietTails?.[KEY]?.updatedAt === T + 60_005);
    expect(iphone.home()).toEqual({ botUnread: true, preview: NOTE_LISTED, taskUnread: true });
    // A change of the row that brings no preview moves its time and keeps the note's words: unread
    // while nothing read after it says otherwise.
    const changed = replied("gw-c");
    const second = await onPhone(changed);
    const other = phone(second.client, second.store);
    await other.open();
    other.leave();
    await noteArrives(changed, second.client);
    await until(() => second.client.state.quietTails?.[KEY]?.end != null);
    let answer = () => {};
    changed.holdTails = new Promise((resolve) => (answer = resolve));
    changed.fake.emit("sessions.changed", {
      sessionKey: KEY,
      updatedAt: T + 70_000,
      status: "failed",
    });
    await until(() => second.client.state.tasksByBot.pip?.[0]?.updatedAt === T + 70_000);
    expect(other.home()).toMatchObject({ botUnread: true, taskUnread: true });
    // A run that failed is news though it wrote no row: still unread once the read shows the note.
    answer();
    changed.holdTails = null;
    await until(() => second.client.state.quietTails?.[KEY]?.updatedAt === T + 70_000);
    expect(second.client.state.quietTails?.[KEY]?.end).not.toBeNull();
    expect(other.home()).toMatchObject({ botUnread: true, taskUnread: true });
    client.stop();
    second.client.stop();
  });

  it("F-560: a read on one gateway never counts on another whose task has the same key; back on the first, it still does", async () => {
    const a = replied("gw-a");
    const b = new QuietGateway("gw-b");
    b.task(KEY);
    // On B, an unread reply older than the phone's read on A, then B's own note after that read.
    b.write(KEY, reply("A reply on B.", T + 1_000));
    b.write(KEY, note(T + 40_000));
    const { client, store } = await onPhone(a, { b });
    const iphone = phone(client, store);
    await iphone.open();
    iphone.leave();
    await client.connect({ url: URL_B });
    await until(
      () =>
        client.state.connection.gatewayId === "gw-b" && client.state.discovery.status === "ready",
    );
    expect(iphone.home()).toMatchObject({ botUnread: true, taskUnread: true });
    // Never read on B: its last rows aren't asked for.
    await sleep(300);
    expect(b.tailReads()).toBe(0);
    expect(iphone.home()).toEqual({ botUnread: true, preview: NOTE_LISTED, taskUnread: true });
    await client.connect({ url: URL_A });
    await until(
      () =>
        client.state.connection.gatewayId === "gw-a" && client.state.discovery.status === "ready",
    );
    expect(iphone.home()).toEqual({ botUnread: false, preview: REPLY, taskUnread: false });
    client.stop();
  });

  it("F-590: an update line is quiet only for an update this device followed; the phone follows none of its own", async () => {
    const run = (storage: ReturnType<typeof phoneStorage>) => async () => {
      const gateway = replied("gw-a", MAIN, { isMain: true });
      const { client, store } = await onPhone(gateway, { storage });
      const iphone = phone(client, store);
      await iphone.open(MAIN);
      iphone.leave(MAIN);
      gateway.write(MAIN, updateNotice(T + 50_100));
      gateway.relist();
      await until(() => client.state.tasksByBot.pip?.[0]?.preview === UPDATE_TEXT);
      await sleep(300);
      const shown = iphone.home(MAIN);
      client.stop();
      return shown;
    };
    expect(await run(phoneStorage())()).toEqual({
      botUnread: true,
      preview: UPDATE_TEXT,
      taskUnread: true,
    });
    // This device's record of the run, as a press on this device would have kept it.
    const followed = phoneStorage({
      "clawtrate.openclaw-updated": followedRun("gw-a", T + 50_000),
    });
    expect(await run(followed)()).toEqual({ botUnread: false, preview: REPLY, taskUnread: false });
  });

  it("F-560: a note whose read fails stays as the gateway lists it, and isn't read again on that connection", async () => {
    const gateway = replied();
    gateway.failTails = true;
    const { client, store } = await onPhone(gateway);
    const iphone = phone(client, store);
    await iphone.open();
    iphone.leave();
    await noteArrives(gateway, client);
    await until(() => client.state.quietTails?.[KEY] !== undefined);
    expect(iphone.home()).toEqual({ botUnread: true, preview: NOTE_LISTED, taskUnread: true });
    gateway.relist();
    await sleep(300);
    expect(gateway.tailReads()).toBe(1);
    client.stop();
  });

  it("F-560: a note the bot's skill changes don't show, or whose list is refused, is unread, as the open chat shows it a message", async () => {
    for (const skillChanges of [[], "refused" as const]) {
      const gateway = replied();
      gateway.skillChanges = skillChanges;
      const { client, store } = await onPhone(gateway);
      const iphone = phone(client, store);
      await iphone.open();
      iphone.leave();
      await noteArrives(gateway, client);
      await until(() => client.state.quietTails?.[KEY] !== undefined);
      expect(gateway.fake.calls("skills.workshop.changes")).toEqual([
        { agentId: "pip", limit: 500 },
      ]);
      expect(iphone.home()).toEqual({ botUnread: true, preview: NOTE_LISTED, taskUnread: true });
      await iphone.open();
      expect(client.state.transcripts[KEY]!.items.at(-1)!.skillNote).toBeUndefined();
      client.stop();
    }
  });

  it("F-560: a note whose list doesn't answer in time is unread", async () => {
    const gateway = replied();
    gateway.skillChanges = "slow";
    const { client, store } = await onPhone(gateway);
    const iphone = phone(client, store);
    await iphone.open();
    iphone.leave();
    await noteArrives(gateway, client);
    await until(() => client.state.quietTails?.[KEY] !== undefined);
    expect(iphone.home()).toEqual({ botUnread: true, preview: NOTE_LISTED, taskUnread: true });
    client.stop();
    // It waits out the list's two seconds.
  }, 15_000);

  it("F-560: an ordinary reply after the note, a note the gateway doesn't mark, and a reply not read before the note are unread", async () => {
    const gateway = replied();
    const { client, store } = await onPhone(gateway);
    const iphone = phone(client, store);
    await iphone.open();
    iphone.leave();
    await noteArrives(gateway, client);
    gateway.write(KEY, reply("Rain at noon.", T + 60_000));
    gateway.relist();
    await until(() => client.state.tasksByBot.pip?.[0]?.preview === "Rain at noon.");
    expect(iphone.home()).toEqual({ botUnread: true, preview: "Rain at noon.", taskUnread: true });
    client.stop();
    // A note on OpenClaw 2026.10.6, which doesn't mark it and whose form a bot's message can copy:
    // still to read.
    const unmarked = new QuietGateway("gw-u", "2026.10.6");
    unmarked.task(KEY);
    unmarked.write(KEY, reply(REPLY, T + 2_000));
    const second = await onPhone(unmarked);
    const other = phone(second.client, second.store);
    await other.open();
    other.leave();
    unmarked.write(KEY, note(T + 40_000, false));
    unmarked.relist();
    await until(() => second.client.state.quietTails?.[KEY] !== undefined);
    expect(other.home()).toEqual({ botUnread: true, preview: NOTE_LISTED, taskUnread: true });
    second.client.stop();
    // Read on the phone before a second reply, which the note follows: that reply is still to read,
    // and it is the preview.
    const later = replied("gw-r");
    const third = await onPhone(later);
    const before = phone(third.client, third.store);
    await before.open();
    before.leave();
    later.write(KEY, reply("Rain at noon.", T + 20_000));
    later.write(KEY, note(T + 40_000));
    later.relist();
    await until(() => third.client.state.quietTails?.[KEY]?.end != null);
    expect(before.home()).toEqual({ botUnread: true, preview: "Rain at noon.", taskUnread: true });
    third.client.stop();
  });
});

describe("the phone's reads while its connection writes", () => {
  it("keeps no read and asks for no quiet line's tail, and what it read before stays for when it reads again", async () => {
    const gateway = replied();
    const store = settings();
    const before = await onPhone(gateway, { store });
    const reading = phone(before.client, store);
    await reading.open();
    reading.leave();
    before.client.stop();
    const kept = store.data.get(READS_KEY);
    expect(JSON.parse(kept!)["gw-a"].seen[KEY]).toBeTypeOf("number");

    const held = [...INTERACTIVE_SCOPES];
    const record = { token: "device-token", grantedScopes: held, heldScopes: held };
    const storage = phoneStorage({ [tokenKey(URL_A)]: JSON.stringify(record) });
    const { client } = await onPhone(gateway, {
      store,
      storage,
      client: { ...PHONE_CLIENT, readOnly: false },
    });
    expect(client.state.connection.canWrite).toBe(true);
    const writing = phone(client, store);
    await writing.open();
    writing.leave();
    await noteArrives(gateway, client);
    writing.home();
    await sleep(200);
    expect(gateway.tailReads()).toBe(0);
    expect(store.data.get(READS_KEY)).toBe(kept);
    client.stop();
  });
});

describe("the phone's reads, by gateway", () => {
  it("#1200: forgetting a gateway lets go of what this phone read there, kept and shown, and of no other gateway's", async () => {
    const a = replied("gw-a");
    const b = replied("gw-b");
    const { client, store } = await onPhone(a, { b });
    const forgets = createReadsForget(store);
    const iphone = phone(client, store, forgets);
    await iphone.open();
    iphone.leave();
    await client.connect({ url: URL_B });
    await until(
      () =>
        client.state.connection.gatewayId === "gw-b" && client.state.discovery.status === "ready",
    );
    await iphone.open();
    iphone.leave();
    expect(iphone.home()).toMatchObject({ botUnread: false, taskUnread: false });
    const kept = () => Object.keys(JSON.parse(store.data.get(READS_KEY)!)).sort();
    expect(kept()).toEqual(["gw-a", "gw-b"]);
    forgets.forget("gw-b");
    // Gone from the phone's settings, and from what the lists show: B's reply is unread again.
    expect(kept()).toEqual(["gw-a"]);
    expect(iphone.home()).toMatchObject({ botUnread: true, taskUnread: true });
    expect(kept()).toEqual(["gw-a"]);
    await client.connect({ url: URL_A });
    await until(
      () =>
        client.state.connection.gatewayId === "gw-a" && client.state.discovery.status === "ready",
    );
    expect(iphone.home()).toEqual({ botUnread: false, preview: REPLY, taskUnread: false });
    client.stop();
  });

  it("keeps the gateways read on last, a read that adds nothing included, and what the lists reach doesn't count as one", () => {
    const task = { key: KEY, updatedAt: T } as Task;
    let reads: Reads = {};
    ["gw-a", "gw-b", "gw-c", "gw-d"].forEach((id, index) => {
      reads = readTask(reads, id, task, index + 1);
    });
    expect(Object.keys(reads)).toHaveLength(MAX_READ_GATEWAYS);
    // Read again on the first, with nothing new, then on a fifth: the second goes.
    reads = readTask(reads, "gw-a", task, 5);
    reads = readTask(reads, "gw-e", task, 6);
    expect(Object.keys(reads).sort()).toEqual(["gw-a", "gw-c", "gw-d", "gw-e"]);
    expect(readsOn(reads, "gw-a")).toEqual({ [KEY]: T });
    // Nothing is kept for a gateway that isn't named.
    expect(readTask(reads, null, task, 7)).toBe(reads);
  });
});
