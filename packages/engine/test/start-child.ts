// Run by start.test.ts as a process of its own: starts an engine in the home it is given, with no
// agents, says "started" or the name of the error that refused it, then closes the engine
// ("close") or ends without closing it ("exit").
import { startEngine } from "../src/start.ts";

const [home = "", ending = "close"] = process.argv.slice(2);
try {
  const engine = await startEngine({
    home,
    ownerSecret: "child-secret-7d2e-41a9-b6c3-0f8e5a",
    agents: new Map(),
    env: {},
    homeWaitMs: 0,
  });
  process.stdout.write("started\n");
  if (ending === "close") await engine.close();
} catch (error) {
  process.stdout.write(`${error instanceof Error ? error.name : "Error"}\n`);
}
process.exit(0);
