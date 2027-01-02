import { join } from "node:path";
import type { ComputerHost, ComputerSession } from "../computer.ts";
import { startDriver } from "./driver.ts";
import { macComputer } from "./host.ts";
import { askLast, keyboardOf, outsideClawtrate, type HeldKeyboard } from "./own-window.ts";
import { inputUse } from "./person.ts";
import { macPipe, screenPreview } from "./preview.ts";

function availability(reply: string) {
  switch (reply) {
    case "check-timeout":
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
  held?: HeldKeyboard,
): ComputerHost {
  const helper = { paired: join(helpers, "ClawtrateConsole") };
  const start = (signal: AbortSignal) =>
    startDriver(join(helpers, "cua-driver"), signal, { appId, paired: true });
  const preview = screenPreview(helper, userStopped);
  // Each controller has a separate driver. Permission checks and setup never start one.
  function session(viewer: boolean): ComputerSession {
    const probe = macPipe(helper, "check");
    const use = inputUse(probe);
    let sharing: ReturnType<typeof macPipe> | undefined;
    const host = macComputer(
      async (botInput) => {
        // Leave the focus and dialog probe as the last check before sending input.
        if (sharing) {
          const status = availability(await sharing.read("?"));
          if (status !== "ready") return status;
        }
        const reply = await probe.read(botInput ? "i" : "?");
        const result = botInput && reply === "dialog" ? reply : availability(reply);
        // Reopen after a missed grant. The old process can cache an earlier denial.
        if (result !== "ready") probe.close();
        return result;
      },
      outsideClawtrate(probe),
      async (signal) => {
        if (viewer) return start(signal);
        // Keep Apple's Stop available between tool calls, even without a viewer.
        const stream = macPipe(helper, "session", userStopped, () => {
          if (sharing !== stream) return;
          sharing = undefined;
          host.displayChanged();
        });
        sharing = stream;
        const closeStream = () => {
          if (sharing === stream) sharing = undefined;
          stream.close();
        };
        try {
          if ((await stream.read("?")) !== "ready") throw new Error("Screen sharing stopped.");
          signal.throwIfAborted();
          const driver = await start(signal);
          return {
            call: driver.call,
            ...(driver.gone && { gone: driver.gone }),
            close() {
              closeStream();
              driver.close();
            },
          };
        } catch (error) {
          closeStream();
          throw error;
        }
      },
      viewer
        ? undefined
        : async (permission) => {
            await probe.read(permission === "recording" ? "r" : "a");
            probe.close();
          },
      viewer,
      viewer ? undefined : keyboardOf(held, probe),
      viewer ? undefined : use,
      viewer ? undefined : askLast(probe),
    );
    return {
      perform: host.perform,
      close() {
        probe.close();
        sharing?.close();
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
        return {
          status: status === "failed" || status === "check-timeout" ? "capture-failed" : status,
        };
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
