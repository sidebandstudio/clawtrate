// Joining an engine by the link its computer shows (`engine-link.ts`), and forgetting it again. The
// code is redeemed once, by a connection of its own that never dials twice: what the engine hands
// over is kept with the host (`host/engine-session.ts`), and the app then runs on that session.

import {
  createEngineClient,
  PAIR_CODE_REFUSED,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
} from "@clawtrate/engine-client";
import { deviceNameFor, isEngineLink, parseEngineLink } from "./engine-link.ts";
import type { SetupCodeProblem, SetupCodes } from "./setup-code.ts";

/** A code lasts five minutes from when the computer made it: one held longer has surely expired. */
export const ENGINE_CODE_MS = 5 * 60_000;
/** How long Forget waits for the engine to take the revoke before it lets go anyway. */
export const REVOKE_WAIT_MS = 5_000;

export type EngineJoin = {
  open: (url: string) => EngineSocket;
  /** The device's own name, as iOS gives it. */
  deviceName: () => Promise<string | null>;
  /** On a device, loopback is the phone's own: only the Simulator reaches its computer there. */
  loopback: boolean;
  /** Keeps the session the engine handed over, and moves the app onto it. */
  joined: (host: string, device: PairedDevice) => Promise<void>;
  now?: () => number;
};

type Outcome = SetupCodeProblem | "paired" | void;

/**
 * Setup codes that take an engine's link, told apart by its form, and hand anything else to the
 * gateway's own (`gateway`), or refuse it where there is none.
 */
export function engineCodes(join: EngineJoin, gateway?: SetupCodes): SetupCodes {
  const now = join.now ?? Date.now;
  let cancel: (() => void) | null = null;

  const pair = (url: string, host: string, code: string, name: string) =>
    new Promise<Outcome>((resolve) => {
      let sent = false;
      let paired: PairedDevice | null = null;
      let done = false;
      const client = createEngineClient({
        open: (address) => {
          const socket = join.open(address);
          const send = socket.send.bind(socket);
          // The hello carries the code: once it went, the code may be used up.
          socket.send = (data) => {
            sent = true;
            send(data);
          };
          return socket;
        },
        reconnect: false,
        pair: { code, name },
        onPaired: (device) => {
          paired = device;
        },
      });
      const end = (outcome: Outcome | Promise<Outcome>) => {
        if (done) return;
        done = true;
        stop();
        client.stop();
        cancel = null;
        resolve(outcome);
      };
      cancel = () => end(undefined);
      const stop = client.store.subscribe(() => {
        const { status, error } = client.state.connection;
        if (status === "connected" && paired) {
          const device = paired;
          end(
            join.joined(host, device).then(
              () => "paired" as const,
              () => "failed" as const,
            ),
          );
        } else if (status === "error")
          end(error?.code === PAIR_CODE_REFUSED ? "code-refused" : "failed");
        // Not dialled again: a code works once, so a lost welcome means a new one.
        else if (status === "reconnecting") end(sent ? "join-dropped" : "unreachable");
      });
      void client.connect({ url }).catch(() => end("failed"));
    });

  return {
    inspect(value) {
      if (!isEngineLink(value)) return gateway ? gateway.inspect(value) : { problem: "invalid" };
      const link = parseEngineLink(value);
      if (!link) return { problem: "invalid" };
      if (link.loopback && !join.loopback) return { problem: "unsafe-address" };
      return {
        review: {
          url: link.url,
          engine: true,
          expiresAtMs: now() + ENGINE_CODE_MS,
          redeem: async () => {
            if (cancel) return "code-refused";
            const name = deviceNameFor(await join.deviceName().catch(() => null));
            return pair(link.url, link.host, link.code, name);
          },
        },
      };
    },
    async cancel() {
      cancel?.();
      await gateway?.cancel();
    },
  };
}

/**
 * Forget the engine: the session goes from the Keychain whatever else happens (`drop`), then the
 * engine is told to revoke it, when it can be reached, without waiting on its answer to move on.
 */
export async function forgetEngine(
  engine: Pick<EngineClient, "state" | "call" | "stop">,
  deviceId: string,
  drop: () => Promise<void>,
  wait = REVOKE_WAIT_MS,
): Promise<void> {
  const connected = engine.state.connection.status === "connected";
  await drop();
  if (!connected) return engine.stop();
  let timer: ReturnType<typeof setTimeout> | undefined;
  void Promise.race([
    engine.call("device.revoke", { deviceId }),
    new Promise<void>((resolve) => (timer = setTimeout(resolve, wait))),
  ])
    .catch(() => {})
    .finally(() => {
      clearTimeout(timer);
      engine.stop();
    });
}
