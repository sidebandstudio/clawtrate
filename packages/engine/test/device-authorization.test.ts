import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { expect, it } from "vitest";
import {
  remoteAccess,
  type Answer,
  type Connection,
  type Directory,
  type Link,
  type Status,
} from "./device-authorization.ts";
import { manualClock } from "./socket.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
type Grant = Extract<Answer, { id: string }>;

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

function linkOf(device: string): Link {
  return {
    account: "account-1",
    device,
    engine: "engine-1",
    deviceKey: `${device}-key`,
    engineKey: "engine-1-key",
  };
}

/** A directory in memory. It knows who is signed in and exactly which devices were approved. */
function fakeDirectory(clock: { now(): number }) {
  const fake = {
    asked: [] as { at: number; device: string }[],
    /** What was approved for each device. */
    links: new Map<string, Link>(),
    signedInUntil: DAY,
    down: false,
    retryMs: 0,
    /** Keeps each request in `waiting` for the test to answer. */
    hold: false,
    waiting: [] as { id: string; link: Link; reply(answer: Answer): void }[],
    async check(id: string, link: Link): Promise<Answer> {
      fake.asked.push({ at: clock.now(), device: link.device });
      if (fake.hold) {
        return new Promise<Answer>((reply) => {
          fake.waiting.push({ id, link, reply });
        });
      }
      if (fake.down) {
        if (fake.retryMs > 0) return { retryMs: fake.retryMs };
        throw new Error("The directory did not answer.");
      }
      const identityMs = fake.signedInUntil - clock.now();
      if (identityMs <= 0) return { refused: "signed-out" };
      const approved = fake.links.get(link.device);
      if (!approved || !isDeepStrictEqual(approved, link)) return { refused: "not-approved" };
      return { id, link: approved, identityMs, approvalMs: DAY };
    },
    /** Says yes to the oldest waiting request, with anything the test changes. */
    async grant(changes: Partial<Grant> = {}): Promise<void> {
      const request = fake.waiting.shift();
      if (!request) throw new Error("nothing was asked");
      const { id, link, reply } = request;
      reply({ id, link, identityMs: DAY, approvalMs: DAY, ...changes });
      await settle();
    },
  };
  return fake satisfies Directory;
}

function setup() {
  const clock = manualClock();
  const directory = fakeDirectory(clock);
  /** What the engine did, wherever it was asked from. */
  const work: string[] = [];

  /** A device paired with this engine. `approved` also links it to the account. */
  function pair(name: string, { approved = true, signedIn = true } = {}) {
    const link = linkOf(name);
    if (approved) directory.links.set(name, link);
    const device = {
      paired: true,
      said: [] as Status[],
      /** One for each time access opened, as a phone that reconnects by itself makes them. */
      routes: [] as Connection[],
    };
    const access: ReturnType<typeof remoteAccess> = remoteAccess({
      link: signedIn ? link : null,
      directory,
      paired: () => device.paired,
      clock: { elapsed: clock.now, after: clock.after },
      changed(status) {
        device.said.push(status);
        const route = status === "open" ? access.connect() : null;
        if (route) device.routes.push(route);
      },
    });
    return Object.assign(device, {
      access,
      async use(active = true) {
        access.use(active);
        await settle();
      },
      /** From away, on the newest route or the one given. */
      remote(text: string, route = device.routes.at(-1)) {
        return route?.run(() => work.push(text)) ?? false;
      },
      /** On this Mac or the same Wi-Fi. It needs only the pairing. */
      direct(text: string) {
        if (device.paired) work.push(text);
        return device.paired;
      },
    });
  }

  /** Lets time go by a second at a time, with each answer arriving before the next second. */
  async function pass(ms: number, each?: () => void) {
    for (let gone = 0; gone < ms; gone += SECOND) {
      clock.advance(SECOND);
      await settle();
      each?.();
    }
  }
  return { clock, directory, work, pair, pass };
}

it("#638: without an account or without remote use the directory is never asked", async () => {
  const { directory, pair, pass } = setup();
  const local = pair("local", { approved: false, signedIn: false });
  const idle = pair("idle");
  await local.use();
  await pass(HOUR);
  expect(local.direct("here")).toBe(true);
  expect(directory.asked).toEqual([]);
  expect([...local.said, ...idle.said]).toEqual([]);
  expect(local.access.connect()).toBeNull();
  expect(idle.access.connect()).toBeNull();
});

it("#638: signing in without an approval, or an ended sign-in, opens nothing", async () => {
  const { directory, pair, pass } = setup();
  const stranger = pair("stranger", { approved: false });
  await stranger.use();
  expect(stranger.said).toEqual(["not-approved"]);
  directory.signedInUntil = 0;
  const phone = pair("phone");
  await phone.use();
  expect(phone.said).toEqual(["signed-out"]);
  // Waiting does not fix either, so neither is asked about again.
  await pass(HOUR);
  expect(directory.asked).toHaveLength(2);
  expect(stranger.access.connect()).toBeNull();
  expect(phone.access.connect()).toBeNull();
});

it("#638: a swapped device or an answer for something else opens nothing", async () => {
  const { directory, pair, pass } = setup();
  const swapped = pair("swapped");
  directory.links.set("swapped", { ...linkOf("swapped"), deviceKey: "another-key" });
  await swapped.use();
  expect(swapped.said).toEqual(["not-approved"]);

  directory.hold = true;
  const phone = pair("phone");
  await phone.use();
  await directory.grant({ id: randomUUID() });
  for (const field of ["account", "device", "engine", "deviceKey", "engineKey"] as const) {
    await pass(MINUTE);
    await directory.grant({ link: { ...linkOf("phone"), [field]: "another" } });
  }
  expect(phone.said).toEqual(["unreachable"]);
  expect(phone.routes).toEqual([]);
  // The exact answer to the newest request still works.
  await pass(MINUTE);
  await directory.grant();
  expect(phone.remote("now")).toBe(true);
});

it("#638: an answer that took 50 seconds leaves 10, however it is used", async () => {
  const { directory, pair, pass, work } = setup();
  directory.hold = true;
  const phone = pair("phone");
  await phone.use();
  await pass(50 * SECOND);
  await directory.grant();
  // The next check starts at 55 and is still waiting at 60.
  await pass(9 * SECOND, () => {
    expect(phone.remote("away")).toBe(true);
    expect(phone.access.connect()?.open).toBe(true);
  });
  const second = phone.access.connect();
  await pass(SECOND);
  expect(phone.said).toEqual(["open", "unreachable"]);
  expect(second?.open).toBe(false);
  expect(phone.remote("late")).toBe(false);
  expect(phone.access.connect()).toBeNull();

  // Its answer makes a new route. The closed one stays closed.
  await directory.grant();
  expect(phone.routes.map((route) => route.open)).toEqual([false, true]);
  expect(phone.remote("late", phone.routes[0])).toBe(false);
  expect(second?.run(() => work.push("late"))).toBe(false);
  expect(work).not.toContain("late");
});

it("#638: access ends with the sign-in or the approval when either is sooner", async () => {
  const sooner: Partial<Grant>[] = [{ identityMs: 20 * SECOND }, { approvalMs: 20 * SECOND }];
  for (const limit of sooner) {
    const { directory, pair, pass } = setup();
    directory.hold = true;
    const phone = pair("phone");
    await phone.use();
    await directory.grant(limit);
    await pass(19 * SECOND);
    expect(phone.remote("away")).toBe(true);
    await pass(SECOND);
    expect(phone.routes[0]?.open).toBe(false);
    expect(phone.remote("late")).toBe(false);
  }
});

it("#638: an answer to a request that ran out never opens access", async () => {
  const { directory, pair, pass } = setup();
  directory.hold = true;
  const phone = pair("phone");
  await phone.use();
  await pass(62 * SECOND);
  expect(directory.asked.map(({ at }) => at)).toEqual([0, 61 * SECOND]);
  await directory.grant();
  expect(phone.said).toEqual(["unreachable"]);
  await directory.grant();
  expect(phone.said).toEqual(["unreachable", "open"]);
});

it("#638: a delayed answer loses time even if the timer has not run", async () => {
  for (const field of ["identityMs", "approvalMs"] as const) {
    const { clock, directory, pair } = setup();
    const phone = pair("phone");
    directory.hold = true;
    await phone.use();
    clock.jump(14 * SECOND);
    await directory.grant({ [field]: 20 * SECOND });
    clock.jump(6 * SECOND - 1);
    expect(phone.remote("just in time")).toBe(true);
    clock.jump(1);
    expect(phone.remote("too late")).toBe(false);
    expect(phone.routes[0]?.open).toBe(false);
  }

  const { clock, directory, pair } = setup();
  directory.hold = true;
  const phone = pair("phone");
  await phone.use();
  clock.jump(MINUTE + 1);
  await directory.grant();
  expect(phone.routes).toHaveLength(0);
  expect(phone.access.connect()).toBeNull();
});

it("#638: an hour of use asks at most 66 times for each device, not for each command", async () => {
  const { directory, pair, pass } = setup();
  const devices = [pair("phone"), pair("tablet")];
  for (const device of devices) await device.use();
  const sockets = devices.flatMap(({ access }) => [access.connect(), access.connect()]);
  await pass(HOUR, () => {
    for (const device of devices) {
      device.access.use(true);
      expect(device.remote("away")).toBe(true);
    }
  });
  expect(sockets.every((socket) => socket?.open)).toBe(true);
  for (const name of ["phone", "tablet"]) {
    const calls = directory.asked.filter(({ device }) => device === name).length;
    expect(calls).toBeGreaterThanOrEqual(60);
    expect(calls).toBeLessThanOrEqual(66);
  }
  expect(devices.map(({ said }) => said)).toEqual([["open"], ["open"]]);
});

it("#638: a sign-in about to end is asked about sooner, then needs a new sign-in", async () => {
  const { directory, pair, pass } = setup();
  directory.signedInUntil = 90 * SECOND;
  const phone = pair("phone");
  await phone.use();
  await pass(89 * SECOND);
  expect(phone.said).toEqual(["open"]);
  expect(phone.remote("away")).toBe(true);
  await pass(HOUR);
  expect(phone.said.at(-1)).toBe("signed-out");
  expect(phone.remote("late")).toBe(false);
  expect(directory.asked.map(({ at }) => at / SECOND)).toEqual([0, 55, 85, 90]);
});

it("#638: an unused route closes at the deadline it had and asks nothing more", async () => {
  const { directory, pair, pass } = setup();
  const phone = pair("phone");
  await phone.use();
  await pass(10 * SECOND);
  await phone.use(false);
  await pass(49 * SECOND);
  expect(phone.routes[0]?.open).toBe(true);
  await pass(SECOND);
  expect(phone.said).toEqual(["open", "closed"]);
  await pass(HOUR);
  expect(directory.asked).toHaveLength(1);

  // Stopping while a check is on its way does not let its answer add time.
  await phone.use();
  await pass(54 * SECOND);
  directory.hold = true;
  await pass(SECOND);
  await phone.use(false);
  await directory.grant();
  await pass(5 * SECOND);
  expect(phone.said).toEqual(["open", "closed", "open", "closed"]);
  await pass(HOUR);
  expect(directory.asked).toHaveLength(3);
});

it("#638: a machine that slept past the deadline closes the old route before any use", async () => {
  const { clock, directory, pair, pass } = setup();
  const phone = pair("phone");
  await phone.use();
  // Time moves and no timer runs.
  clock.jump(MINUTE);
  expect(phone.remote("late")).toBe(false);
  expect(phone.said).toEqual(["open", "closed"]);
  await pass(SECOND);
  expect(phone.said).toEqual(["open", "closed", "open"]);

  // The next check is on its way when the machine sleeps, and its answer beats the timer.
  directory.hold = true;
  await pass(55 * SECOND);
  clock.jump(6 * SECOND);
  await directory.grant();
  expect(phone.routes.map((route) => route.open)).toEqual([false, false, true]);
});

it("#638: a removal closes access at once and no later answer brings it back", async () => {
  const { directory, pair, pass } = setup();
  const [told, unpaired, unlinked, kept] = ["a", "b", "c", "d"].map((name) => pair(name));
  if (!told || !unpaired || !unlinked || !kept) throw new Error("four devices");
  const removed = [told, unpaired, unlinked];
  for (const device of [...removed, kept]) await device.use();
  directory.hold = true;
  await pass(55 * SECOND);
  expect(directory.waiting).toHaveLength(4);

  told.access.end("removed");
  expect(told.routes[0]?.open).toBe(false);
  unpaired.paired = false;
  expect(unpaired.remote("late")).toBe(false);
  await directory.grant();
  await directory.grant();
  directory.waiting.shift()?.reply({ refused: "removed" });
  await directory.grant();
  directory.hold = false;

  await pass(HOUR);
  for (const device of removed) {
    await device.use();
    expect(device.said).toEqual(["open", "removed"]);
    expect(device.access.connect()).toBeNull();
  }
  expect(directory.asked.filter(({ device }) => device !== "d")).toHaveLength(6);
  expect(kept.said).toEqual(["open"]);
  expect(kept.remote("away")).toBe(true);
});

it("#638: a late sign-out, withdrawn approval or removal ends a newer route immediately", async () => {
  for (const refused of ["signed-out", "not-approved", "removed"] as const) {
    const { directory, pair, pass } = setup();
    directory.hold = true;
    const phone = pair("phone");
    await phone.use();
    await pass(61 * SECOND);
    const old = directory.waiting.shift()!;
    await directory.grant();
    expect(phone.said).toEqual(["unreachable", "open"]);
    expect(phone.remote("before")).toBe(true);
    old.reply({ refused });
    await settle();
    expect(phone.said).toEqual(["unreachable", "open", refused]);
    expect(phone.routes[0]?.open).toBe(false);
    expect(phone.remote("after")).toBe(false);
    expect(phone.access.connect()).toBeNull();
    await phone.use();
    await pass(MINUTE);
    expect(directory.asked).toHaveLength(2);
  }
});

it("#638: signing out closes access here first, even with the directory away", async () => {
  const { directory, pair, pass } = setup();
  const phone = pair("phone");
  await phone.use();
  directory.down = true;
  phone.access.end("signed-out");
  expect(phone.routes[0]?.open).toBe(false);
  expect(phone.remote("late")).toBe(false);
  expect(phone.direct("here")).toBe(true);
  directory.down = false;
  await pass(HOUR);
  expect(phone.said).toEqual(["open", "signed-out"]);
  expect(directory.asked).toHaveLength(1);
});

it("#638: an outage closes remote access, which returns by itself without old work", async () => {
  const { directory, pair, pass, work } = setup();
  const phone = pair("phone");
  await phone.use();
  await pass(30 * SECOND);
  expect(phone.remote("before")).toBe(true);
  directory.down = true;
  await pass(29 * SECOND);
  expect(phone.routes[0]?.open).toBe(true);
  await pass(SECOND);
  expect(phone.said).toEqual(["open", "unreachable"]);
  expect(phone.remote("during")).toBe(false);
  expect(phone.direct("here")).toBe(true);

  await pass(MINUTE);
  expect(phone.said).toEqual(["open", "unreachable"]);
  directory.down = false;
  await pass(MINUTE);
  // The same sign-in and pairing, a fresh answer and a new route.
  expect(phone.said).toEqual(["open", "unreachable", "open"]);
  expect(phone.routes.map((route) => route.open)).toEqual([false, true]);
  expect(work).toEqual(["before", "here"]);
  expect(phone.remote("after")).toBe(true);
  expect(work).toEqual(["before", "here", "after"]);
});

it("#638: retries in an outage slow down, wait as told and stop when nobody is waiting", async () => {
  const { directory, pair, pass } = setup();
  directory.down = true;
  const phone = pair("phone");
  await phone.use();
  await pass(HOUR);
  expect(phone.said).toEqual(["unreachable"]);
  expect(directory.asked.slice(0, 9).map(({ at }) => at / SECOND)).toEqual([
    0, 1, 3, 7, 15, 31, 63, 123, 183,
  ]);
  expect(directory.asked.length).toBeLessThanOrEqual(66);

  await phone.use(false);
  const before = directory.asked.length;
  await pass(HOUR);
  expect(directory.asked).toHaveLength(before);

  // Leaving and coming back does not get around the wait the directory asked for.
  directory.retryMs = 5 * MINUTE;
  await phone.use();
  await pass(5 * MINUTE - SECOND, () => {
    phone.access.use(false);
    phone.access.use(true);
  });
  expect(directory.asked).toHaveLength(before + 1);
  directory.down = false;
  await pass(SECOND);
  expect(phone.said).toEqual(["unreachable", "open"]);
});
