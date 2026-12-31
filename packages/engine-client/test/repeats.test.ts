// A press cut off by a lost connection and sent again on the next one, against a real engine with a
// second device: a choice made there meanwhile stays (#8480).
import { join } from "node:path";
import type { BridgeCommand } from "@clawtrate/core";
import { expect, it } from "vitest";
import { CHANGED_ELSEWHERE } from "../../engine/src/changed-since.ts";
import { openRecord } from "../../engine/src/record.ts";
import { OutcomeUnknownError } from "../src/index.ts";
import { bot, connected, engine, peer, stamp, until, type Peer } from "./engine.ts";
import { row, team } from "./team.ts";

type Frame = Record<string, unknown>;
const go = <T extends BridgeCommand["type"]>(me: Peer, command: { type: T } & Frame) =>
  me.apply({ ...command, stamp: stamp(me.client) } as unknown as Extract<
    BridgeCommand,
    { type: T }
  >);
const ended = (press: Promise<unknown>) =>
  press.then(
    () => "done",
    (error: unknown) => (error instanceof OutcomeUnknownError ? "unknown" : String(error)),
  );

/** The phone and the Mac on one engine. `lost` keeps the phone's commands from ever reaching it. */
async function both(address: string, older = false) {
  const is = { lost: false };
  const phone = await peer(address, {
    withhold: (frame) => is.lost && frame.t === "command",
    reshape(frame) {
      if (older && frame.t === "welcome") delete frame.repeatsSince;
    },
  });
  const mac = await peer(address);
  await connected(phone.client);
  await connected(mac.client);
  const sent = (kind?: string) =>
    phone.sockets
      .flatMap((socket) => socket.sent)
      .filter((frame) => frame.t === "command" && (kind === undefined || frame.kind === kind));
  /** The phone presses and locks, the Mac does `meanwhile`, and the phone wakes. */
  const cutOff = async <T>(press: () => Promise<T>, meanwhile: () => Promise<unknown>) => {
    is.lost = true;
    const before = sent().length;
    const pressed = press();
    pressed.catch(() => {});
    await expect.poll(() => sent().length).toBeGreaterThan(before);
    phone.client.pause();
    await meanwhile();
    is.lost = false;
    phone.client.retry();
    return pressed;
  };
  return { phone, mac, sent, cutOff };
}

async function withBot(older?: boolean) {
  const { address } = await engine([[{ type: "say", pieces: ["Here is your plan."] }]]);
  const two = await both(address, older);
  const ada = await bot(two.mac);
  await until(two.phone.client, () => two.phone.client.bot(ada));
  const asks = (who: Peer, permissions: "ask" | "full") =>
    go(who, { type: "setBotPermissions", botId: ada, permissions });
  const permissions = () => two.mac.client.bot(ada)?.permissions;
  return { ...two, ada, asks, permissions };
}

const nothing = async () => {};

it("#8480: a press lost with the signal goes through once when nobody chose since", async () => {
  const { phone, sent, cutOff, asks, permissions, mac, ada } = await withBot();
  expect(await ended(cutOff(() => asks(phone, "full"), nothing))).toBe("done");
  await until(mac.client, () => permissions() === "full");
  const [first, again, ...more] = sent("bot.update") as [Frame, Frame];
  expect(more).toEqual([]);
  // The first is as an engine from before takes it.
  expect(Object.keys(first)).toEqual(["t", "id", "kind", "payload"]);
  expect(again).toEqual({ ...first, since: expect.any(Number) });
  expect(mac.client.bot(ada)?.permissions).toBe("full");
});

it("#8480: a press whose answer was lost counts once, is done, and leaves what was chosen after it", async () => {
  const { phone, mac, asks, permissions } = await withBot();
  phone.cut.after = ({ kind }) => kind === "bot.update";
  const pressed = ended(asks(phone, "full"));
  await until(mac.client, () => permissions() === "full");
  phone.client.pause();
  await asks(mac, "ask");
  phone.client.retry();
  expect(await pressed).toBe("done");
  expect(permissions()).toBe("ask");
});

it("#8480: Ask before changes chosen on the Mac stays, and the phone says it was changed elsewhere", async () => {
  const { phone, mac, cutOff, asks, permissions } = await withBot();
  const press = cutOff(
    () => asks(phone, "full"),
    async () => {
      await asks(mac, "full");
      await asks(mac, "ask");
    },
  );
  await expect(press).rejects.toThrow(CHANGED_ELSEWHERE);
  expect(permissions()).toBe("ask");
});

it("#8519: folders a bot may write in, chosen on the Mac, stay when an older choice arrives late", async () => {
  const { phone, mac, ada, cutOff } = await withBot();
  const writes = (who: Peer, ...writeOnly: string[]) =>
    go(who, { type: "setBotRules", botId: ada, rules: { deny: [], writeOnly } });
  const press = cutOff(
    () => writes(phone, "drafts", "notes"),
    () => writes(mac, "drafts"),
  );
  await expect(press).rejects.toThrow(CHANGED_ELSEWHERE);
  expect(mac.client.bot(ada)?.rules?.writeOnly).toEqual(["drafts"]);
  expect(await ended(cutOff(() => writes(phone, "notes"), nothing))).toBe("done");
  await until(mac.client, () => mac.client.bot(ada)?.rules?.writeOnly?.[0] === "notes");
});

it("#8480: another setting changed on the Mac doesn't hold up the press", async () => {
  const { phone, mac, ada, cutOff, asks, permissions } = await withBot();
  const press = cutOff(
    () => asks(phone, "full"),
    () => go(mac, { type: "setBotRunLimit", botId: ada, runsADay: 5 }),
  );
  expect(await ended(press)).toBe("done");
  await until(mac.client, () => permissions() === "full");
  expect(mac.client.bot(ada)?.runsADay).toBe(5);
});

it("#8480: of two presses in a row before the signal went, the last one counts", async () => {
  const { phone, mac, ada, cutOff } = await withBot();
  const { key } = await go(mac, { type: "newTask", botId: ada, label: "Trip" });
  await until(phone.client, (state) => row(state, key));
  const pin = (who: Peer, pinned: boolean) => go(who, { type: "pinTask", key, pinned });
  const twice = (meanwhile: () => Promise<unknown>) =>
    cutOff(() => Promise.all([pin(phone, true), pin(phone, false)].map(ended)), meanwhile);
  expect(await twice(nothing)).toEqual(["done", "done"]);
  await until(mac.client, (state) => row(state, key)?.pinned !== true);
  // Pinned on the Mac meanwhile: the first asks for what is there, the last would undo it.
  expect(await twice(() => pin(mac, true))).toEqual([
    "done",
    `EngineRefusal: ${CHANGED_ELSEWHERE}`,
  ]);
  expect(row(mac.client.state, key)?.pinned).toBe(true);
});

it("#8480: a routine paused on the Mac stays paused, and an edit there doesn't hold up a Resume", async () => {
  const { phone, mac, ada, cutOff } = await withBot();
  const listedOn = (who: Peer) => who.client.state.connection.hello;
  const made = await go(mac, {
    type: "createRoutine",
    listedOn: listedOn(mac),
    input: {
      ...{ botId: ada, name: "Post", text: "Post the news.", enabled: true },
      ...{ target: "isolated", delivery: "none" },
      schedule: {
        ...{ kind: "cron", expr: "0 9 * * *", tz: "UTC" },
        ...{ at: null, everyMs: null, anchorMs: null },
      },
    },
  });
  if (made.status !== "saved") throw new Error(made.status);
  const { id } = made.routine;
  const on = (who: Peer) => who.client.state.routines.routines.find((each) => each.id === id);
  const set = (who: Peer, enabled: boolean) =>
    go(who, { type: "setRoutineEnabled", id, enabled, listedOn: listedOn(who) });
  await set(mac, false);
  await until(phone.client, () => on(phone)?.enabled === false);
  const said = await cutOff(
    () => set(phone, true),
    async () => {
      await set(mac, true);
      await set(mac, false);
    },
  );
  expect(said).toEqual({ status: "refused", error: CHANGED_ELSEWHERE });
  expect(on(mac)?.enabled).toBe(false);
  await until(phone.client, () => on(phone)?.enabled === false);
  const resumed = await cutOff(
    () => set(phone, true),
    () => mac.client.command("checkin.update", { checkInId: id, name: "Post it" }),
  );
  expect(resumed).toMatchObject({ status: "saved", routine: { name: "Post it", enabled: true } });
});

it("#8480: a chat used on the Mac since isn't settled, and one reopened there stays open", async () => {
  const { phone, mac, ada, cutOff } = await withBot();
  const { key } = await go(mac, { type: "newTask", botId: ada, label: "Trip" });
  await until(phone.client, (state) => row(state, key));
  const settle = (who: Peer) => go(who, { type: "archiveTask", key, stop: false });
  const reopened = cutOff(
    () => settle(phone),
    async () => {
      await settle(mac);
      await go(mac, { type: "restoreTask", key });
    },
  );
  await expect(reopened).rejects.toThrow(CHANGED_ELSEWHERE);
  const used = cutOff(
    () => settle(phone),
    async () => {
      await mac.apply({ type: "openSession", key });
      const text = "Plan my trip to Lisbon";
      await mac.apply({ type: "sendMessage", key, text, mode: "auto", attachmentIds: [] });
      await until(mac.client, (state) => state.transcripts[key]?.runs[0]?.state === "completed");
    },
  );
  await expect(used).rejects.toThrow("This chat has new messages.");
  expect(row(mac.client.state, key)).toBeDefined();
  expect(await ended(cutOff(() => settle(phone), nothing))).toBe("done");
  await until(mac.client, (state) => row(state, key) === undefined);
});

it("#8480: a role chosen on the Mac stays, and the phone says it was changed elsewhere", async () => {
  const { address } = await team(true, "member", undefined, true);
  const { phone, mac, cutOff } = await both(address);
  const set = (who: Peer, role: string) =>
    go(who, { type: "setPersonRole", personId: "sam", role });
  const role = async () => {
    const read = await go(mac, { type: "listPeople" });
    return read.kind === "listed" && read.people.find((each) => each.id === "sam")?.role;
  };
  const said = await cutOff(
    () => set(phone, "manager"),
    async () => {
      await set(mac, "manager");
      await set(mac, "member");
    },
  );
  expect(said).toEqual({ kind: "refused", reason: CHANGED_ELSEWHERE });
  expect(await role()).toBe("member");
  expect(await cutOff(() => set(phone, "manager"), nothing)).toEqual({ kind: "done" });
  expect(await role()).toBe("manager");
});

it("#8480: an engine from before is never sent such a press again, and the phone says it isn't known", async () => {
  const { phone, mac, ada, sent, cutOff, asks, permissions } = await withBot(true);
  expect(await ended(cutOff(() => asks(phone, "full"), nothing))).toBe("unknown");
  expect(sent("bot.update")).toHaveLength(1);
  expect(permissions()).toBe("ask");
  // One that says what the person saw still goes again: that engine compares it itself.
  const effort = () =>
    go(phone, { type: "setBotEffort", botId: ada, effort: "high", shownEffort: null });
  expect(await ended(cutOff(effort, nothing))).toBe("done");
  expect(sent("bot.update").at(-1)).not.toHaveProperty("since");
  await until(mac.client, () => mac.client.bot(ada)?.effort === "high");
});

/** An engine with one of each thing that is set, and for each the press and the way back from it. */
async function everything() {
  const first = await engine([]);
  const maker = await peer(first.address);
  const [ada, otto] = [await bot(maker), await bot(maker, "Otto")];
  const make = async (kind: string, payload: Frame) =>
    (await maker.client.command(kind, payload)).made[0]!;
  const taskId = await make("task.create", { botId: ada });
  const settled = await make("task.create", { botId: ada });
  await maker.client.command("task.archive", { taskId: settled });
  const members = [
    { botId: ada, role: "Writes it" },
    { botId: otto, role: "Checks it" },
  ];
  const teamId = await make("botTeam.create", {
    ...{ name: "News", goal: "Post the news", example: "", leadBotId: ada, members },
  });
  const work = await make("subscription.add", { agent: "codex", name: "Work" });
  maker.client.stop();
  await first.close();
  // A bot's tools make an app: no client can.
  const record = openRecord(join(first.home, "record.sqlite"));
  const app = (name: string) => {
    const { receipt } = record.commit({
      ...{ id: `make-${name}`, kind: "app.make", at: Date.now() },
      payload: {
        ...{ botId: ada, taskId, name, icon: "dumbbell", tint: "green" },
        ...{ collections: [], kind: "html", source: "<p>Lifts</p>" },
      },
    });
    expect(receipt.error).toBeNull();
    return receipt.made[0]!;
  };
  const [appId, gone] = [app("Lifts"), app("Runs")];
  record.close();
  const { address } = await engine([], { home: first.home });
  const two = await both(address);
  await until(two.phone.client, () => two.phone.client.bot(ada));
  const look = { icon: "dumbbell", tint: "green" };
  type Set = readonly [kind: string, payload: Frame];
  const update = (press: Frame, back: Frame): readonly [Set, Set] => [
    ["bot.update", { botId: ada, ...press }],
    ["bot.update", { botId: ada, ...back }],
  ];
  const sets: (readonly [Set, Set])[] = [
    update({ usesProfile: false }, { usesProfile: true }),
    update({ closedTo: "all" }, { closedTo: null }),
    update({ runsADay: 5 }, { runsADay: null }),
    update({ weekLimit: { tokens: 1_000_000, pause: true, once: false } }, { weekLimit: null }),
    update({ subscription: work }, { subscription: "codex" }),
    [
      ["settings.set", { turnLimitMinutes: 45 }],
      ["settings.set", { turnLimitMinutes: 60 }],
    ],
    [
      ["owner.name.set", { name: "Robin" }],
      ["owner.name.set", { name: "Kim" }],
    ],
    [
      ["task.rename", { taskId, title: "Trip" }],
      ["task.rename", { taskId, title: "Plan" }],
    ],
    [
      ["task.model.set", { taskId, model: "gpt-5" }],
      ["task.model.set", { taskId, model: null }],
    ],
    [
      ["task.restore", { taskId: settled }],
      ["task.archive", { taskId: settled }],
    ],
    [
      ["app.pin", { appId, pinned: true }],
      ["app.pin", { appId, pinned: false }],
    ],
    [
      ["app.rename", { appId, name: "Gym", ...look }],
      ["app.rename", { appId, name: "Lifts", ...look }],
    ],
    [
      ["app.access.set", { appId, botId: otto, level: "read" }],
      ["app.access.set", { appId, botId: otto, level: "none" }],
    ],
    [
      ["app.remove", { appId: gone }],
      ["app.restore", { appId: gone }],
    ],
    [
      ["botTeam.remove", { teamId }],
      ["botTeam.restore", { teamId }],
    ],
    [
      ["subscription.rename", { subscriptionId: work, name: "Studio" }],
      ["subscription.rename", { subscriptionId: work, name: "Work" }],
    ],
    [
      ["subscription.default.set", { agent: "codex", subscription: work }],
      ["subscription.default.set", { agent: "codex", subscription: "codex" }],
    ],
  ];
  return { ...two, sets };
}

it("#8480: each setting goes through once after a lost signal, and never over a newer choice", async () => {
  const { phone, mac, sets, cutOff } = await everything();
  const said: [string, string, string][] = [];
  for (const [press, back] of sets) {
    const send = (who: Peer, [kind, payload]: typeof press) =>
      who.client.command(kind, payload as never);
    const over = await ended(
      cutOff(
        () => send(phone, press),
        async () => {
          await send(mac, press);
          await send(mac, back);
        },
      ),
    );
    said.push([
      JSON.stringify(press),
      over,
      await ended(cutOff(() => send(phone, press), nothing)),
    ]);
  }
  expect(said).toEqual(
    sets.map(([press]) => [JSON.stringify(press), `EngineRefusal: ${CHANGED_ELSEWHERE}`, "done"]),
  );
});
