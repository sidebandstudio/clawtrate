// The packaged window check's speech helper, only inside a setup sandbox. Two in-memory
// pipes stand in for the process. It has no way to ask the system for access.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { StartHelper } from "../main/dictate.ts";
import type { SetupLaunch } from "./sandbox.ts";

/** No speech bridge on a person's launch, even with the check's switch. */
export function sandboxSpeech(
  platform: string,
  launch: SetupLaunch["kind"],
  enabled: boolean,
): StartHelper | undefined {
  if (platform !== "darwin" || launch !== "sandbox" || !enabled) return undefined;
  let presses = 0;
  return (mode, language) => {
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      kill() {
        stdout.destroy();
        stdin.destroy();
      },
    });
    queueMicrotask(() => {
      if (stdout.destroyed) return;
      // German is on the list, and gone by the time it is listened for.
      if (mode === "--languages") {
        stdout.end('{"own":"en-US","languages":["de-DE","en-US"]}\n');
        child.emit("close", 0);
        return;
      }
      if (mode === "--probe") {
        stdout.end(
          `{"locale":"${language ?? "en"}","onDevice":${language !== "de-DE"},"input":true,"microphone":"not-determined","speech":"not-determined"}\n`,
        );
        child.emit("close", 0);
        return;
      }
      presses++;
      if (presses === 1) return stdout.end('{"refused":"speech"}\n');
      stdout.write('{"ready":true}\n{"words":"A draft"}\n{"level":0.5}\n');
      if (presses === 2) return stdout.end('{"level":2}\n');
      if (presses === 3) return child.emit("close", 1);
      stdin.once("data", (command) => {
        if (command.toString() === "stop\n") stdout.end('{"final":"A draft."}\n');
      });
    });
    return child;
  };
}
