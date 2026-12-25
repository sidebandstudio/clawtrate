// A computer this one has never signed in to: the key it shows, read once for the person to say yes
// to, and those very bytes kept once they did. They go where `ssh` itself keeps a key it was told to
// accept, the person's own known hosts, so that every later connection is checked by `ssh` as any
// other host's is, one that goes through this computer to another included. Nothing is loosened: the
// connection that follows runs with strict checking, and accepts the one key kept.
import { type Box, boxNamed } from "./box.ts";
import { callOptions, isWhole } from "./checks.ts";
import { keyName, lookedUpAs, lookUp, type Resolved, settingsOf } from "./reach.ts";
import type { ShownKey, StopSignal, Transport } from "./transport.ts";

/** Longer than the transport's `ConnectTimeout` of 15 seconds. */
export const NEW_KEY_TIMEOUT_MS = 20_000;

/** A key as it was shown, with all that keeping it takes. Only `ShownKey`'s part leaves the host. */
export interface NewKey extends ShownKey {
  /** The line `ssh` wrote for it: the host as it looks it up, hashed where the settings say so. */
  readonly line: string;
  /** The file `ssh` adds an accepted key to. */
  readonly file: string;
  /** What it was read as: a host by another name, port or alias is another one. */
  readonly host: string;
  readonly port: number;
}

/** One known-hosts line: the host, or its hash, the key's kind and the key. No marker, no comment. */
const LINE = /^(\S+) ([a-z0-9][a-z0-9@.-]{0,63}) ([A-Za-z0-9+/]{16,16384}={0,2})$/;

/** What `ssh-keygen -l` says of a file with one key: its size, its fingerprint, then the rest. */
const PRINT = /^\d+ (SHA256:[A-Za-z0-9+/]{43}) [^\n]*\n?$/;

/** The key's part of a known-hosts line, however it names the host. */
const keyIn = (line: string) => line.split(" ").slice(1, 3).join(" ");

/** The key the host shows; null when none could be read, or what was read isn't one for that host. */
export async function readNewKey(
  box: Box,
  settings: Resolved,
  signal: StopSignal | undefined,
): Promise<NewKey | null> {
  const shown = await box.newKey(keyName(settings), callOptions(NEW_KEY_TIMEOUT_MS, signal));
  if (shown === null) return null;
  const line = shown.line.trimEnd();
  const [, name = "", type = ""] = LINE.exec(line) ?? [];
  const fingerprint = PRINT.exec(shown.print)?.[1];
  const { host, port } = lookedUpAs(settings);
  const file = settings.userKnownHostsFile;
  if (file === null || type === "" || fingerprint === undefined) return null;
  if (name !== keyName(settings) && !name.startsWith("|1|")) return null;
  return { type, fingerprint, line, file, host, port };
}

/**
 * Keeps `key` for the host it was read from, once the person said yes to it. `kept` only when it is
 * the one key the known hosts have for that host. `other`: they have another by now, which is never
 * added to. `not-kept`: it couldn't be written or looked up, or `name` leads elsewhere by now.
 */
export async function keepKey(
  transport: Transport,
  name: string,
  key: NewKey,
  options: { signal?: StopSignal } = {},
): Promise<"kept" | "other" | "not-kept"> {
  const { signal } = options;
  const box = boxNamed(transport, name);
  const settings = box && (await settingsOf(box, signal));
  if (!box || !settings?.plainKeys || settings.userKnownHostsFile !== key.file) return "not-kept";
  const { host, port } = lookedUpAs(settings);
  if (host !== key.host || port !== key.port) return "not-kept";
  const held = async () => {
    const known = await lookUp(box, settings, signal);
    if (!isWhole(known) || known.code > 1) return "not-kept";
    if (known.code === 1) return "none";
    const lines = known.stdout
      .split(/\r?\n/)
      .filter((line) => line !== "" && !line.startsWith("#"));
    const its = lines.length > 0 && lines.every((line) => keyIn(line) === keyIn(key.line));
    return its ? "kept" : "other";
  };
  const before = await held();
  if (before !== "none") return before;
  if (!(await transport.keepKey(key.file, key.line))) return "not-kept";
  const after = await held();
  return after === "none" ? "not-kept" : after;
}
