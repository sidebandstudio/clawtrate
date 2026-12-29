import { describe, expect, it, vi } from "vitest";
import { ENGINE_PROTOCOL } from "../src/index.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { testRecord } from "./helpers.ts";
import { connect, manualClock, owner, serve, type Frame } from "./socket.ts";

// A second credential that may read and operate but not manage.
const OPERATOR = "operator-secret-7a2d-41c9-9e0b-6f3a";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === OPERATOR
        ? ["read", "operate"]
        : real.credentialScopes(credential, ownerSecret),
  };
});

const CHECK_IN = {
  botId: "bot-1",
  name: "Morning",
  text: "Plan the day.",
  schedule: { kind: "every", ms: 3_600_000, anchor: 0 },
};

describe("check-ins on the wire", () => {
  it("a caller without manage cannot make one; reads are answered and unknown ones refused", async () => {
    const record = testRecord();
    const { port } = await serve(record);
    const operator = await connect(port);
    operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
    expect(await operator.next()).toMatchObject({ t: "welcome", scopes: ["read", "operate"] });
    operator.send({ t: "command", id: "c1", kind: "checkin.create", payload: CHECK_IN });
    expect(await operator.next()).toEqual({
      t: "result",
      id: "c1",
      ok: false,
      reason: "not allowed",
    });

    const person = await owner(port);
    person.send({ t: "command", id: "c2", kind: "checkin.create", payload: CHECK_IN });
    const made = (await person.next()) as Frame & { made: string[] };
    expect(made).toMatchObject({ t: "result", ok: true });
    const checkInId = made.made[0];

    operator.send({ t: "read", id: "r1", kind: "checkins.list", payload: { botId: "bot-1" } });
    expect(await operator.next()).toMatchObject({
      t: "answer",
      id: "r1",
      ok: true,
      value: { checkIns: [{ id: checkInId, name: "Morning", enabled: true }], next: null },
    });
    // Running one now is operating it.
    operator.send({ t: "command", id: "c3", kind: "checkin.run", payload: { checkInId } });
    expect(await operator.next()).toMatchObject({ t: "result", id: "c3", ok: true });
    operator.send({ t: "read", id: "r2", kind: "checkin.runs", payload: { checkInId } });
    expect(await operator.next()).toMatchObject({
      t: "answer",
      ok: true,
      value: { runs: [{ status: "sent" }], next: null },
    });
    // Every routine's runs read at the same scope as one routine's.
    operator.send({ t: "read", id: "r4", kind: "checkins.runs", payload: {} });
    expect(await operator.next()).toMatchObject({
      t: "answer",
      id: "r4",
      ok: true,
      value: { runs: [{ checkInId, name: "Morning", botId: "bot-1", status: "sent" }], next: null },
    });
    // The scheduler's own read is not open to a client.
    operator.send({ t: "read", id: "r3", kind: "checkins.due", payload: { now: 0 } });
    expect(await operator.next()).toEqual({
      t: "answer",
      id: "r3",
      ok: false,
      reason: "unknown read",
    });
  });
});

it("#6513: a second device sees the next actual run and needs manage to skip or undo", async () => {
  const clock = manualClock();
  const { port } = await serve(testRecord(), { clock });
  const person = await owner(port);
  const operator = await connect(port);
  operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
  expect(await operator.next()).toMatchObject({ t: "welcome" });
  person.send({ t: "command", id: "create", kind: "checkin.create", payload: CHECK_IN });
  const [checkInId] = (await person.next()).made as string[];
  const slot = CHECK_IN.schedule.ms;
  const payload = { checkInId, slot, skip: true, ifChange: checkInId };
  const skip = { t: "command", kind: "checkin.skip", payload };
  operator.send({ ...skip, id: "denied" });
  expect(await operator.next()).toMatchObject({ ok: false, reason: "not allowed" });
  person.send({ ...skip, id: "skip" });
  const [ifChange] = (await person.next()).made as string[];
  operator.send({ t: "read", id: "get", kind: "checkin.get", payload: { checkInId } });
  expect(await operator.next()).toMatchObject({
    value: { nextRunAt: 2 * slot, skipAt: slot, changeId: ifChange, skipAction: "undo" },
  });
  clock.jump(slot);
  operator.send({ t: "read", id: "list", kind: "checkins.list", payload: {} });
  expect(await operator.next()).toMatchObject({
    value: { checkIns: [{ nextRunAt: 2 * slot, skipAt: slot, skipAction: "skip" }] },
  });
  clock.jump(-slot);
  const undo = { ...skip, payload: { ...payload, skip: false, ifChange } };
  operator.send({ ...undo, id: "denied-undo" });
  expect(await operator.next()).toMatchObject({ ok: false, reason: "not allowed" });
  person.send({ ...undo, id: "undo" });
  expect(await person.next()).toMatchObject({ ok: true });
});

it("#6513: a schedule edit on the wire cannot supply an exception", async () => {
  const { port } = await serve(testRecord(), { clock: manualClock() });
  const person = await owner(port);
  person.send({ t: "command", id: "create", kind: "checkin.create", payload: CHECK_IN });
  const [checkInId] = (await person.next()).made as string[];
  const schedule = { ...CHECK_IN.schedule, ms: 2 * CHECK_IN.schedule.ms };
  const payload = { checkInId, schedule, skipAt: schedule.ms, ifChange: checkInId };
  person.send({ t: "command", id: "edit", kind: "checkin.update", payload });
  expect(await person.next()).toMatchObject({ ok: true });
  person.send({ t: "read", id: "get", kind: "checkin.get", payload: { checkInId } });
  const { value } = await person.next();
  expect(value).toMatchObject({ nextRunAt: schedule.ms });
  expect(value).not.toHaveProperty("skipAt");
});

it("#3606: only a manager can read the routine made by a successful create command", async () => {
  const { port } = await serve(testRecord());
  const person = await owner(port);
  person.send({ t: "command", id: "create", kind: "checkin.create", payload: CHECK_IN });
  const { made } = (await person.next()) as Frame & { made: string[] };
  person.send({
    t: "command",
    id: "pause",
    kind: "checkin.disable",
    payload: { checkInId: made[0] },
  });
  expect(await person.next()).toMatchObject({ ok: true });
  person.send({ t: "command", id: "bad", kind: "checkin.create", payload: {} });
  expect(await person.next()).toMatchObject({ ok: false });
  const ask = (commandId: string) => ({
    t: "read",
    id: commandId,
    kind: "checkin.created",
    payload: { commandId },
  });
  for (const commandId of ["create", "pause", "bad", "missing"]) {
    person.send(ask(commandId));
    expect(await person.next()).toMatchObject({
      t: "answer",
      ok: true,
      value: commandId === "create" ? made[0] : null,
    });
  }
  const operator = await connect(port);
  operator.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: OPERATOR });
  expect(await operator.next()).toMatchObject({ t: "welcome" });
  operator.send(ask("create"));
  expect(await operator.next()).toMatchObject({ ok: false, reason: "not allowed" });
});
