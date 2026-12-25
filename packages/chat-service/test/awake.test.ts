import { MessageChannel } from "node:worker_threads";
import { expect, it, onTestFinished, vi } from "vitest";
import { countAwake } from "./awake.ts";

it("#5500: a wait that a held process slept through ends only after what came in meanwhile", async () => {
  const wait = globalThis.setTimeout;
  onTestFinished(() => void (globalThis.setTimeout = wait));
  countAwake();
  const heard: string[] = [];
  const { port1, port2 } = new MessageChannel();
  onTestFinished(() => port1.close());
  port1.on("message", (word: string) => heard.push(word));
  setTimeout(() => heard.push("over"), 400);
  const given = setTimeout(() => heard.push("given up"), 100);
  clearTimeout(given);
  port2.postMessage("came in");
  // The whole process stands still for longer than the wait.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600);
  await vi.waitFor(() => expect(heard).toEqual(["came in", "over"]), { timeout: 10_000 });
});
