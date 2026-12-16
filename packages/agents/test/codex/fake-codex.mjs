#!/usr/bin/env node
// A made-up stand-in for `codex app-server`, for the one test that runs a real child process: it
// answers the handshake and a new conversation with fixed replies. The conversation's id says the
// folder it was started in and whether the tool server's token arrived, never the token itself.
import { createInterface } from "node:readline";

if (process.argv[2] !== "app-server") process.exit(2);
const reply = (frame) => process.stdout.write(`${JSON.stringify(frame)}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method } = JSON.parse(line);
  if (method === "initialize") {
    reply({
      id,
      result: { userAgent: "fake/0", codexHome: "", platformFamily: "unix", platformOs: "fake" },
    });
  } else if (method === "thread/start") {
    const token = process.env.CLAWTRATE_TOOL_SERVER_TOKEN ? "token" : "no token";
    reply({ id, result: { thread: { id: `${process.cwd()} with ${token}` } } });
  } else if (method === "turn/start" && process.env.FAKE_CODEX_LINE_CHARS) {
    // A line longer than any it should send, a mebibyte at a time, with no end; then it waits.
    const piece = "x".repeat(1024 * 1024);
    let left = Number(process.env.FAKE_CODEX_LINE_CHARS);
    const more = () => {
      while (left > 0) {
        const part = piece.slice(0, Math.min(left, piece.length));
        left -= part.length;
        if (!process.stdout.write(part)) return void process.stdout.once("drain", more);
      }
      setInterval(() => {}, 60_000);
    };
    more();
  }
});
