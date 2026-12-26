// What became of a message whose answer was lost (`message.settle`): in its chat, or closed so that
// it can't come any more. Who may ask is with who may write (`who-writes.test.ts`).
import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";
import { COMMAND_SCOPES, ENGINE_PROTOCOL } from "../src/index.ts";
import { MESSAGE_NOT_SETTLEABLE, MESSAGE_SETTLED } from "../src/turns/settle.ts";
import { callSettleIdOf, messageSettleIdOf } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { createTask, taskIdOf, testRecord } from "./helpers.ts";
import { connect, owner, serve, type Peer } from "./socket.ts";

const READER = "reader-for-message-settles";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === READER ? ["read"] : real.credentialScopes(credential, ownerSecret),
  };
});

const sendId = () => `message-send:${randomBytes(16).toString("hex")}`;
const NOT = { refused: MESSAGE_NOT_SETTLEABLE };

async function setup() {
  const record = testRecord();
  const taskId = taskIdOf(createTask(record, "created"));
  const other = taskIdOf(createTask(record, "created too"));
  const { port } = await serve(record);
  const app = await owner(port);
  const ask = async (kind: string, id: string, payload: object, peer: Peer = app) => {
    peer.send({ t: "command", id, kind, payload });
    for (;;) {
      const frame = await peer.next();
      if (frame.t === "result" && frame.id === id)
        return frame.ok ? (frame.made as string[]) : { refused: frame.reason };
    }
  };
  return {
    ...{ port, record, taskId, other, ask },
    receipt: (id: string) => record.view((state) => state.receipt(id)),
    texts: (of = taskId) => record.snapshot(of).messages.map(({ text }) => text),
    head: () => record.snapshot(taskId).sequence,
    send: (id: string, text = "Hi", to = taskId) => ask("message.send", id, { taskId: to, text }),
    settle: (commandId: unknown, of = taskId, id = messageSettleIdOf(String(commandId))) =>
      ask("message.settle", id, { taskId: of, commandId }),
  };
}

it("#5864: a message settled before it came is refused when it does, and the same words go under a new id", async () => {
  const { send, settle, receipt, texts, head } = await setup();
  const id = sendId();
  const before = head();
  expect(await settle(id)).toEqual([]);
  expect(await settle(id)).toEqual([]);
  expect(head()).toBe(before);
  expect(receipt(id)).toMatchObject({ kind: "message.settled", status: "refused" });
  expect(await send(id)).toEqual({ refused: MESSAGE_SETTLED });
  expect(texts()).toEqual([]);
  expect(await send(sendId())).toEqual([expect.any(String), expect.any(String)]);
  expect(texts()).toEqual(["Hi"]);
});

it("#5864: settling a message its chat has names it, changes nothing, and says the same again", async () => {
  const { send, settle, texts } = await setup();
  const id = sendId();
  const [messageId] = (await send(id)) as string[];
  expect(await settle(id)).toEqual([messageId]);
  expect(await settle(id)).toEqual([messageId]);
  expect(await send(id)).toContain(messageId);
  expect(texts()).toEqual(["Hi"]);
});

it("#5864: a message the engine refused is in no chat, and keeps its refusal", async () => {
  const { ask, settle, taskId, texts } = await setup();
  const id = sendId();
  const send = () => ask("message.send", id, { taskId, text: "" });
  const refused = await send();
  expect(refused).toHaveProperty("refused");
  expect(await settle(id)).toEqual([]);
  expect(await send()).toEqual(refused);
  expect(texts()).toEqual([]);
});

it("#5864: a message is settled in its own chat alone, also once it was settled there", async () => {
  const { send, settle, other, receipt } = await setup();
  const id = sendId();
  const [messageId] = (await send(id)) as string[];
  expect(await settle(id, other)).toEqual(NOT);
  expect(receipt(messageSettleIdOf(id))).toBeUndefined();
  expect(await settle(id)).toEqual([messageId]);
  expect(await settle(id, other)).toEqual(NOT);
  expect(await settle(id, "no such chat")).toEqual(NOT);
});

it("#5864: a message sent once more under its id is answered in its own chat alone", async () => {
  const { send, other, texts } = await setup();
  const id = sendId();
  const made = await send(id);
  expect(await send(id, "Hi", other)).toEqual(NOT);
  expect(texts(other)).toEqual([]);
  expect(await send(id)).toEqual(made);
  expect(texts()).toEqual(["Hi"]);
});

it("#5864: in an archived or a deleted chat nothing is settled", async () => {
  const { ask, settle, taskId, receipt } = await setup();
  const id = sendId();
  await ask("task.archive", "archive", { taskId });
  expect(await settle(id)).toEqual(NOT);
  await ask("task.restore", "restore", { taskId });
  // The refusal wasn't kept: it is the chat's, not the message's.
  expect(await settle(id)).toEqual([]);
  const next = sendId();
  await ask("task.delete", "delete", { taskId });
  expect(await settle(next)).toEqual(NOT);
  expect(receipt(next)).toBeUndefined();
});

it("#5864: only a message's own id can be settled, under the one id made from it", async () => {
  const { send, settle, receipt } = await setup();
  const id = sendId();
  const own = messageSettleIdOf(id);
  const call = `call-start:${"a".repeat(32)}`;
  for (const each of [undefined, "", "older", "message-send:xyz", call, own, sendId()])
    expect(await settle(each, undefined, own)).toEqual(NOT);
  expect(await settle(id, undefined, "any")).toEqual(NOT);
  expect(await settle(id, undefined, messageSettleIdOf(sendId()))).toEqual(NOT);
  expect(receipt(own)).toBeUndefined();
  expect(receipt(id)).toBeUndefined();
  // One sent under an older id goes as ever.
  expect(await send("older")).toHaveLength(2);
  expect(await settle("older", undefined, own)).toEqual(NOT);
});

it("#5864: a message's id and its settle's are taken by nothing else", async () => {
  const { ask, taskId, receipt } = await setup();
  const id = sendId();
  for (const reserved of [id, messageSettleIdOf(id)]) {
    expect(await ask("task.create", reserved, { botId: "bot-1" })).toEqual({
      refused: "reserved id",
    });
    expect(receipt(reserved)).toBeUndefined();
  }
  const settling = { taskId, commandId: id };
  expect(
    await ask("message.settle", callSettleIdOf(`call-start:${"a".repeat(32)}`), settling),
  ).toEqual({ refused: "reserved id" });
});

for (const occupied of ["send", "settle"]) {
  it(`#5864: another kind's receipt under a message's ${occupied} id is neither told nor changed`, async () => {
    const { record, send, settle, receipt } = await setup();
    const id = sendId();
    const old = occupied === "send" ? id : messageSettleIdOf(id);
    record.commit({ id: old, kind: "task.create", payload: { botId: "bot-1" }, at: 2000 });
    const kept = receipt(old);
    expect(kept?.made).toHaveLength(1);
    if (occupied === "send") expect(await send(id)).toEqual(NOT);
    expect(await settle(id)).toEqual(NOT);
    expect(receipt(old)).toEqual(kept);
  });
}

it("#5864: settling needs what sending does, also for one settled before", async () => {
  expect(COMMAND_SCOPES["message.settle"]).toBe(COMMAND_SCOPES["message.send"]);
  const { port, ask, send, settle, taskId, receipt } = await setup();
  const reader = await connect(port);
  reader.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: READER });
  expect(await reader.next()).toMatchObject({ t: "welcome", scopes: ["read"] });
  const id = sendId();
  const [messageId] = (await send(id)) as string[];
  const reads = () =>
    ask("message.settle", messageSettleIdOf(id), { taskId, commandId: id }, reader);
  expect(await reads()).toEqual({ refused: "not allowed" });
  expect(receipt(messageSettleIdOf(id))).toBeUndefined();
  expect(await settle(id)).toEqual([messageId]);
  expect(await reads()).toEqual({ refused: "not allowed" });
});
