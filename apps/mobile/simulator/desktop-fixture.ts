// Keep the scripted computer serving while the test runner and Simulator are busy.
import { once } from "node:events";
import { parentPort, Worker, workerData } from "node:worker_threads";
import { startScriptedDesktop } from "../../../tools/dev-gateway/src/scripted-desktop-server.ts";

type DesktopOptions = Parameters<typeof startScriptedDesktop>[0];
const options = (workerData as { desktop?: DesktopOptions } | null)?.desktop;
if (parentPort && options) {
  const desktop = await startScriptedDesktop(options);
  parentPort.postMessage(desktop.port);
}

export async function serveScriptedDesktop(
  desktop: DesktopOptions,
): ReturnType<typeof startScriptedDesktop> {
  const worker = new Worker(new URL("./desktop-fixture.ts", import.meta.url), {
    workerData: { desktop },
  });
  try {
    const [port]: unknown[] = await once(worker, "message", {
      signal: AbortSignal.timeout(60_000),
    });
    if (typeof port !== "number") throw new Error("The scripted desktop did not report its port.");
    return {
      port,
      close: async () => {
        await worker.terminate();
      },
    };
  } catch (error) {
    await worker.terminate();
    throw error;
  }
}
