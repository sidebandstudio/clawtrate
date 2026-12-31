// What the app keeps of the checks that failed, and when it says so: after a full day of them.
import type { DesktopUpdateReply } from "@clawtrate/core";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createUpdatePreferenceStore } from "../../src/main/update/preferences.ts";
import { DesktopUpdateService, QUIET_CHECK_EVERY_MS } from "../../src/main/update/service.ts";
import { updateSettings } from "../../src/main/update/update-settings.ts";
import { bytes, feedFor, feedServer, json, payload, tempDir, type FeedServer } from "./harness.ts";

const HOUR = 60 * 60 * 1000;
const START = Date.parse("2026-12-28T17:00:00.000Z");
const at = (hours: number) => new Date(START + hours * HOUR).toISOString();
const fixture = payload(400);
let server: FeedServer;
let dir: ReturnType<typeof tempDir>;
const services: DesktopUpdateService[] = [];
const file = () => join(dir.path, "preferences.json");
const kept = () => file() + ".checks";

const feed = (version: string, track: "stable" | "nightly" = "stable") =>
  json(
    feedFor(
      server.origin,
      version,
      { size: fixture.body.length, sha512: fixture.sha512 },
      { track },
    ),
  );
type Answer = Parameters<FeedServer["route"]>[1];
const hangsUp: Answer = (_req, res) => void res.destroy();
const works = (version = "1.0.0") => server.route("/stable", feed(version));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], now: START });
  server = await feedServer();
  dir = tempDir();
  server.route("/stable", hangsUp);
  server.route("/files/app.zip", bytes(fixture.body));
});
afterEach(async () => {
  for (const service of services.splice(0)) service.shutdown();
  vi.useRealTimers();
  await server.close();
  dir.remove();
});

const start = async (overrides: Partial<Parameters<typeof DesktopUpdateService.start>[0]> = {}) => {
  const service = await DesktopUpdateService.start({
    packaged: true,
    version: "1.0.0",
    platform: "darwin",
    arch: "arm64",
    downloadDir: join(dir.path, "updates"),
    releaseDate: null,
    changed: () => {},
    feeds: { stable: server.origin + "/stable", nightly: null },
    loopbackHttpForTests: { port: server.port },
    store: createUpdatePreferenceStore(file()),
    ...overrides,
  });
  services.push(service);
  return service;
};
/** The app's own check at each of these hours. */
async function checksAt(service: DesktopUpdateService, ...hours: number[]) {
  for (const hour of hours) {
    vi.setSystemTime(START + hour * HOUR);
    await service.checkQuietly();
  }
}
const press = (service: DesktopUpdateService): Promise<DesktopUpdateReply> =>
  service.check("stable", service.get().revision);
const failedCheck = (reason: string) => ({ kind: "failed", stage: "check", reason });
const DAY = [1, 2, 3, 4, 5, 25];

it("#8656: a full day of failed checks ends 'up to date', and says since the last that worked", async () => {
  works();
  const service = await start();
  await checksAt(service, 0);
  expect(service.get().state).toEqual({ kind: "nothing-newer" });
  server.route("/stable", hangsUp);
  // Six of them, but an hour short of a day.
  await checksAt(service, 1, 2, 3, 4, 5, 24);
  expect(service.get().state).toEqual({ kind: "nothing-newer" });
  expect(service.get().checksFailing).toBeUndefined();
  await checksAt(service, 25);
  expect(service.get().state).toEqual(failedCheck("unreachable"));
  expect(service.get().checksFailing).toEqual({ since: at(0) });
  // The next one that works ends it, and the count begins again.
  works();
  await checksAt(service, 26);
  expect(service.get().state).toEqual({ kind: "nothing-newer" });
  expect(service.get()).not.toHaveProperty("checksFailing");
  await vi.waitFor(() => expect(existsSync(kept())).toBe(false));
  server.route("/stable", hangsUp);
  await checksAt(service, 27, 51);
  expect(service.get().checksFailing).toBeUndefined();
});

it("#8656: a day with fewer than six failed checks says nothing", async () => {
  const service = await start();
  await checksAt(service, 1, 2, 3, 4, 40);
  expect(service.get().state).toEqual({ kind: "not-checked" });
  expect(service.get().checksFailing).toBeUndefined();
  await checksAt(service, 41);
  expect(service.get().checksFailing).toEqual({ since: null });
});

it("#8656: a computer used two hours a day says so on the third day", async () => {
  vi.setSystemTime(START);
  let service = await start();
  const shown: boolean[] = [];
  for (const day of [0, 1, 2]) {
    vi.setSystemTime(START + day * 24 * HOUR);
    service = await start();
    const before = server.requests.length;
    service.checkHourly();
    await vi.waitFor(() => expect(server.requests).toHaveLength(before + 1));
    // One answer at a time: the next hour's check is skipped while this one runs.
    await vi.waitFor(() =>
      expect(JSON.parse(readFileSync(kept(), "utf8")).count).toBe(day * 2 + 1),
    );
    vi.advanceTimersByTime(QUIET_CHECK_EVERY_MS);
    await vi.waitFor(() =>
      expect(JSON.parse(readFileSync(kept(), "utf8")).count).toBe(day * 2 + 2),
    );
    await vi.waitFor(() => expect(!!service.get().checksFailing).toBe(day === 2));
    shown.push(!!service.get().checksFailing);
    service.shutdown();
  }
  expect(shown).toEqual([false, false, true]);
});

it("#8656: a computer that was off or asleep says nothing before its own checks fail", async () => {
  const service = await start();
  await checksAt(service, 0);
  // Asleep over the weekend, and the network isn't back yet as it wakes.
  await checksAt(service, 64);
  expect(service.get().state).toEqual({ kind: "not-checked" });
  expect(service.get().checksFailing).toBeUndefined();
  // Off for a week after a day of failures: the first check of the new run decides.
  await checksAt(service, 65, 66, 67, 68, 90);
  expect(service.get().checksFailing).toEqual({ since: null });
  vi.setSystemTime(START + 300 * HOUR);
  const next = await start();
  expect(next.get().state).toEqual({ kind: "not-checked" });
  expect(next.get().checksFailing).toBeUndefined();
  works();
  await checksAt(next, 300);
  expect(next.get().state).toEqual({ kind: "nothing-newer" });
  expect(next.get().checksFailing).toBeUndefined();
});

it("#8656: a restart keeps the count, and since when", async () => {
  works();
  const first = await start();
  await checksAt(first, 0);
  server.route("/stable", hangsUp);
  await checksAt(first, 1, 2, 3, 4, 5);
  const second = await start();
  await checksAt(second, 25);
  expect(second.get().checksFailing).toEqual({ since: at(0) });
  const third = await start();
  expect(third.get().state).toEqual({ kind: "not-checked" });
  await checksAt(third, 26);
  expect(third.get().state).toEqual(failedCheck("unreachable"));
  expect(third.get().checksFailing).toEqual({ since: at(0) });
});

it.each<[string, () => Answer]>([
  ["unreachable", () => hangsUp],
  ["http-status", () => (_req, res) => void res.writeHead(500).end()],
  ["malformed-feed", () => (_req, res) => void res.writeHead(200).end("{")],
  ["wrong-track", () => feed("1.1.0-beta.20261201.1", "nightly")],
  ["redirect-refused", () => (_req, res) => void res.writeHead(302, { location: "/x" }).end()],
])(
  "#8656: a day of checks that fail with %s counts, and since stays the last that worked",
  async (reason, answer) => {
    works();
    const service = await start();
    await checksAt(service, 0);
    server.route("/stable", answer());
    await checksAt(service, ...DAY);
    expect(service.get().state).toEqual(failedCheck(reason));
    expect(service.get().checksFailing).toEqual({ since: at(0) });
  },
);

it("#8656: a source with no file for this system answered, so it isn't a failure", async () => {
  const service = await start({ arch: "x64" });
  await checksAt(service, ...DAY);
  expect(service.get().checksFailing).toEqual({ since: null });
  works("1.1.0");
  await checksAt(service, 26);
  expect(service.get().state).toEqual(failedCheck("no-file-for-this-system"));
  expect(service.get().checksFailing).toBeUndefined();
});

it("#8656: a pressed check that fails counts too, and one that works ends it", async () => {
  const service = await start();
  await checksAt(service, 1, 2, 3, 4, 5);
  vi.setSystemTime(START + 25 * HOUR);
  expect((await press(service)).snapshot).toMatchObject({
    state: failedCheck("unreachable"),
    checksFailing: { since: null },
  });
  works();
  const { snapshot } = await press(service);
  expect(snapshot.state).toEqual({ kind: "nothing-newer" });
  expect(snapshot.checksFailing).toBeUndefined();
});

it("#8656: an update that is offered or ready stays on the page while checks fail", async () => {
  works("1.1.0");
  const service = await start();
  await checksAt(service, 0);
  const { state } = service.get();
  expect(state).toMatchObject({ kind: "offered", version: "1.1.0" });
  server.route("/stable", hangsUp);
  await checksAt(service, ...DAY);
  expect(service.get().state).toEqual(state);
});

it("#8656: another track starts its own count", async () => {
  const service = await start({
    feeds: { stable: server.origin + "/stable", nightly: server.origin + "/nightly" },
  });
  await checksAt(service, ...DAY);
  expect(service.get().checksFailing).toEqual({ since: null });
  server.route("/nightly", hangsUp);
  expect((await service.chooseTrack("nightly")).snapshot.checksFailing).toBeUndefined();
  await checksAt(service, 26);
  expect(service.get().state).toEqual({ kind: "not-checked" });
  expect(service.get().checksFailing).toBeUndefined();
});

it("#8656: a clock set back starts the count again and keeps the last that worked", async () => {
  works();
  const service = await start();
  await checksAt(service, 0);
  // Read, but it makes no sense: that sets the time of the last read, not of one that worked.
  server.route("/stable", (_req, res) => void res.writeHead(200).end("{"));
  await checksAt(service, 100, 101, 102, 103, 104);
  await checksAt(service, 3);
  expect(service.get().checksFailing).toBeUndefined();
  await checksAt(service, 4, 5, 6, 7, 27);
  expect(service.get().checksFailing).toEqual({ since: at(0) });
});

it("#8656: a damaged record of failed checks, or none, starts clean and never stops a check", async () => {
  const good = { track: "stable", worked: null, first: at(-50), last: at(-1), count: 50 };
  const damaged = [
    "",
    "{",
    "null",
    "[]",
    " ".repeat(1024) + JSON.stringify(good),
    ...[
      { track: "other" },
      { worked: "yesterday" },
      { worked: undefined },
      { first: at(1), last: at(0) },
      { first: null },
      { last: 5 },
      { count: 0 },
      { count: 2.5 },
      { count: "50" },
    ].map((bad) => JSON.stringify({ ...good, ...bad })),
  ];
  for (const text of damaged) {
    writeFileSync(kept(), text);
    const service = await start();
    expect(service.get().preferenceIssue).toBeNull();
    await checksAt(service, 0);
    expect(service.get().checksFailing, text.trim()).toBeUndefined();
    expect(JSON.parse(readFileSync(kept(), "utf8"))).toMatchObject({ first: at(0), count: 1 });
  }
  // The same file undamaged counts.
  writeFileSync(kept(), JSON.stringify(good));
  const service = await start();
  await checksAt(service, 0);
  expect(service.get().checksFailing).toEqual({ since: null });
});

it("#8656: a damaged settings file doesn't keep checks from being counted", async () => {
  writeFileSync(file(), "{");
  const service = await start();
  await checksAt(service, 1, 2, 3, 4, 5);
  const next = await start();
  await checksAt(next, 25);
  expect(next.get().checksFailing).toEqual({ since: null });
  works("1.1.0");
  await checksAt(next, 26);
  expect(next.get().state).toMatchObject({ kind: "offered", version: "1.1.0" });
});

it("#8656: a check that worked in an earlier version, which keeps no count, ends an old one", async () => {
  const service = await start();
  await checksAt(service, ...DAY);
  writeFileSync(file(), JSON.stringify({ lastCheck: { track: "stable", readAt: at(30) } }));
  const next = await start();
  await checksAt(next, 31);
  expect(next.get().checksFailing).toBeUndefined();
  await checksAt(next, 32, 33, 34, 35, 55);
  expect(next.get().checksFailing).toEqual({ since: at(30) });
});

it("#8656: only a computer that surely has no network is offline", async () => {
  let online = false;
  const service = await start({ online: () => online });
  await checksAt(service, ...DAY);
  expect(service.get().checksFailing).toEqual({ since: null, offline: true });
  // A network without a way to the source, such as a company's, isn't offline.
  online = true;
  await checksAt(service, 26);
  expect(service.get().checksFailing).toEqual({ since: null });
  expect(service.get().state).toEqual(failedCheck("unreachable"));
  online = false;
  await checksAt(service, 27);
  expect(service.get().checksFailing).toEqual({ since: null, offline: true });
});

it("#8656: a bot that asks hears that the check failed, not that this copy is up to date", async () => {
  works();
  const service = await start();
  await checksAt(service, 0);
  const asked = () => updateSettings(service).update("check");
  expect(await asked()).toMatchObject({ update: { state: "none" } });
  server.route("/stable", hangsUp);
  await checksAt(service, ...DAY);
  expect(await asked()).toEqual({ update: { state: "failed" } });
});
