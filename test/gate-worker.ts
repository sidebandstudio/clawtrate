// A process of its own for the spawn gate's checks (e2e/processes.ts). Modes:
//   gate-crash <file>   gated-spawn `touch <file>`, print its pid, then die by SIGKILL before
//                       recording or releasing it
//   gate-release        gated-spawn a detached `sleep 30`, release it, print its pid and return:
//                       nothing may keep this process alive
import { spawn } from "node:child_process";
import { writeSync } from "node:fs";
import { gatedSpawn } from "../e2e/processes.ts";

const [mode, file] = process.argv.slice(2);
if (mode === "gate-crash") {
  const gated = gatedSpawn(spawn, "touch", [file!], { detached: true });
  writeSync(1, `pid ${gated.child.pid}\n`);
  process.kill(process.pid, "SIGKILL");
} else if (mode === "gate-release") {
  const gated = gatedSpawn(spawn, "sleep", ["30"], { detached: true, stdio: "ignore" });
  gated.child.unref();
  gated.release();
  writeSync(1, `pid ${gated.child.pid}\n`);
} else {
  throw new Error(`unknown mode ${mode}`);
}
