// Joining an engine by the link its computer shows (`engine-link.ts`), and forgetting it again. The
// code is redeemed once, by a connection of its own that never dials twice: what the engine hands
// over is kept with the host (`host/engine-session.ts`), and the app then runs on that session.

import type { JoinWait } from "@clawtrate/core";
import {
  createEngineClient,
  PAIR_CODE_REFUSED,
  type EngineClient,
  type EngineSocket,
  type PairedDevice,
} from "@clawtrate/engine-client";
import {
  deviceNameFor,
  isEngineLink,
  isNewerLink,
  parseEngineLink,
  type EngineLink,
} from "./engine-link.ts";

// The code page's contract with what reads and redeems a code (`SetupCodeEntry`).
export type SetupCodeSource = "scan" | "paste";

/** Why a code didn't join this phone to an engine. */
export type SetupCodeProblem =
  | "invalid"
  /** A link only a newer Clawtrate can use. */
  | "newer"
  | "unsafe-address"
  | "expired"
  | "code-refused"
  | "unreachable"
  | "unavailable"
  /** The code went, and the connection dropped before the engine let the phone in. */
  | "join-dropped"
  /** The engine held the code for a yes, and the wait ended without one. */
  | `join-${Exclude<NonNullable<JoinWait["ended"]>, "nobody">}`
  /** The person ended that wait here: its code is used up all the same. */
  | "join-cancelled"
  | "failed";

export type SetupCodeReview = {
  url: string;
  /** The engine's link as it was read: what the review shows, checks and dials all come from it. */
  engine: EngineLink;
  expiresAtMs: number;
  discard?: () => void;
  /** `waiting` hears it once the engine holds the code until a yes from a device already connected. */
  redeem(waiting?: (join: JoinWait) => void): Promise<SetupCodeProblem | "paired" | void>;
};

type Inspection = { review: SetupCodeReview } | { problem: SetupCodeProblem };
export type SetupCodes = {
  inspect(value: string): Inspection;
  /** End the join under way. True when the code page stays to say why: its code went. */
  cancel(): Promise<boolean | void>;
};

/** Keep parser failures independent of the input. */
export function inspectSetupCode(codes: SetupCodes | undefined, value: string): Inspection {
  let result: Inspection = { problem: codes ? "invalid" : "unavailable" };
  if (codes && value.trim()) {
    try {
      result = codes.inspect(value.trim());
    } catch {
      // A parser error can include its input. Show only the fixed copy for invalid codes.
    }
  }
  return result;
}

/** Review holds one credential at a time, and Connect consumes it before starting any work. */
export function setupCodeSelection() {
  let held: SetupCodeReview | null = null;
  return {
    get pending() {
      return held !== null;
    },
    choose(review: SetupCodeReview): boolean {
      if (held) return false;
      held = review;
      return true;
    },
    clear() {
      held?.discard?.();
      held = null;
    },
    take(now: number): Inspection | null {
      const review = held;
      held = null;
      if (!review) return null;
      if (review.expiresAtMs <= now) {
        review.discard?.();
        return { problem: "expired" };
      }
      return { review };
    },
  };
}

/** A code lasts five minutes from when the computer made it: one held longer has surely expired. */
export const ENGINE_CODE_MS = 5 * 60_000;
/** How long a join waits for the hello to go, and then for the engine's welcome. */
export const JOIN_WAIT_MS = 20_000;
/** How long Forget waits for the engine, to be let in and to take the revoke, before it lets go. */
export const REVOKE_WAIT_MS = 5_000;

/** What the welcome that let the phone in said of the computer: another may not come for long. */
export type JoinSaid = { computer: string | null; withApp: boolean };

export type EngineJoin = {
  open: (url: string, pin?: string) => EngineSocket;
  /** The model's machine identifier, as iOS gives it. */
  deviceModel: () => string | null;
  /** On a device, loopback is the phone's own: only the Simulator reaches its computer there. */
  loopback: boolean;
  /** Keeps the session the engine handed over, with the name it was given, and moves onto it. */
  joined: (
    host: string,
    device: PairedDevice,
    name: string,
    engineId: string,
    pin: string | undefined,
    saved: () => void,
    said: JoinSaid,
  ) => Promise<void>;
  /** A code read from a link, to be scrubbed wherever it could show. */
  learn: (code: string) => void;
  now?: () => number;
  waitMs?: number;
};

type Outcome = SetupCodeProblem | "paired" | void;

/**
 * Setup codes that take an engine's link, told apart by its form, and refuse anything else.
 * Cancelling a join whose code went says so on the page (`true`): the code is used up.
 */
export function engineCodes(join: EngineJoin): SetupCodes {
  const now = join.now ?? Date.now;
  const waitMs = join.waitMs ?? JOIN_WAIT_MS;
  let cancel: (() => boolean) | null = null;

  const pair = (
    { url, host, code, pin }: EngineLink,
    name: string,
    waiting?: (join: JoinWait) => void,
  ) =>
    new Promise<Outcome>((resolve) => {
      let sent = false;
      let waited = false;
      let paired: PairedDevice | null = null;
      let done = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Until the hello goes, then until the welcome comes.
      const limit = () => {
        clearTimeout(timer);
        timer = setTimeout(() => end(sent ? "join-dropped" : "unreachable"), waitMs);
      };
      const client = createEngineClient({
        open: (address) => {
          const socket = join.open(address, pin);
          const send = socket.send.bind(socket);
          // The hello carries the code: once it went, the code may be used up.
          socket.send = (data) => {
            if (!sent) {
              sent = true;
              limit();
            }
            send(data);
          };
          return socket;
        },
        reconnect: false,
        // The phone shows the wait for a yes, and is never the engine's own computer.
        waits: true,
        here: false,
        showsDrafts: true,
        pair: { code, name },
        onPaired: (device) => {
          paired = device;
        },
      });
      const end = (outcome: Outcome | Promise<Outcome>) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stop();
        cancel = null;
        if (outcome instanceof Promise) resolve(outcome.finally(() => client.stop()));
        else {
          client.stop();
          resolve(outcome);
        }
      };
      cancel = () => {
        const went = sent;
        // Closing the socket ends the wait on the engine too, and its code with it.
        end(waited ? "join-cancelled" : went ? "join-dropped" : undefined);
        return went;
      };
      const stop = client.store.subscribe(() => {
        const { status, error, gatewayId, gatewayName, join: wait } = client.state.connection;
        if (status === "connected" && paired && gatewayId) {
          const device = paired;
          // Once the session is saved, even a failure showing the next screen must leave it usable.
          let saved = false;
          end(
            join
              .joined(
                host,
                device,
                name,
                gatewayId,
                pin,
                () => {
                  saved = true;
                },
                { computer: gatewayName, withApp: client.withApp },
              )
              .then(
                () => "paired" as const,
                async () => {
                  if (!saved) {
                    timer = setTimeout(() => client.stop(), REVOKE_WAIT_MS);
                    await client.call("device.revoke", { deviceId: device.id }).catch(() => {});
                    clearTimeout(timer);
                  }
                  return "failed" as const;
                },
              ),
          );
        } else if (status === "error")
          end(
            // With nobody there to say yes, the engine refused the code.
            wait?.ended && wait.ended !== "nobody"
              ? `join-${wait.ended}`
              : error?.code === PAIR_CODE_REFUSED
                ? "code-refused"
                : "failed",
          );
        // Not dialled again: a code works once, so a lost welcome means a new one.
        else if (status === "reconnecting") end(sent ? "join-dropped" : "unreachable");
        else if (wait && !wait.ended && !waited) {
          // The engine ends the wait, after up to 10 minutes: none of the app's own limits holds.
          waited = true;
          clearTimeout(timer);
          waiting?.(wait);
        }
      });
      limit();
      void client.connect({ url }).catch(() => end("failed"));
    });

  return {
    inspect(value) {
      if (isNewerLink(value)) return { problem: "newer" };
      if (!isEngineLink(value)) return { problem: "invalid" };
      const link = parseEngineLink(value);
      if (!link || (link.pin !== undefined && link.loopback)) return { problem: "invalid" };
      join.learn(link.code);
      if (link.loopback && !join.loopback) return { problem: "unsafe-address" };
      return {
        review: {
          url: link.url,
          engine: Object.freeze(link),
          expiresAtMs: now() + ENGINE_CODE_MS,
          redeem: async (waiting) => {
            if (cancel) return "code-refused";
            const name = deviceNameFor(join.deviceModel());
            return pair(link, name, waiting);
          },
        },
      };
    },
    async cancel() {
      return cancel?.() ?? false;
    },
  };
}

/**
 * How many more times the engine's client may dial; null for as often as it reconnects. Returns
 * the limit it replaced.
 */
export type DialGate = (dials: number | null) => number | null;

/**
 * Let go of a session: what the phone keeps goes first, whatever else happens (`drop`). Then the
 * engine is told to revoke it, if it can be reached: at once when connected, or once the dial
 * under way or one more lets it in, within `wait`. Nothing is dialled after that, and the client
 * stops. Nothing waits on the engine's answer. A revoke that didn't go through calls `untold`, after
 * the client stopped.
 */
export async function forgetEngine(
  engine: Pick<EngineClient, "state" | "store" | "call" | "retry" | "stop">,
  deviceId: string,
  drop: () => Promise<void>,
  dials: DialGate,
  untold: () => void,
  wait = REVOKE_WAIT_MS,
): Promise<void> {
  const { status } = engine.state.connection;
  const live = status === "connected" || status === "connecting" || status === "reconnecting";
  // No reconnect of the client's own from here: at most the one dial a revoke needs.
  const before = dials(status === "reconnecting" ? 1 : 0);
  try {
    await drop();
  } catch (error) {
    // Nothing was let go, so the session dials as before rather than half stopped (#2074).
    dials(before);
    throw error;
  }
  if (!live) {
    engine.stop();
    return untold();
  }
  if (status === "reconnecting") engine.retry();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gone = new Promise<void>((resolve) => (timer = setTimeout(resolve, wait)));
  const connected = new Promise<void>((resolve) => {
    const check = () => {
      if (engine.state.connection.status !== "connected") return;
      stop();
      resolve();
    };
    const stop = engine.store.subscribe(check);
    check();
    void gone.then(stop);
  });
  void Promise.race([
    connected.then(() => engine.call("device.revoke", { deviceId })).then(() => true),
    gone.then(() => false),
  ])
    .catch(() => false)
    .then((told) => {
      clearTimeout(timer);
      engine.stop();
      if (!told) untold();
    });
}
