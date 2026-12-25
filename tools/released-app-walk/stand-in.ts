// A stand-in for the model behind Claude Code: no account and no real key. `standInApi` answers its
// requests on 127.0.0.1, and `standInProgram` is a script in the program's place that says it is
// signed in and runs the program against that address.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

export const ANSWER =
  "Hello! I can keep lists, sort files, look things up and remind you of things. What is first?";
/** Before the first word, and between the words: about what a person waits for. */
const FIRST_MS = 4_000;
const WORD_MS = 120;

interface Asked {
  model?: string;
  stream?: boolean;
  tools?: { name?: string }[];
}

export async function standInApi(log: (line: string) => void): Promise<string> {
  const server = createServer((req, res) => {
    void (async () => {
      let raw = "";
      for await (const piece of req) raw += String(piece);
      const path = (req.url ?? "").split("?")[0]!;
      if (req.method !== "POST" || path !== "/v1/messages") {
        res.writeHead(404, { "content-type": "application/json" }).end("{}");
        return;
      }
      const asked = JSON.parse(raw) as Asked;
      const conversation = (asked.tools ?? []).length > 0;
      log(`model asked (${conversation ? "the chat" : "something short"})`);
      const text = conversation ? ANSWER : "First hello";
      const usage = { input_tokens: 1, output_tokens: 1 };
      const message = {
        ...{ id: "msg_standin", type: "message", role: "assistant", model: asked.model },
        ...{ stop_sequence: null, usage },
      };
      if (conversation) await sleep(FIRST_MS);
      if (asked.stream !== true) {
        const whole = { ...message, content: [{ type: "text", text }], stop_reason: "end_turn" };
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(whole));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      const send = (event: { type: string }) =>
        res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      const delta = (words: string) => ({ type: "text_delta", text: words });
      send({
        type: "message_start",
        message: { ...message, content: [], stop_reason: null },
      } as never);
      send({
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "" },
      } as never);
      for (const word of text.split(/(?<= )/)) {
        send({ type: "content_block_delta", index: 0, delta: delta(word) } as never);
        if (conversation) await sleep(WORD_MS);
      }
      send({ type: "content_block_stop", index: 0 } as never);
      const stop = { stop_reason: "end_turn", stop_sequence: null };
      send({ type: "message_delta", delta: stop, usage: { output_tokens: 1 } } as never);
      send({ type: "message_stop" });
      res.end();
    })().catch((error: unknown) => {
      log(`stand-in: ${error instanceof Error ? error.message : String(error)}`);
      res.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** The script put where the program was; `real` is where the program went. */
export const standInProgram = (real: string, address: string): string => `#!/bin/bash
if [ "$1 $2" = "auth status" ]; then
  echo '{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"pro"}'
  exit 0
fi
export ANTHROPIC_BASE_URL='${address}' ANTHROPIC_API_KEY='stand-in'
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 DISABLE_AUTOUPDATER=1
exec '${real}' "$@"
`;
