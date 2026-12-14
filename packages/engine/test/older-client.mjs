// An app's engine client as it was released, run from that release's own sources (copied beside
// them by older-clients.connected.ts): it says hello as that app did, follows one task, and answers
// lines on stdin with JSON lines on stdout. Nothing here is the current client's.
//   look         what the conversation draws: history, the outbox, and each run
//   stop <run>   the app's Stop of a run
//   again <id>   the app's Try again of a message; refused by the app itself before anything is
//                sent, it says so by the release's own refusal (`NOT_TO_RETRY`), not by its words
//   sent         every frame the app has sent, by `t` and `kind`
import { createInterface } from "node:readline";
import { WebSocket } from "ws";
import { NOT_TO_RETRY } from "./packages/engine-client/src/commands/retry.ts";
import { createEngineClient, createEngineSession } from "./packages/engine-client/src/index.ts";

const [url, credential, taskId] = process.argv.slice(2);
const sent = [];
const client = createEngineClient({
  credential,
  open(at) {
    const socket = new WebSocket(at);
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      const frame = JSON.parse(data);
      sent.push({ t: frame.t, ...(frame.kind === undefined ? {} : { kind: frame.kind }) });
      send(data);
    };
    return socket;
  },
});
const session = createEngineSession(client);
const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const look = () => {
  const transcript = client.state.transcripts[taskId];
  if (transcript === undefined) return null;
  return {
    history: transcript.items.map((item) => item.id),
    outbox: transcript.outbox.map((message) => message.id),
    runs: transcript.runs.map((run) => ({
      id: run.id,
      state: run.state,
      anchor: run.anchorItemId,
    })),
  };
};

await client.connect({ url });
await session.apply({ type: "openSession", key: taskId });
out({ ready: true });
for await (const line of createInterface({ input: process.stdin })) {
  const [what, arg] = line.split(" ");
  try {
    if (what === "look") out({ look: look() });
    else if (what === "sent") out({ sent });
    else if (what === "stop") {
      await session.apply({ type: "stopRun", key: taskId, runId: arg });
      out({ done: true });
    } else if (what === "again") {
      try {
        await session.apply({ type: "sendAgain", key: taskId, messageId: arg });
        out({ done: true });
      } catch (error) {
        out({
          refused:
            error instanceof Error && error.message === NOT_TO_RETRY ? "not-to-retry" : "other",
        });
      }
    } else out({ error: `Unknown line: ${line}` });
  } catch (error) {
    out({ error: error instanceof Error ? error.message : String(error) });
  }
}
client.stop();
