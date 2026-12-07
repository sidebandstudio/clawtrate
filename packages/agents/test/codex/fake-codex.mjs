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
  }
});
