// A phone on the same Wi-Fi in the fixture (`?wifi=`): the host is the desktop app on this Mac's
// engine, its owner. `wifi` names where the Wi-Fi starts and what Turn on ends in: `off` (the
// default) and a code; `on`, already on, its code at once and the Sharing card; `port-taken`,
// `no-network` or `failed`, Turn on refused that way; `joined`, a code, then the phone that joined
// with it; `marks` and `marks-joined`, the same two where that phone waits for the owner's mark;
// `expiring`, a code that expires as it is shown; `remove-fails`, as `joined` with its
// Remove refused; `sharing-off-fails`, on, with Turn off sharing refused; `not-listening`, on and
// not listening because another program holds its port; `no-key`, the same because the engine's key
// is gone, with Make a new key; `key-by-hand`, one that can't be read and the engine can't move,
// until the second press; `key-unreadable`, one that can't be read, also by the first ask here, and
// that the next one can. Every address, code and pin here is made
// up for pictures.

import type {
  BridgeCommand,
  ClawtrateState,
  PhoneTailscaleCode,
  PhoneWifiCode,
  TailscaleLook,
  TailscaleOff,
  TailscaleProblem,
  TunnelLookReason,
  TunnelState,
} from "@clawtrate/core";

/** A private address built from its parts, as the address check asks. */
const ADDRESS = [192, 168, 1, 20].join(".");
const PIN = "PICTURESONLY".padEnd(42, "x") + "A";
const PICTURE_LINK = `clawtrate://pair?host=${ADDRESS}%3A4791&code=PICTURESONLYABCDEFGH&pin=${PIN}`;
export const WIFI_CODE_ID = "code-pictures";
export const JOINED_PHONE = { deviceId: "device-iphone", name: "iPhone" };

/** The state on this Mac's own engine, as its owner, with the Wi-Fi on or off. */
export function onThisMac(state: ClawtrateState, wifi: string): ClawtrateState {
  const on = wifi === "on" || wifi === "sharing-off-fails";
  const stopped = { on: true, listening: false, port: 4791 };
  const lan =
    wifi === "not-listening"
      ? { ...stopped, reason: "port-taken" as const }
      : wifi === "no-key"
        ? { ...stopped, reason: "no-certificate" as const }
        : wifi === "key-by-hand" || wifi === "key-unreadable"
          ? { ...stopped, reason: "key-unreadable" as const }
          : { on, listening: on };
  return {
    ...state,
    connection: {
      ...state.connection,
      engine: true,
      computer: "this Mac",
      gatewayName: "homelab",
      scopes: [...new Set([...state.connection.scopes, "owner", "manage"])],
      lan,
    },
  };
}

/** The first press of Make a new key was answered with the command. */
let movedByHand = false;

const UNREADABLE = { kind: "no-key", why: "unreadable" } as const;
/** How many asks with `key-unreadable` still can't read the key, unless a new one is made. */
let unreadableAsks = 1;
const keyUnreadable = (scene: string) =>
  scene === "key-unreadable" && !keyRenewed && unreadableAsks-- > 0;

/** The answer to a Wi-Fi command, or undefined for any other command. */
export function phoneWifiAnswer(
  command: BridgeCommand,
  wifi: string,
  state: () => ClawtrateState,
  set: (next: ClawtrateState) => void,
  later: (ms: number, run: () => void) => void,
): { value: Promise<unknown> } | undefined {
  const answered = (value: unknown, after?: () => void) => ({
    value: new Promise((resolve) =>
      later(0, () => {
        resolve(value);
        after?.();
      }),
    ),
  });
  switch (command.type) {
    case "phoneWifiCode": {
      const refused: Record<string, PhoneWifiCode> = {
        "port-taken": { kind: "port-taken", port: 4791 },
        "no-network": { kind: "no-network" },
        failed: { kind: "failed" },
      };
      if (keyUnreadable(wifi)) return answered(UNREADABLE);
      const answer: PhoneWifiCode = refused[wifi] ?? {
        kind: "made",
        link: PICTURE_LINK,
        expiresAtMs: Date.now() + (wifi === "expiring" ? 1 : 5 * 60_000),
        codeId: WIFI_CODE_ID,
        ...(wifi.startsWith("marks") && { waitsForMark: true }),
      };
      return answered(answer, () => {
        if (answer.kind !== "made") return;
        const now = state();
        const connection = { ...now.connection, lan: { on: true, listening: true } };
        set({ ...now, connection });
        // The phone joins a moment after its code is shown, as the engine's notice says it.
        if (wifi === "joined" || wifi === "marks-joined" || wifi === "remove-fails")
          later(50, () =>
            set({
              ...state(),
              connection: {
                ...state().connection,
                joined: { codeId: WIFI_CODE_ID, ...JOINED_PHONE },
              },
            }),
          );
      });
    }
    case "phoneWifiOn":
      if (keyUnreadable(wifi)) return answered(UNREADABLE);
      if (wifi === "key-unreadable")
        return answered({ kind: "on" }, () => {
          const now = state();
          set({ ...now, connection: { ...now.connection, lan: { on: true, listening: true } } });
        });
      // The port stays taken: the shell still says why.
      return answered(
        wifi === "not-listening" ? { kind: "port-taken", port: 4791 } : { kind: "on" },
      );
    case "phoneAddressCode": {
      const host = new URL(command.address.trim()).host;
      return answered({
        kind: "made",
        link: `clawtrate://pair?host=${host}&code=PICTURESONLYABCDEFGH`,
        expiresAtMs: Date.now() + 5 * 60_000,
        codeId: WIFI_CODE_ID,
      });
    }
    case "engineKeyRenew": {
      if (wifi === "key-by-hand" && !movedByHand) {
        movedByHand = true;
        const lan = "/Volumes/Bots/engine/lan";
        const command = `sudo mv ${lan}/key.pem ${lan}/key-unreadable-1.pem`;
        return answered({ kind: "by-hand", command });
      }
      keyRenewed = true;
      return answered({ kind: "made" }, () => {
        const now = state();
        set({ ...now, connection: { ...now.connection, lan: { on: true, listening: true } } });
      });
    }
    case "phoneRemove":
      return answered({ kind: wifi === "remove-fails" ? "failed" : "removed" });
    case "sharingOff":
      if (wifi === "sharing-off-fails") return answered({ kind: "failed" });
      return answered({ kind: "off" }, () => {
        const now = state();
        const lan = now.connection.lan && { lan: { on: false, listening: false } };
        set({ ...now, connection: { ...now.connection, ...lan } });
      });
    default:
      return undefined;
  }
}

// With Tailscale in the fixture (`?tailscale=`), on this computer's engine: without `wifi=` it is
// This PC, whose engine has no local network, and with it This Mac. `tailscale` names where the
// tunnel starts and what Turn on and Turn off end in: `off` (the default), Turn on makes a code;
// `on`, on, the Sharing card's line, Turn off takes it down; `not-ours`, on, added outside
// Clawtrate; `looking`, the engine's first look under way; a look's reason (`not-found`,
// `not-signed-in`, `not-running`, `no-https`, `version`), the engine's look says so and Turn on
// answers it; `no-port`, `pending`, `slow`, `failed`, `refused` or `busy`, Turn on refused that
// way; `retry`, the first Turn on `slow`, the next a code; `new-code-fails`, a code, then Make a
// new code `slow`; `no-key`, the engine's key gone, so Turn on makes no code until Make a new key;
// `key-unreadable`, one that Turn on and the first Try again can't read, and the next one can;
// `joined`, a code, then the phone that joined with it; `expiring`, a code that expires as it is
// shown; `off-fails`, `off-changed` and `off-not-running`, on, with Turn off refused or the entry
// left; `off-fails-once`, on, the first Turn off refused and the next one taking it down;
// `off-pending`, on, with Turn off answered while Tailscale may still be adding the address, which
// the engine then shows pending. The address is made up.

/** The made-up address Tailscale serves this computer's engine at, in the pictures. */
export const tailnetHost = (wifi: string | null | undefined) =>
  `${wifi ? "homelab" : "desk-pc"}.pictures-only.ts.net`;

const LOOK_REASONS: TunnelLookReason[] = [
  "not-found",
  "not-signed-in",
  "not-running",
  "no-https",
  "version",
];
const ON_REFUSED: TailscaleProblem[] = [
  ...LOOK_REASONS,
  "no-port",
  "pending",
  "slow",
  "failed",
  "refused",
  "busy",
];
const ON_FROM_START = [
  "look-slow-on",
  "on",
  "not-ours",
  "off-fails",
  "off-fails-once",
  "off-changed",
  "off-not-running",
  "off-pending",
];

/** The engine's tunnel at the start, as its owner's state has it. */
function tunnelAtStart(tailscale: string): TunnelState {
  const flags = { looking: tailscale === "looking", working: false };
  // `look-found` starts on the reason of an old look.
  const reason = LOOK_REASONS.find(
    (each) => each === tailscale || (tailscale === "look-found" && each === "not-running"),
  );
  if (reason !== undefined) return { ...flags, available: false, reason, on: false };
  if (ON_FROM_START.includes(tailscale))
    return { ...flags, available: true, on: true, ours: tailscale !== "not-ours" };
  return { ...flags, available: !flags.looking, on: false };
}

/** The state on this computer's engine with its tunnel, as its owner: This PC, or This Mac with `wifi`. */
export function withTailscale(
  state: ClawtrateState,
  tailscale: string,
  wifi: string | null | undefined,
): ClawtrateState {
  const base = wifi ? onThisMac(state, wifi) : state;
  const pc = wifi
    ? {}
    : {
        engine: true as const,
        computer: "this PC",
        gatewayName: "desk-pc",
        scopes: [...new Set([...state.connection.scopes, "owner", "manage"])],
      };
  const { lan: _none, ...connection } = base.connection;
  return {
    ...base,
    connection: {
      ...(wifi ? base.connection : connection),
      ...pc,
      tunnel: tunnelAtStart(tailscale),
    },
  };
}

/** The answer to a Tailscale command, or undefined for any other command. */
export function tailscaleAnswer(
  command: BridgeCommand,
  tailscale: string,
  wifi: string | null | undefined,
  state: () => ClawtrateState,
  set: (next: ClawtrateState) => void,
  later: (ms: number, run: () => void) => void,
): { value: Promise<unknown> } | undefined {
  const answered = (value: unknown, after?: () => void) => ({
    value: new Promise((resolve) =>
      later(0, () => {
        resolve(value);
        after?.();
      }),
    ),
  });
  const setTunnel = (tunnel: TunnelState) => {
    const now = state();
    set({ ...now, connection: { ...now.connection, tunnel } });
  };
  const on = { looking: false, working: false, available: true, on: true, ours: true };
  switch (command.type) {
    case "phoneTailscaleCode": {
      const asks = tailscaleAsks++;
      const refusedNow =
        (tailscale === "retry" && asks === 0) || (tailscale === "new-code-fails" && asks > 0);
      if (tailscale === "no-key" && !keyRenewed)
        return answered({ kind: "no-key", why: "gone" } satisfies PhoneTailscaleCode, () =>
          setTunnel(on),
        );
      if (tailscale === "key-unreadable" && !keyRenewed && asks < 2)
        return answered(UNREADABLE satisfies PhoneTailscaleCode, () => setTunnel(on));
      const reason = refusedNow ? "slow" : ON_REFUSED.find((each) => each === tailscale);
      if (reason !== undefined)
        return answered({ kind: "failed", reason } satisfies PhoneTailscaleCode);
      const code: PhoneTailscaleCode = {
        kind: "made",
        link: `clawtrate://pair?host=${tailnetHost(wifi)}&code=PICTURESONLYABCDEFGH`,
        expiresAtMs: Date.now() + (tailscale === "expiring" ? 1 : 5 * 60_000),
        codeId: WIFI_CODE_ID,
      };
      return answered(code, () => {
        setTunnel(state().connection.tunnel?.on ? state().connection.tunnel! : on);
        if (tailscale === "joined")
          later(50, () =>
            set({
              ...state(),
              connection: {
                ...state().connection,
                joined: { codeId: WIFI_CODE_ID, ...JOINED_PHONE },
              },
            }),
          );
      });
    }
    case "phoneTailscaleOff": {
      const answer: TailscaleOff =
        tailscale === "off-fails" || (tailscale === "off-fails-once" && tailscaleOffs++ === 0)
          ? { kind: "failed", reason: "failed" }
          : tailscale === "off-changed"
            ? { kind: "left", entry: "changed" }
            : tailscale === "off-not-running"
              ? { kind: "failed", reason: "not-running" }
              : tailscale === "off-pending"
                ? { kind: "pending" }
                : { kind: "off" };
      return answered(answer, () => {
        const { ours: _gone, ...off } = on;
        if (answer.kind === "off") setTunnel({ ...off, on: false });
        if (answer.kind === "pending") setTunnel({ ...off, on: false, offPending: true });
      });
    }
    // A screen's look as it opens: at once, as the engine last looked. `look-late`, off, and the look
    // finds the address Tailscale added after the add's wait; `look-fails`, the look can't read
    // Tailscale; `look-slow`, off, and `look-slow-on`, on, it never ends; `look-found`, the engine
    // last saw Tailscale not running, and a look of a second finds the address.
    case "phoneTailscaleLook": {
      const looking = () => setTunnel({ ...state().connection.tunnel!, looking: true });
      if (tailscale === "look-slow" || tailscale === "look-slow-on") {
        later(0, looking);
        return { value: new Promise<never>(() => {}) };
      }
      if (tailscale === "look-found") {
        later(0, looking);
        return {
          value: new Promise((resolve) =>
            later(1_000, () => {
              setTunnel(on);
              resolve({ kind: "looked" } satisfies TailscaleLook);
            }),
          ),
        };
      }
      if (tailscale === "look-fails")
        return answered({ kind: "failed", reason: "failed" } satisfies TailscaleLook, () =>
          setTunnel({
            looking: false,
            working: false,
            available: false,
            reason: "failed",
            on: false,
          }),
        );
      return answered({ kind: "looked" } satisfies TailscaleLook, () => {
        if (tailscale === "look-late") setTunnel(on);
      });
    }
    case "engineKeyRenew":
      keyRenewed = true;
      return answered({ kind: "made" });
    // This PC's sheet and Sharing card, with no Wi-Fi to answer them: a typed address's code as
    // the Wi-Fi's sheet makes it, every device out, and Tailscale left as it is.
    case "phoneAddressCode":
      return phoneWifiAnswer(command, "off", state, set, later);
    case "phoneRemove":
      return answered({ kind: "removed" });
    case "sharingOff":
      return answered({ kind: "off" });
    default:
      return undefined;
  }
}

/** How many times Turn on was pressed with `retry`. */
let tailscaleAsks = 0;
/** How many times Turn off was pressed with `off-fails-once`. */
let tailscaleOffs = 0;
/** Make a new key was answered with `no-key`. */
let keyRenewed = false;
