// An engine's update the app started over SSH, followed to its end: what the command answers and what
// the engine's connection shows, in every order, each wait ended by the test.
import type { EngineUpdateState } from "@clawtrate/core";
import { RESTART_WAIT_MS } from "@clawtrate/engine-client";
import { UPDATE_TIMEOUT_MS } from "@clawtrate/machines";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { updateOverSsh, STAYS_MS, type CommandEnd } from "../../src/host/update-over-ssh.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const NOT_BACK = { phase: "failed", reason: "not-running", asked: true, ssh: "ran" };
const DOWN = { ...NOT_BACK, ssh: "down" };
const NO_ANSWER = { ...NOT_BACK, reason: "not-connected", ssh: "no-answer" };
const CUT_OFF = { phase: "failed", reason: "failed", asked: true, cutOff: true, ssh: "ran" };

/**
 * An update of an engine on 0.2.60, this app connected to it; unless `looking`, it has begun. With
 * `stopsBots` its restart waits for no bot; with `down` neither version ran as it was pressed.
 */
function follow({ looking = false, stopsBots = false, down = false } = {}) {
  const said = Promise.withResolvers<CommandEnd>();
  const engine = { version: down ? null : ("0.2.60" as string | null) };
  const shown: EngineUpdateState[] = [];
  let signal!: AbortSignal;
  let begins!: () => void;
  const left = vi.fn();
  const update = updateOverSsh({
    from: "0.2.60",
    ...{ stopsBots, down },
    running: () => engine.version,
    command: (given, begin) => {
      signal = given;
      begins = () => begin(UPDATE_TIMEOUT_MS);
      return said.promise;
    },
    changed: () => shown.push(update.state),
    left,
  });
  if (!looking) begins();
  return {
    update,
    signal,
    begins,
    /** It has nothing more to say. */
    left,
    /** Every state shown, in order. */
    shown,
    /** The engine as this app's connection has it now: a version, or away. */
    async engine(version: string | null) {
      engine.version = version;
      update.look();
      await vi.advanceTimersByTimeAsync(0);
    },
    async answers(end: CommandEnd) {
      said.resolve(end);
      await vi.advanceTimersByTimeAsync(0);
    },
    async breaks() {
      said.reject(new Error("The connection ended."));
      await vi.advanceTimersByTimeAsync(0);
    },
    pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
  };
}

it("#5412: restarts as the engine goes, and is updated once the engine is back, to the version it came back on", async () => {
  const f = follow();
  expect(f.update.state).toEqual({ phase: "updating" });
  await f.engine(null);
  expect(f.update.state).toEqual({ phase: "restarting" });
  await f.answers({ updated: "0.3.0" });
  // Its update says it is done; the app says so only once it sees it.
  expect(f.update.state).toEqual({ phase: "restarting" });
  expect(f.update.over).toBe(false);
  await f.engine("0.3.1");
  expect(f.update.state).toEqual({ phase: "updated", from: "0.2.60", to: "0.3.1" });
  expect(f.update.over).toBe(true);
  expect(f.shown.map(({ phase }) => phase)).toEqual(["restarting", "updated"]);
  expect(vi.getTimerCount()).toBe(0);
});

it("#5412: does not say updated on a new version its update may still go back from", async () => {
  const f = follow();
  await f.engine(null);
  await f.engine("0.3.0");
  await f.pass(STAYS_MS - 1);
  expect(f.update.state).toEqual({ phase: "restarting" });
  await f.engine(null);
  await f.engine("0.2.60");
  await f.answers({ state: { phase: "rolled-back", version: "0.2.60", ssh: "ran" } });
  expect(f.update.state).toEqual({ phase: "rolled-back", version: "0.2.60", ssh: "ran" });
  expect(f.shown.some(({ phase }) => phase === "updated")).toBe(false);
});

it("#5412: with no answer, is updated once the engine has stayed on the new version", async () => {
  for (const cut of [false, true]) {
    const f = follow();
    if (cut) await f.breaks();
    await f.engine(null);
    await f.engine("0.3.0");
    expect(f.update.state).toEqual({ phase: "restarting" });
    await f.pass(STAYS_MS);
    expect(f.update.state).toEqual({ phase: "updated", from: "0.2.60", to: "0.3.0" });
    // A command that hangs is let go of.
    expect(f.signal.aborted).toBe(true);
  }
});

it("#5412: after a cut connection goes on looking, and offers another try only once none can be under way", async () => {
  const f = follow();
  await f.answers("cut");
  expect(f.update.state).toEqual({ phase: "updating" });
  await f.engine(null);
  await f.engine("0.2.60");
  await f.pass(UPDATE_TIMEOUT_MS - 1);
  expect(f.update.state).toEqual({ phase: "updating" });
  expect(f.update.over).toBe(false);
  await f.pass(1);
  expect(f.update.state).toEqual(CUT_OFF);
  expect(f.update.over).toBe(true);
});

it("#5412: says the engine isn't back after its wait, never that it is updated, and goes on looking", async () => {
  for (const [version, end] of [
    ["0.3.0", { phase: "updated", from: "0.2.60", to: "0.3.0" }],
    ["0.2.60", { phase: "rolled-back", version: "0.2.60", ssh: "ran" }],
  ] as const) {
    const f = follow();
    await f.engine(null);
    await f.pass(RESTART_WAIT_MS - 1);
    expect(f.update.state).toEqual({ phase: "restarting" });
    await f.pass(1);
    expect(f.update.state).toEqual(NOT_BACK);
    // Its update gave up on both versions: that is said in its place.
    await f.answers("down");
    expect(f.update.state).toEqual(DOWN);
    await f.pass(UPDATE_TIMEOUT_MS * 2);
    expect(f.update.state).toEqual(DOWN);
    expect(f.update.over).toBe(false);
    await f.engine(version);
    await f.pass(STAYS_MS);
    expect(f.update.state).toEqual(end);
  }
});

it("#5412: says so at once when its update gave up on both versions", async () => {
  const f = follow();
  await f.engine(null);
  await f.answers("down");
  expect(f.update.state).toEqual(DOWN);
  expect(f.update.over).toBe(false);
});

it("#5412: tried again with neither version running, it updates until its command answers, and is updated once the engine is back", async () => {
  const f = follow({ down: true });
  expect(f.update.down).toBeNull();
  // Nothing was there to restart: that it is away says nothing, however long it takes.
  await f.pass(RESTART_WAIT_MS * 2);
  expect(f.update.state).toEqual({ phase: "updating" });
  await f.answers({ updated: "0.3.0" });
  expect(f.update.state).toEqual({ phase: "restarting" });
  await f.pass(RESTART_WAIT_MS - 1);
  expect(f.update.state).toEqual({ phase: "restarting" });
  await f.pass(1);
  expect(f.update.state).toEqual(NOT_BACK);
  await f.engine("0.3.0");
  expect(f.update.state).toEqual({ phase: "updated", from: "0.2.60", to: "0.3.0" });
  expect(f.update.down).toBeNull();
});

it("#5412: tried again and neither version runs still, it is as it was; a cut connection says so once none can be under way", async () => {
  const same = follow({ down: true });
  await same.answers("down");
  expect(same.update.state).toEqual(DOWN);
  expect(same.update.down).toBe("0.2.60");
  await same.engine("0.2.60");
  expect(same.update.state).toEqual({ phase: "rolled-back", version: "0.2.60", ssh: "ran" });

  const cut = follow({ down: true });
  await cut.answers("cut");
  await cut.pass(UPDATE_TIMEOUT_MS - 1);
  expect(cut.update.state).toEqual({ phase: "updating" });
  await cut.pass(1);
  expect(cut.update.state).toEqual(DOWN);
});

it("#5412: knows that neither version runs until the engine is seen again, also over a try that failed", async () => {
  const f = follow();
  await f.engine(null);
  expect(f.update.down).toBeNull();
  await f.answers("down");
  expect(f.update.down).toBe("0.2.60");
  const again = follow({ down: true, looking: true });
  await again.answers({ state: { ...NO_ANSWER, ssh: "sign-in" } as EngineUpdateState });
  expect(again.update.over).toBe(true);
  expect(again.update.down).toBe("0.2.60");
  await again.engine("0.2.60");
  expect(again.update.down).toBeNull();
});

it("#5412: says that its restart stops bots for as long as it updates", async () => {
  const f = follow({ stopsBots: true });
  expect(f.update.state).toEqual({ phase: "updating", stopsBots: true });
  await f.engine(null);
  await f.engine("0.2.60");
  expect(f.update.state).toEqual({ phase: "updating", stopsBots: true });
});

it("#5412: before its update begins, a drop is no restart, the wait hasn't started, and an end without an answer ran nothing", async () => {
  const f = follow({ looking: true });
  await f.engine(null);
  await f.pass(UPDATE_TIMEOUT_MS * 2);
  await f.engine("0.2.60");
  expect(f.shown).toEqual([]);
  f.begins();
  await f.pass(UPDATE_TIMEOUT_MS - 1);
  expect(f.update.over).toBe(false);
  await f.pass(1);
  expect(f.update.state).toEqual(CUT_OFF);

  const broken = follow({ looking: true });
  await broken.breaks();
  expect(broken.update.state).toEqual(NO_ANSWER);
  expect(broken.update.over).toBe(true);
});

it("#5412: is put away with nothing said when nothing was run", async () => {
  const f = follow({ looking: true });
  await f.answers("not-run");
  expect(f.left).toHaveBeenCalledOnce();
  expect(f.update.over).toBe(true);
  expect(f.shown).toEqual([]);
});

it("#5412: an engine no service runs is on the new version the next time it starts", async () => {
  const f = follow();
  await f.answers({ updated: "0.3.0" });
  expect(f.update.state).toEqual({
    ...{ phase: "updated", from: "0.2.60", to: "0.3.0" },
    atNextStart: true,
  });
});

it("#5412: ends as the command says, until the engine is on another version all the same", async () => {
  const ends = [
    { phase: "failed", reason: "busy", asked: true, ssh: "ran" },
    { phase: "rolled-back", version: "0.2.60", ssh: "ran" },
    { phase: "current", current: "0.2.60", asked: true },
  ] as const;
  for (const state of ends) {
    const f = follow();
    await f.answers({ state });
    await f.engine(null);
    await f.pass(UPDATE_TIMEOUT_MS);
    await f.engine("0.2.60");
    expect(f.update.state).toEqual(state);
    expect(f.shown).toEqual([state]);
    expect(f.left).not.toHaveBeenCalled();
    await f.engine("0.3.0");
    expect(f.left).toHaveBeenCalledOnce();
  }
  // The other version was there before the command answered.
  const late = follow();
  await late.engine("0.3.0");
  await late.answers({ state: ends[2] });
  expect(late.left).toHaveBeenCalledOnce();
  // One that is done says so once, and isn't put away by the version it names.
  const done = follow();
  await done.answers({ updated: "0.3.0" });
  expect(done.update.state).toMatchObject({ atNextStart: true });
  await done.engine("0.3.0");
  expect(done.left).toHaveBeenCalledOnce();
  const updated = follow();
  await updated.engine("0.3.0");
  await updated.answers({ updated: "0.3.0" });
  await updated.engine("0.3.0");
  expect(updated.update.state).toMatchObject({ phase: "updated" });
  expect(updated.left).not.toHaveBeenCalled();
});

it("#5412: stopped, it lets go of the command and its waits, and shows nothing more", async () => {
  const f = follow();
  await f.engine(null);
  f.update.stop();
  expect(f.signal.aborted).toBe(true);
  await f.breaks();
  await f.engine("0.3.0");
  expect(vi.getTimerCount()).toBe(0);
  expect(f.shown).toEqual([{ phase: "restarting" }]);
});
