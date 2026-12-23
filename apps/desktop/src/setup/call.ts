// The packaged window check's listening and voice for a call, only inside a setup sandbox. In-memory
// pipes stand in for each process. Nothing here opens a microphone, makes a sound or asks the system.
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { StartSpeech } from "../main/dictate.ts";
import type { SetupLaunch } from "./sandbox.ts";

/** Nothing on a person's launch, even with the check's switch. */
export function sandboxCalls(
  platform: string,
  launch: SetupLaunch["kind"],
  enabled: boolean,
): StartSpeech | undefined {
  if (platform !== "darwin" || launch !== "sandbox" || !enabled) return undefined;
  return (mode) => {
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
      // It hears someone, and they never finish what they say: no bot is asked anything.
      if (mode === "--call-listen")
        return stdout.write('{"ready":true}\n{"words":"A question"}\n{"level":0.5}\n');
      if (mode === "--call-probe")
        stdout.end(
          '{"locale":"en","onDevice":true,"input":true,"microphone":"authorized","speech":"authorized"}\n',
        );
      if (mode === "--voice") stdout.end('{"available":true}\n');
      if (mode === "--voices") stdout.end('{"voices":["Ava","Samantha"]}\n');
      child.emit("close", 0);
    });
    return child;
  };
}
