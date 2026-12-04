// Keep the scripted computer serving while the test runner and Simulator are busy.
import { once } from "node:events";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { startScriptedDesktop } from "../../../tools/dev-gateway/src/scripted-desktop-server.ts";

type DesktopOptions = Parameters<typeof startScriptedDesktop>[0];
const options = (workerData as { desktop?: DesktopOptions } | null)?.desktop;
if (parentPort && options) {
  await startScriptedDesktop(options);
  parentPort.postMessage("listening");
}

export async function serveScriptedDesktop(desktop: DesktopOptions): Promise<() => Promise<void>> {
  const worker = new Worker(new URL("./desktop-fixture.ts", import.meta.url), {
    workerData: { desktop },
  });
  try {
    await once(worker, "message", { signal: AbortSignal.timeout(60_000) });
  } catch (error) {
    await worker.terminate();
    throw error;
  }
  return async () => {
    await worker.terminate();
  };
}
