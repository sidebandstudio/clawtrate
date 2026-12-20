import { join } from "node:path";
import type { ComputerHost, ComputerSession } from "../computer.ts";
import { startDriver, type Driver } from "./driver.ts";
import { macComputer } from "./host.ts";
import { macPipe, screenPreview, type MacConsole } from "./preview.ts";

function availability(reply: string) {
  switch (reply) {
    case "ready":
    case "accessibility":
    case "recording":
    case "locked":
    case "display":
      return reply;
    default:
      return "failed" as const;
  }
}

/** The app starts its own driver. Only the paired preview includes the app's windows. */
export function installedComputer(
  appId: string,
  helpers: string,
  userStopped: () => void,
): ComputerHost {
  return checkedComputer(
    { paired: join(helpers, "ClawtrateConsole") },
    (signal) => startDriver(join(helpers, "cua-driver"), signal, { appId, paired: true }),
    userStopped,
  );
}

/** Each controller has a separate driver. Permission checks and setup never start one. */
export function checkedComputer(
  helper: MacConsole,
  start: (signal: AbortSignal) => Promise<Driver>,
  userStopped?: () => void,
): ComputerHost {
  const preview = screenPreview(helper, userStopped);
  function session(viewer: boolean): ComputerSession {
    const probe = macPipe(helper, "check");
    const host = macComputer(
      async (botInput) => {
        const reply = await probe.read(botInput ? "i" : "?");
        const result = botInput && reply === "dialog" ? reply : availability(reply);
        // Reopen after a missed grant. The old process can cache an earlier denial.
        if (result !== "ready") probe.close();
        return result;
      },
      start,
      viewer
        ? undefined
        : async (permission) => {
            await probe.read(permission === "recording" ? "r" : "a");
            probe.close();
          },
      viewer,
    );
    return {
      perform: host.perform,
      close() {
        probe.close();
        host.close();
      },
    };
  }
  const host = session(false);
  const setup = macPipe(helper, "check");
  return {
    controller: () => session(true),
    async perform(action, signal) {
      const result = await host.perform(action, signal);
      if (action.action === "screenshot" && result.status === "failed")
        return { status: "capture-failed" };
      return result;
    },
    async prepareCapture(signal) {
      if (signal.aborted) return { status: "capture-failed" };
      signal.addEventListener("abort", setup.close, { once: true });
      try {
        const status = availability(await setup.read("s"));
        return { status: status === "failed" ? "capture-failed" : status };
      } finally {
        signal.removeEventListener("abort", setup.close);
        setup.close();
      }
    },
    preview: preview.read,
    closePreview: preview.close,
    close() {
      setup.close();
      host.close();
    },
  };
}
