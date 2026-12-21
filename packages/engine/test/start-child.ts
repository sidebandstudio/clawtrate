// Run by start.test.ts in a home of its own, with no agents.
import { startEngine } from "../src/start.ts";

// With the app's arguments, read the owner's secret from its pipe and stop on end of input.
if (process.argv[2] === "--home") {
  const { runEngine } = await import("../src/bin.ts");
  const { closed } = await runEngine({
    argv: process.argv.slice(2),
    agents: new Map(),
    env: {},
    stdin: process.stdin,
    stdout: process.stdout,
  });
  await closed;
  process.exit(0);
}

// The lock test asks for a normal close ("close") or an exit with the home still held ("exit").
const [home = "", ending = "close"] = process.argv.slice(2);
try {
  const engine = await startEngine({
    home,
    ownerSecret: "child-secret-7d2e-41a9-b6c3-0f8e5a",
    agents: new Map(),
    env: {},
  });
  process.stdout.write("started\n");
  if (ending === "close") await engine.close();
} catch (error) {
  process.stdout.write(`${error instanceof Error ? error.name : "Error"}\n`);
}
process.exit(0);
