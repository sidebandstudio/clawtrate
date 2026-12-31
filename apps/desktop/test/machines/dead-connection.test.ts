// A computer reached over SSH whose connection is dead when this one wakes (#6092): nothing arrives
// and nothing closes. A real engine in this process, over a made-up transport, and a clock moved by
// hand for the client's own watch. No `ssh` runs.
import { PING_AFTER_MS, RESUME_MS, SILENT_MS, type EngineClock } from "@clawtrate/engine-client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

import { tempDir } from "../../../../test/temp-dir.ts";
import { manualClock } from "../../../../packages/engine-client/test/engine.ts";
import { until } from "./engine-box.ts";
import { added, pc } from "./stream-pc.ts";

/** The app started again, with that computer kept from the start before. */
async function startedAgain(streams: boolean, clock: EngineClock) {
  const box = {
    available: async () => true,
    encrypt: async (text: string) => Buffer.from(text, "utf8"),
    decrypt: async (data: Uint8Array) => Buffer.from(data).toString("utf8"),
  };
  const store = { path: join(tempDir("kept-"), "machine"), box };
  const first = await added({ streams }, { store });
  await first.runtime.close();
  const again = await pc({ streams }, { store, remote: first.box, clock });
  await again.connected();
  return again;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** From here nothing passes, either way, and nothing closes. */
const freeze = (fake: Awaited<ReturnType<typeof added>>["fake"], streams: boolean) => {
  if (!streams) return fake.forwards.at(-1)!.front.freeze();
  const stream = fake.dials.at(-1)!;
  stream.write = () => true;
  stream.removeAllListeners("data").resume();
};
const forwardsOf = ({ calls }: { calls: string[] }) =>
  calls.filter((call) => call === "forward").length;

it.each([
  ["a Windows PC", "after a sleep", true],
  ["a Windows PC", "while it is in use", true],
  ["a Mac", "after a sleep", false],
  ["a Mac", "while it is in use", false],
  ["a Windows PC whose app started again", "after a sleep", true],
  ["a Mac whose app started again", "after a sleep", false],
] as const)(
  "#6092: a connection from %s that is dead %s is said, and it connects again by itself with nothing asked",
  async (from, when, streams) => {
    const clock = manualClock();
    const { box, fake, runtime, connected, shows } = from.endsWith("again")
      ? await startedAgain(streams, clock)
      : await added({ streams }, { clock });
    const forwards = forwardsOf(fake);
    const devices = (await box.devices()).map(({ id }) => id);
    await settle();
    freeze(fake, streams);

    const away = shows((state) => state.connection.status !== "connected");
    if (when === "after a sleep") clock.advance(8 * 60 * 60_000);
    else
      for (let gone = PING_AFTER_MS; gone < SILENT_MS; gone += PING_AFTER_MS)
        clock.advance(PING_AFTER_MS);
    await settle();
    expect(runtime.client.state.connection.status).toBe("connected");
    clock.advance(RESUME_MS);
    clock.advance(RESUME_MS);
    await away;
    await connected();
    expect(forwardsOf(fake)).toBe(forwards + 1);
    // With the sign-in it kept: no new device, and no key to say yes to.
    expect((await box.devices()).map(({ id }) => id)).toEqual(devices);
    expect(fake.calls).not.toContain("key");
  },
);

it("#6092: a Mac whose SSH connection dies while its engine is dialled again gets a new one", async () => {
  const clock = manualClock();
  const { box, fake, connected, shows } = await added({ streams: false }, { clock });
  const forwards = forwardsOf(fake);
  const away = shows((state) => state.connection.status !== "connected");
  freeze(fake, false);
  const restarted = box.restart();
  fake.forwards.at(-1)!.front.cut();
  await away;
  await restarted;
  // The stand-in asks that engine as its owner, who is back in first.
  await until(box.owner.store, (state) => state.connection.status === "connected");
  // The new dial opens at the forward's socket, and nothing comes back through it.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(forwardsOf(fake)).toBe(forwards);
  for (let gone = 0; gone < SILENT_MS; gone += PING_AFTER_MS) clock.advance(PING_AFTER_MS);
  await connected();
  expect(forwardsOf(fake)).toBe(forwards + 1);
});

it.each([true, false])(
  "#6092: a connection nobody uses stays for minutes and after a sleep, as the engine answers each question (streams: %s)",
  async (streams) => {
    const clock = manualClock();
    const { fake, runtime } = await added({ streams }, { clock });
    const before = { dials: fake.dials.length, forwards: forwardsOf(fake) };
    const idle = Array<number>((6 * SILENT_MS) / PING_AFTER_MS).fill(PING_AFTER_MS);
    for (const step of [...idle, 8 * 60 * 60_000, RESUME_MS, SILENT_MS - RESUME_MS]) {
      clock.advance(step);
      await settle();
    }
    expect(runtime.client.state.connection.status).toBe("connected");
    expect({ dials: fake.dials.length, forwards: forwardsOf(fake) }).toEqual(before);
  },
);

it("#6092: a dead SSH connection that ends only after the new one is in leaves the new one alone", async () => {
  const clock = manualClock();
  const late = Promise.withResolvers<void>();
  const { fake, runtime, connected, shows } = await added({ streams: false }, { clock });
  const forwards = forwardsOf(fake);
  await settle();
  freeze(fake, false);
  fake.say.endsLate = late.promise;
  const away = shows((state) => state.connection.status !== "connected");
  clock.advance(8 * 60 * 60_000);
  clock.advance(RESUME_MS);
  await away;
  await connected();
  const statuses = new Set<string>();
  onTestFinished(
    runtime.client.store.subscribe(() => statuses.add(runtime.client.state.connection.status)),
  );
  late.resolve();
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect([...statuses].filter((status) => status !== "connected")).toEqual([]);
  expect(runtime.client.state.connection.status).toBe("connected");
  expect(forwardsOf(fake)).toBe(forwards + 1);
});

it.each([
  ["the clock stood still", true, 0],
  ["the clock stood still", false, 0],
  ["the clock went on for 12 seconds", true, 12_000],
  ["the clock went on for 12 seconds", false, 12_000],
] as const)(
  "#6092: after a short sleep in which %s, a dead connection is replaced 10 seconds after this computer woke (streams: %s)",
  async (_, streams, slept) => {
    const clock = manualClock();
    const { fake, runtime, shows, connected } = await added({ streams }, { clock });
    const forwards = forwardsOf(fake);
    await settle();
    freeze(fake, streams);
    clock.advance(slept);
    runtime.afterWake();
    clock.advance(RESUME_MS - 1);
    expect(runtime.client.state.connection.status).toBe("connected");
    const away = shows((state) => state.connection.status !== "connected");
    clock.advance(1);
    await away;
    await connected();
    expect(forwardsOf(fake)).toBe(forwards + 1);
  },
);

it("#6092: the app tells these connections of every wake", () => {
  const main = readFileSync(new URL("../../src/main/index.ts", import.meta.url), "utf8");
  expect(main).toContain('powerMonitor.on("resume", () => engine?.afterWake());');
});

it.each([true, false])(
  "#6092: a connection that is fine stays when this computer wakes, however often (streams: %s)",
  async (streams) => {
    const clock = manualClock();
    const { fake, runtime } = await added({ streams }, { clock });
    const before = { dials: fake.dials.length, forwards: forwardsOf(fake) };
    const client = [...runtime.homeClients().values()].find(({ state }) =>
      state.bots.some((bot) => bot.name === "Ada"),
    );
    for (let wakes = 0; wakes < 3; wakes++) {
      runtime.afterWake();
      // The engine answers in order: with this one here, the answer to the wake's question is too.
      await client!.read("devices.list", {});
      clock.advance(RESUME_MS);
      await settle();
    }
    expect(runtime.client.state.connection.status).toBe("connected");
    expect({ dials: fake.dials.length, forwards: forwardsOf(fake) }).toEqual(before);
  },
);

it.each([true, false])(
  "#6092: a slow connection still in the middle of a big chat stays, also after a sleep, and once nothing comes it goes (streams: %s)",
  async (streams) => {
    const clock = manualClock();
    const { fake, runtime, shows, connected } = await added({ streams }, { clock });
    await settle();
    const stream = fake.dials.at(-1);
    const readers = (stream?.listeners("data") ?? []) as ((chunk: Buffer) => void)[];
    freeze(fake, streams);
    // From here only what is handed over below comes in: the start of one message of 1 MiB.
    const arrives = async (chunk: Buffer) => {
      if (streams) for (const read of readers) read.call(stream, chunk);
      else fake.forwards.at(-1)!.front.arrives(chunk);
      await settle();
    };
    await arrives(Buffer.from([0x82, 0x7f, 0, 0, 0, 0, 0, 0x10, 0, 0]));
    for (let gone = 0; gone < 3 * SILENT_MS; gone += PING_AFTER_MS) {
      await arrives(Buffer.alloc(1_000));
      clock.advance(PING_AFTER_MS);
    }
    expect(runtime.client.state.connection.status).toBe("connected");
    clock.advance(8 * 60 * 60_000);
    await arrives(Buffer.alloc(1_000));
    clock.advance(RESUME_MS);
    await settle();
    expect(runtime.client.state.connection.status).toBe("connected");
    runtime.afterWake();
    await arrives(Buffer.alloc(1_000));
    clock.advance(RESUME_MS);
    await settle();
    expect(runtime.client.state.connection.status).toBe("connected");

    const away = shows((state) => state.connection.status !== "connected");
    clock.advance(8 * 60 * 60_000);
    clock.advance(RESUME_MS);
    await away;
    await connected();
  },
);

it("#6092: a new connection that Tailscale's check holds keeps the check's own time, also past 45 seconds and over a sleep", async () => {
  const clock = manualClock();
  const { fake, runtime, waiting, connected } = await added({}, { clock });
  const answered = Promise.withResolvers<"approved" | "expired">();
  const link = "https://login.tailscale.com/a/0example1";
  fake.say.check = { link, answered: answered.promise, at: "dial" };
  await fake.drop();
  await waiting();
  const dials = fake.dials.length;
  for (let gone = 0; gone < 2 * SILENT_MS; gone += PING_AFTER_MS) clock.advance(PING_AFTER_MS);
  clock.advance(8 * 60_000);
  runtime.afterWake();
  clock.advance(RESUME_MS);
  await settle();
  expect(runtime.checkLink()).toBe(link);
  expect(fake.dials).toHaveLength(dials);
  answered.resolve("approved");
  await connected();
  expect(fake.dials).toHaveLength(dials);
});
