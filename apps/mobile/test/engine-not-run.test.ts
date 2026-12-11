// A failed turn's card in a chat on iPhone on the engine, against a real engine in this process with
// its scripted agent, as the desktop's tests run it: "couldn't run" comes only from the engine's
// `handed`; the card offers Try again from what the engine holds, which sends the message again
// with its file by the id the engine holds it under; Dismiss removes the message that never ran,
// held to the engine the chat was opened on. The card's presses are in engine-not-run-card.test.ts.
// Every name and text is invented.

import { randomUUID } from "node:crypto";
import { AttachmentStore, validateAttachmentMeta } from "@clawtrate/core";
import { createEngineSession } from "@clawtrate/engine-client";
import { describe, expect, it } from "vitest";
import {
  bot,
  engine,
  peer,
  stamp,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { endingRows, type TurnErrorRow } from "../src/presentation/endings.ts";

type ScriptStep = Parameters<typeof engine>[0][number][number];
const NOTES = Buffer.from("Water the beds on Tuesday.\n");
const FAIL: ScriptStep[] = [
  { type: "end", outcome: "failed", failure: { kind: "other", message: "It broke." } },
];
const ANSWER: ScriptStep[] = [{ type: "say", pieces: ["Done."] }];

/** The phone's store of a person's files, as its attach button keeps them. */
class PhoneStore extends AttachmentStore {
  constructor() {
    super({ newId: randomUUID, maxTotalBytes: 16 * 1024 * 1024 });
  }
  override check(meta: { fileName: unknown; mimeType: unknown }) {
    return validateAttachmentMeta(meta.fileName, meta.mimeType);
  }
}

/**
 * A task whose first message, with a file, gets the first of `turns`; `start: false` makes the
 * agent's program not start for it. `session` is the phone's, with its own store of files.
 */
async function failed(turns: ScriptStep[][], start: boolean) {
  const { address, agent } = await engine(turns);
  if (!start) {
    const open = agent.openSession.bind(agent);
    let refuse = true;
    agent.openSession = (input) => {
      if (!refuse) return open(input);
      refuse = false;
      return Promise.reject(new Error("The program didn't start."));
    };
  }
  const me = await peer(address);
  const botId = await bot(me);
  const store = new PhoneStore();
  const session = createEngineSession(me.client, { attachments: store });
  const { key } = await session.apply({ type: "newTask", botId, label: "Plan" });
  await session.apply({ type: "openSession", key });
  const file = store.add({ fileName: "notes.txt", mimeType: "text/plain" }, NOTES.byteLength, () =>
    NOTES.toString("base64"),
  ).id;
  const { messageId } = await session.apply({
    type: "sendMessage",
    key,
    text: "Look at these",
    mode: "auto",
    attachmentIds: [file],
  });
  const turn = await until(me.client, () => {
    const found = me.client.record(key)?.turns.find((each) => each.messageId === messageId);
    return found?.status === "failed" && found;
  });
  return { me, session, key, messageId, turn };
}

/** The failed turn's card as the chat draws it, on the engine or as a gateway's would be. */
function card(me: Peer, key: string, runId: string, engine = true): TurnErrorRow | undefined {
  const transcript = me.client.state.transcripts[key]!;
  const run = transcript.runs.find((each) => each.id === runId)!;
  return endingRows(run, transcript, "Ada", true, [], engine ? "Garden Mac" : undefined).find(
    (row): row is TurnErrorRow => row.kind === "turn-error",
  );
}

const persons = (me: Peer, key: string) =>
  me.client.record(key)?.messages.filter((message) => message.role === "person") ?? [];
const frames = (me: Peer, kind: string) =>
  me.sockets.flatMap((socket) => socket.sent).filter((frame) => frame.kind === kind);

describe("a failed turn's card on the engine, on iPhone", () => {
  it("is the ordinary failed card when the engine handed the message on; its Try again sends the file by id", async () => {
    const { me, session, key, messageId, turn } = await failed([FAIL, ANSWER], true);
    expect(turn.handed).toBe(true);
    const row = card(me, key, turn.id)!;
    expect(row.title).toBe("Ada couldn't finish this turn");
    expect(row).toMatchObject({ tryAgain: "offered", releases: false, notes: "" });
    const [held] = persons(me, key)[0]!.files;
    // What the card's Try again sends for it (engine-not-run-card.test.ts).
    await session.apply({ type: "sendAgain", key, messageId });
    expect(frames(me, "message.send").at(-1)!.payload).toMatchObject({ files: [held!.id] });
    await until(me.client, () => persons(me, key).length === 2);
  });

  it("says it couldn't run only when the engine never handed the message on; Try again sends it again by id", async () => {
    const { me, session, key, messageId, turn } = await failed([ANSWER], false);
    expect(turn.handed).toBe(false);
    const row = card(me, key, turn.id)!;
    expect(row.title).toBe("This message didn't run");
    expect(row).toMatchObject({ tryAgain: "offered", releases: true, notes: "" });
    // A gateway's card reads what this device still holds of the file: none, so no Try again.
    expect(card(me, key, turn.id, false)).toMatchObject({ tryAgain: null, releases: false });
    const [held] = persons(me, key)[0]!.files;
    await session.apply({ type: "retryNotRun", key, runId: turn.id, stamp: stamp(me.client) });
    expect(frames(me, "message.send").at(-1)!.payload).toMatchObject({ files: [held!.id] });
    await until(
      me.client,
      () => persons(me, key).length === 1 && persons(me, key)[0]!.id !== messageId,
    );
  });

  it("removes the message that never ran on Dismiss, only on the engine the chat was opened on", async () => {
    const { me, session, key, turn } = await failed([ANSWER], false);
    const dismiss = { type: "dismissNotRun", key, runId: turn.id } as const;
    await expect(
      session.apply({ ...dismiss, stamp: { gatewayId: "another", target: 0 } }),
    ).rejects.toThrow();
    expect(frames(me, "message.delete")).toEqual([]);
    await session.apply({ ...dismiss, stamp: stamp(me.client) });
    await until(me.client, () => persons(me, key).length === 0);
  });
});
