import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";
import { COMMAND_SCOPES, ENGINE_PROTOCOL } from "../src/index.ts";
import { CALL_NOT_SETTLEABLE, CALL_SETTLED } from "../src/calls/record.ts";
import { callSettleIdOf, settleIdOf } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Peer } from "./socket.ts";

const READER = "reader-for-call-settles";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === READER ? ["read"] : real.credentialScopes(credential, ownerSecret),
  };
});

const startId = () => `call-start:${randomBytes(16).toString("hex")}`;

async function setup() {
  const record = testRecord();
  const taskId = taskIdOf(createTask(record, "created"));
  const { port } = await serve(record);
  const app = await owner(port);
  const ask = async (kind: string, id: string, payload: object, peer: Peer = app) => {
    peer.send({ t: "command", id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "result" && frame.id === id)
        return frame.ok ? frame.made : { refused: frame.reason };
    }
  };
  return {
    port,
    record,
    ask,
    receipt: (id: string) => record.view((state) => state.receipt(id)),
    start: (id: string) => ask("call.start", id, { taskId, speech: "local" }),
    settle: (commandId: string, id = callSettleIdOf(commandId), peer?: Peer) =>
      ask("call.settle", id, { commandId }, peer),
  };
}

it("#3535: settling a taken start returns just its call, leaves it live and repeats the answer", async () => {
  const { start, settle, record } = await setup();
  const id = startId();
  const made = await start(id);
  expect(made).toEqual([expect.any(String)]);
  const before = record.view((state) => state.liveCalls());
  expect(before.map((call) => call.id)).toEqual(made);
  expect(await settle(id)).toEqual(made);
  expect(await settle(id)).toEqual(made);
  expect(record.view((state) => state.liveCalls())).toEqual(before);
});

it("#3535: settling a refused start leaves its refusal and the other call alone", async () => {
  const { start, settle, record } = await setup();
  const live = await start("old-random-id");
  const id = startId();
  const refused = await start(id);
  expect(refused).toHaveProperty("refused");
  expect(await settle(id)).toEqual([]);
  expect(await start(id)).toEqual(refused);
  expect(record.view((state) => state.liveCalls().map((call) => call.id))).toEqual(live);
});

it("#3535: settling twice before a call arrives refuses the late start with its own line", async () => {
  const { start, settle, receipt, record } = await setup();
  const id = startId();
  expect(await settle(id)).toEqual([]);
  expect(await settle(id)).toEqual([]);
  expect(receipt(id)).toMatchObject({ kind: "call.settled", status: "refused" });
  expect(await start(id)).toEqual({ refused: CALL_SETTLED });
  expect(record.view((state) => state.liveCalls())).toEqual([]);
});

it("#3535: a call settle can only name the matching start, never its own, unrelated or reserved ids", async () => {
  const { start, settle, receipt } = await setup();
  const id = startId();
  const own = callSettleIdOf(id);
  const importId = `import-start:${"a".repeat(32)}`;
  for (const other of [
    "",
    "legacy",
    "call-start:xyz",
    "report:1",
    "effect:1",
    importId,
    settleIdOf(importId),
    own,
    startId(),
  ]) {
    expect(await settle(other, own)).toEqual({ refused: CALL_NOT_SETTLEABLE });
    expect(receipt(other)).toBeUndefined();
    expect(receipt(own)).toBeUndefined();
  }
  const legacy = await start("legacy");
  expect(legacy).toEqual([expect.any(String)]);
  expect(await settle("legacy", own)).toEqual({ refused: CALL_NOT_SETTLEABLE });
  expect(await start("legacy")).toEqual(legacy);
  const taken = receipt("created");
  expect(await settle(id, "created")).toEqual({ refused: CALL_NOT_SETTLEABLE });
  expect(receipt("created")).toEqual(taken);
  expect(receipt(id)).toBeUndefined();
});

it("#3535: call ids are reserved, and replaying a settle for another target cannot reveal a call", async () => {
  const { start, settle, receipt, ask } = await setup();
  const id = startId();
  const own = callSettleIdOf(id);
  for (const reserved of [id, own]) {
    expect(await ask("task.create", reserved, { botId: "bot-1" })).toEqual({
      refused: "reserved id",
    });
    expect(receipt(reserved)).toBeUndefined();
  }
  const made = await start(id);
  expect(await settle(id)).toEqual(made);
  const other = startId();
  expect(await settle(other, own)).toEqual({ refused: CALL_NOT_SETTLEABLE });
  expect(receipt(other)).toBeUndefined();
  expect(await settle(id)).toEqual(made);
});

for (const occupied of ["start", "settle"]) {
  it(`#3535: another kind's old receipt under a call ${occupied} id is neither returned nor changed`, async () => {
    const { start, settle, record, receipt } = await setup();
    const id = startId();
    const old = occupied === "start" ? id : callSettleIdOf(id);
    record.commit({ id: old, kind: "task.create", payload: { botId: "bot-1" }, at: 2000 });
    const kept = receipt(old);
    expect(kept?.made).toHaveLength(1);
    if (occupied === "start") expect(await start(id)).toEqual({ refused: CALL_NOT_SETTLEABLE });
    expect(await settle(id)).toEqual({ refused: CALL_NOT_SETTLEABLE });
    expect(receipt(old)).toEqual(kept);
    if (occupied === "settle") expect(receipt(id)).toBeUndefined();
  });
}

it("#3535: settling a call needs operate, even on a repeat", async () => {
  expect(COMMAND_SCOPES["call.settle"]).toBe("operate");
  const { port, start, settle, receipt } = await setup();
  const reader = await connect(port);
  reader.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: READER });
  expect(await reader.next()).toMatchObject({ t: "welcome", scopes: ["read"] });
  const id = startId();
  const made = await start(id);
  expect(await settle(id, callSettleIdOf(id), reader)).toEqual({ refused: "not allowed" });
  expect(receipt(callSettleIdOf(id))).toBeUndefined();
  expect(await settle(id)).toEqual(made);
  expect(await settle(id, callSettleIdOf(id), reader)).toEqual({ refused: "not allowed" });
});
