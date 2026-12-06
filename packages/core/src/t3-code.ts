// T3 Code's address on the gateway (docs/design/bots.md section 16). Only the gateway talks to T3
// Code: Clawtrate writes one tool server entry to the gateway's settings, switched off, so no bot,
// one made later by any app included, can reach T3 Code's tools from it. It never fetches the
// address and keeps no T3 Code credential. Which bots get T3 Code, and switching the server on with
// them, is a later step's (#50).
//
// Signing in (OpenClaw 2026.12.1's `mcp.authLogin {serverName}`): the gateway refuses a sign-in to
// a switched-off server, so for a sign-in, on the person's press only, the server is switched on
// for every bot of the gateway (only `enabled` changes) for at most `T3_WINDOW_MS`, and off again
// at the first of: the sign-in seen done, Cancel, the bound. The gateway runs the sign-in and keeps
// the token; Clawtrate opens its link in the person's browser and asks for it again until it
// changes, which says only that the browser's return was used. One call that makes the gateway
// connect to T3 Code and run nothing (`proveT3SignIn`) then decides whether it says connected.
//
// What is written is a short list of fixed things, never a filter of what was read:
//   mcp.servers.t3code   {enabled: false, url, transport: "streamable-http", auth: "oauth",
//                         toolFilter: {include: ["t3_thread_send"]}}
// and, once the gateway has it, a receipt in the person's own preferences on the gateway
// (`users.prefs`, `clawtrate.t3code`): the address and the settings' hash after the write. An entry
// is Clawtrate's only with a receipt for its address; any other `t3code` entry, one of exactly
// Clawtrate's shape included, was added outside Clawtrate: it is shown and left alone. Nothing else
// is ever touched. Disconnecting removes exactly the entry, then the receipt.

import {
  MAX_ERROR_JSON_CHARS,
  MAX_T3_ADDRESS_CHARS,
  MAX_T3_HASH_CHARS,
  MAX_T3_LINK_CHARS,
} from "./state-bounds.ts";
import { loopbackHost } from "./gateway-url.ts";

type RawRecord = Record<string, unknown>;
const rec = (value: unknown): RawRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as RawRecord) : {};

/** The gateway's name for T3 Code's server; its tools would reach a bot as `t3code__<tool>`. */
export const T3_SERVER = "t3code";
/** The only T3 Code tool the gateway would list from the server: sending to a thread. */
export const T3_INCLUDED_TOOL = "t3_thread_send";
/** Where Clawtrate keeps its receipt, in the person's preferences on the gateway. */
export const T3_RECEIPT_KEY = "clawtrate.t3code";
/**
 * T3 Code's usual address when it runs on the gateway's computer: its server's default port, and
 * `/mcp` on it. Only the packaged app offers it (`HostInfo.t3CodeAddress`); it is never fetched.
 */
export const T3_USUAL_ADDRESS = "http://127.0.0.1:3773/mcp";

/** An address at T3 Code's own port on the machine it names: what a development build refuses. */
export function atT3sOwnPort(url: string): boolean {
  try {
    const parsed = new URL(url);
    const port = parsed.port === "" ? (parsed.protocol === "https:" ? "443" : "80") : parsed.port;
    const local = loopbackHost(parsed.hostname);
    return local && port === new URL(T3_USUAL_ADDRESS).port;
  } catch {
    return false;
  }
}
/**
 * The longest the server stays on for a sign-in. The gateway holds a link ten minutes, and an
 * expired one also changes at the next ask, so Clawtrate stops asking, and switches the server off,
 * a minute before: a changed link is then never an expired one.
 */
export const T3_WINDOW_MS = 9 * 60_000;
/** T3 Code's sign-in lasts 30 days and is never refreshed: after it, Connect again. */
export const T3_SIGN_IN_MS = 30 * 24 * 60 * 60_000;

export type T3AddressProblem =
  | "empty"
  | "too-long"
  | "not-an-address"
  | "not-secure"
  | "not-plain"
  /** A development build never uses T3 Code's own port on its own machine (`T3_USUAL_ADDRESS`). */
  | "own-port";

/**
 * The address as the gateway will use it, or why it can't be: `https`, or `http` only to a
 * loopback address (the gateway's own machine, as the gateway sees it). Nothing that could carry a
 * secret: no user name or password, no `?` and nothing after `#`. Nothing is fetched to check it.
 */
export function t3Address(text: string): { url: string } | { problem: T3AddressProblem } {
  const value = text.trim();
  if (value === "") return { problem: "empty" };
  if (value.length > MAX_T3_ADDRESS_CHARS) return { problem: "too-long" };
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { problem: "not-an-address" };
  }
  if (!url.hostname) return { problem: "not-an-address" };
  if (url.username || url.password || url.search || value.includes("?") || value.includes("#"))
    return { problem: "not-plain" };
  // The address as the URL parser writes it; the length is checked again in that form.
  const href = url.toString();
  if (href.length > MAX_T3_ADDRESS_CHARS) return { problem: "too-long" };
  if (url.protocol === "https:") return { url: href };
  if (url.protocol === "http:" && loopbackHost(url.hostname)) return { url: href };
  return { problem: url.protocol === "http:" ? "not-secure" : "not-an-address" };
}

/**
 * The one address a press uses on a gateway not known to be on this computer, chosen before
 * anything is written: the one the person typed for this press; else the one a sign-in last worked
 * at; else T3 Code published beside the gateway, `https://<the host the app reaches it at>/mcp`
 * (`inferred`). Never at loopback; null when none is left. `retry` is what the field holds if the
 * press doesn't connect: the address tried, or after a remembered one, the inferred one. An
 * address with no path is T3 Code's page: its `/mcp` is used.
 */
export function t3AddressAway(
  typed: string | null,
  worked: string | null,
  gatewayHost: string,
): { url: string; inferred: boolean; retry: string } | null {
  const usable = (text: string | null) => {
    const checked = text === null ? null : t3Address(text);
    if (!checked || "problem" in checked) return null;
    if (loopbackHost(new URL(checked.url).hostname)) return null;
    return t3McpAddress(checked.url);
  };
  const inferred = gatewayHost === "" ? null : usable(`https://${gatewayHost}/mcp`);
  const own = usable(typed);
  if (own) return { url: own, inferred: false, retry: own };
  const kept = usable(worked);
  if (kept) return { url: kept, inferred: false, retry: inferred ?? kept };
  return inferred ? { url: inferred, inferred: true, retry: inferred } : null;
}

/** An address `t3Address` accepted, with no path: T3 Code's page, whose server is at `/mcp`. */
export function t3McpAddress(url: string): string {
  const parsed = new URL(url);
  return parsed.pathname === "/" ? `${parsed.protocol}//${parsed.host}/mcp` : url;
}

/**
 * The address a press with nothing typed uses, chosen as the press chooses it: on a gateway known
 * to be on this computer, Clawtrate's entry, else the address the host offers; on another
 * computer, `t3AddressAway` with nothing typed, never at loopback. Null when the person has to
 * give one.
 */
export function t3Planned(
  view: T3CodeView,
  offered: string | null,
  here: boolean,
  gatewayHost: string,
): string | null {
  const ours = view.entry === "ours" ? view.url : null;
  if (here) return ours ?? offered;
  const worked = ours !== null && view.signedInAt !== null ? ours : null;
  return t3AddressAway(null, worked, gatewayHost)?.url ?? null;
}

/** T3 Code's sign-in page, on the origin it was asked at (`McpOAuth.ts`'s authorization endpoint). */
const T3_AUTHORIZE_PATH = "/oauth/mcp/authorize";

/**
 * Whether a sign-in link sends a browser on another computer to the server the gateway reached: T3
 * Code builds its link from the address it was asked at, so its origin is that address's, and it
 * is never at loopback. For an inferred address the link is T3 Code's own page, not another
 * service on that host.
 */
export function t3LinkAt(link: string, address: string, inferred: boolean): boolean {
  try {
    const at = new URL(link);
    const asked = new URL(address);
    return (
      `${at.protocol}//${at.host}` === `${asked.protocol}//${asked.host}` &&
      !loopbackHost(at.hostname) &&
      (!inferred || at.pathname === T3_AUTHORIZE_PATH)
    );
  } catch {
    return false;
  }
}

/**
 * An address as it may be shown: without its user name, password, query and fragment, whatever
 * entry it comes from. Null when it isn't an address.
 */
export function shownAddress(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MAX_T3_ADDRESS_CHARS) return null;
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`.slice(0, MAX_T3_ADDRESS_CHARS);
  } catch {
    return null;
  }
}

/** The one server entry Clawtrate writes, for an address `t3Address` accepted: switched off. */
export function t3Entry(url: string, enabled = false) {
  return {
    enabled,
    url,
    transport: "streamable-http",
    auth: "oauth",
    toolFilter: { include: [T3_INCLUDED_TOOL] },
  };
}

/**
 * Clawtrate's receipt for the entry it wrote: its address, and the settings' hash after it; while
 * a sign-in window is open, when it opened; once a sign-in was proved, when.
 */
export type T3Receipt = { address: string; hash: string; windowAt?: number; signedInAt?: number };

const time = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

/** A receipt as the preference holds it, or null when it isn't one. */
export function readReceipt(value: unknown): T3Receipt | null {
  const { address, hash, windowAt, signedInAt } = rec(value);
  if (typeof address !== "string" || !("url" in t3Address(address))) return null;
  if (typeof hash !== "string" || hash === "" || hash.length > MAX_T3_HASH_CHARS) return null;
  const opened = time(windowAt);
  const proved = time(signedInAt);
  return {
    address,
    hash,
    ...(opened === undefined ? {} : { windowAt: opened }),
    ...(proved === undefined ? {} : { signedInAt: proved }),
  };
}

/** The receipt's preference as read: absent, the raw value, or no preferences for this connection. */
type ReceiptRead = { kept: true; raw: unknown } | { kept: false };

/** Whether this entry is Clawtrate's: its own shape, off or on, at the address its receipt names. */
const isOurs = (entry: unknown, receipt: T3Receipt | null): boolean => {
  if (!receipt || entry === undefined) return false;
  const shown = JSON.stringify(entry);
  return (
    shown === JSON.stringify(t3Entry(receipt.address)) ||
    shown === JSON.stringify(t3Entry(receipt.address, true))
  );
};

export type T3CodeView = {
  /** No `t3code` entry; Clawtrate's own (its receipt names it); or one added outside Clawtrate. */
  entry: "none" | "ours" | "theirs";
  /** The entry's address, as it may be shown (`shownAddress`). */
  url: string | null;
  /** The saved settings are the ones the running gateway applied (its applied hash). */
  applied: boolean;
  /** This connection has preferences on the gateway, where the receipt is kept. */
  receipts: boolean;
  /** The entry is switched on: every bot of the gateway can reach T3 Code's tool. */
  on: boolean;
  /** Clawtrate's entry: when its sign-in window opened, while it is open. */
  windowAt: number | null;
  /** Clawtrate's entry: when its sign-in was last proved. */
  signedInAt: number | null;
  /** The gateway has the sign-in by link (2026.12.1); unknown to a bare read (`linkSignIn` sets it). */
  linkSignIn?: boolean;
};

/** What the gateway's settings (`config.get`'s answer) and the receipt say of T3 Code. */
export function readT3Code(answer: unknown, receipt: ReceiptRead): T3CodeView {
  const read = rec(answer);
  const entry = rec(rec(rec(read.config).mcp).servers)[T3_SERVER];
  const held = receipt.kept ? readReceipt(receipt.raw) : null;
  const ours = isOurs(entry, held);
  return {
    entry: entry === undefined ? "none" : ours ? "ours" : "theirs",
    url: entry === undefined ? null : shownAddress(rec(entry).url),
    applied:
      read.configRevisionHash === undefined || read.appliedConfigHash === read.configRevisionHash,
    receipts: receipt.kept,
    on: entry !== undefined && rec(entry).enabled === true,
    windowAt: ours ? (held?.windowAt ?? null) : null,
    signedInAt: ours ? (held?.signedInAt ?? null) : null,
  };
}

export type T3Patch = { patch: RawRecord; replacePaths: string[] };

/** The patch that saves T3 Code's address: the one entry, switched off. */
export function connectPatch(url: string): T3Patch {
  return { patch: { mcp: { servers: { [T3_SERVER]: t3Entry(url) } } }, replacePaths: [] };
}

/**
 * The patch that takes out exactly the entry. The gateway takes a write that removes array entries
 * only when it names each such array (`replacePaths`): the entry's own tool list.
 */
export function disconnectPatch(): T3Patch {
  return {
    patch: { mcp: { servers: { [T3_SERVER]: null } } },
    replacePaths: [`mcp.servers.${T3_SERVER}.toolFilter.include`],
  };
}

export type T3Request = (method: string, params: RawRecord) => Promise<unknown>;

/**
 * How a write reaches the gateway, and how to tell its own answer from a lost one. The caller
 * binds `request` to one gateway and one connection: a request it refuses throws, and the step
 * ends there.
 */
export type T3Gateway = {
  request: T3Request;
  /** The gateway answered this error (a refusal in its words); otherwise the answer was lost. */
  answered: (error: unknown) => boolean;
  /** The caller's binding stopped the step (another gateway or connection): it ends there. */
  stopped?: (error: unknown) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type T3Outcome =
  | { status: "done"; view: T3CodeView }
  /** Saved, and the running gateway hasn't applied it (reload off, or a restart pending). */
  | { status: "saved"; view: T3CodeView }
  /** The gateway's settings changed after they were read: read again, nothing was written. */
  | { status: "changed"; view: T3CodeView }
  /** The write's answer was lost: what the gateway holds now, read again (null: that read failed). */
  | { status: "unsure"; view: T3CodeView | null }
  /** The entry is saved, and Clawtrate couldn't keep its receipt: it shows as added outside. */
  | { status: "unrecorded"; view: T3CodeView }
  | {
      status: "refused";
      reason: "address" | "theirs" | "nothing" | "gateway" | "no-hash" | "no-receipts";
      problem?: T3AddressProblem;
      message?: string;
      /** For a switch, what the gateway holds after the refusal, read back (null: that read failed). */
      view?: T3CodeView | null;
    };

/** The receipt's preference now. */
async function readReceiptPref(request: T3Request): Promise<ReceiptRead> {
  const answer = rec(await request("users.prefs.get", { keys: [T3_RECEIPT_KEY] }));
  if (answer.status !== "ok") return { kept: false };
  const entries = rec(answer.entries);
  return {
    kept: true,
    raw: Object.hasOwn(entries, T3_RECEIPT_KEY) ? entries[T3_RECEIPT_KEY] : null,
  };
}

/** What T3 Code is on the gateway now. */
export async function loadT3Code(request: T3Request): Promise<T3CodeView> {
  const config = await request("config.get", {});
  return readT3Code(config, await readReceiptPref(request));
}

const STALE = /config changed since last load|base hash/i;
const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const READ_BACK_MS = 20_000;
const hashOf = (read: RawRecord) =>
  typeof read.hash === "string" && read.hash.trim() !== "" ? read.hash : null;

/**
 * One `config.patch` held to the hash of the read it was built from, then reads until the running
 * gateway applied it, then the receipt (`record`). A read without a hash writes nothing. Only an
 * applied read is "done"; a write the gateway refused because the settings changed meanwhile is
 * never sent again.
 */
async function write(
  gateway: T3Gateway,
  build: (view: T3CodeView) => T3Patch | T3Outcome,
  /** Whether a read after a lost answer shows this write taken: the entry exactly as it writes it. */
  took: (view: T3CodeView, after: RawRecord) => boolean,
  record: (after: RawRecord, held: T3Receipt | null) => RawRecord,
): Promise<T3Outcome> {
  const { request, now = Date.now, sleep = realSleep } = gateway;
  const before = rec(await request("config.get", {}));
  const receipt = await readReceiptPref(request);
  const baseHash = hashOf(before);
  if (baseHash === null) return { status: "refused", reason: "no-hash" };
  if (!receipt.kept) return { status: "refused", reason: "no-receipts" };
  const built = build(readT3Code(before, receipt));
  if ("status" in built) return built;
  try {
    await request("config.patch", {
      raw: JSON.stringify(built.patch),
      baseHash,
      ...(built.replacePaths.length > 0 ? { replacePaths: built.replacePaths } : {}),
    });
  } catch (error) {
    if (gateway.stopped?.(error)) throw error;
    // A lost answer may have been taken: what the gateway holds is read, never written again.
    // Only a read that shows exactly this write goes on to its receipt.
    if (!gateway.answered(error)) {
      const read = await request("config.get", {}).then(rec, (again: unknown) => {
        if (gateway.stopped?.(again)) throw again;
        return null;
      });
      if (!read || !took(readT3Code(read, receipt), read))
        return { status: "unsure", view: read ? readT3Code(read, receipt) : null };
      return settle(gateway, read, receipt, record);
    }
    const message = error instanceof Error ? error.message : String(error);
    if (STALE.test(message)) return { status: "changed", view: await loadT3Code(request) };
    return {
      status: "refused",
      reason: "gateway",
      message: message.slice(0, MAX_ERROR_JSON_CHARS),
    };
  }
  const started = now();
  let after = rec(await request("config.get", {}));
  for (
    let reads = 1;
    !readT3Code(after, receipt).applied && reads < 100 && now() - started < READ_BACK_MS;
    reads += 1
  ) {
    await sleep(200);
    after = rec(await request("config.get", {}));
  }
  return settle(gateway, after, receipt, record);
}

/** After a write the gateway took: the receipt, then what is shown. */
async function settle(
  gateway: T3Gateway,
  after: RawRecord,
  receipt: ReceiptRead,
  record: (after: RawRecord, held: T3Receipt | null) => RawRecord,
): Promise<T3Outcome> {
  const { request } = gateway;
  const view = readT3Code(after, receipt);
  // The receipt, held to the preference as it was read: another device's change is never written
  // over. Its answer decides only what is shown; the entry is on the gateway either way.
  const entries = record(after, receipt.kept ? readReceipt(receipt.raw) : null);
  const kept = await request("users.prefs.set", {
    entries,
    expectedEntries: { [T3_RECEIPT_KEY]: receipt.kept ? (receipt.raw ?? null) : null },
  }).then(
    (answer) => rec(answer).status === "ok",
    (error: unknown) => {
      if (gateway.stopped?.(error)) throw error;
      return false;
    },
  );
  const next = kept
    ? readT3Code(after, { kept: true, raw: entries[T3_RECEIPT_KEY] })
    : await loadT3Code(request);
  if (!kept && next.entry !== "none" && next.entry !== "ours")
    return { status: "unrecorded", view: next };
  return { status: view.applied ? "done" : "saved", view: next };
}

/** Save T3 Code's address on the gateway, switched off. Admin; the caller checks the connection. */
export function connectT3Code(gateway: T3Gateway, address: string): Promise<T3Outcome> {
  const checked = t3Address(address);
  if ("problem" in checked)
    return Promise.resolve({ status: "refused", reason: "address", problem: checked.problem });
  const entry = JSON.stringify(t3Entry(checked.url));
  return write(
    gateway,
    // Any entry there already, Clawtrate's or not, is left as it is.
    (view) =>
      view.entry === "none" ? connectPatch(checked.url) : { status: "refused", reason: "theirs" },
    (_view, after) => JSON.stringify(rec(rec(rec(after.config).mcp).servers)[T3_SERVER]) === entry,
    (after) => ({ [T3_RECEIPT_KEY]: { address: checked.url, hash: hashOf(after) ?? "unread" } }),
  );
}

/** Take T3 Code's address out: only an entry Clawtrate wrote, then its receipt. */
export function disconnectT3Code(gateway: T3Gateway): Promise<T3Outcome> {
  return write(
    gateway,
    (view) =>
      view.entry === "ours"
        ? disconnectPatch()
        : { status: "refused", reason: view.entry === "none" ? "nothing" : "theirs" },
    (view) => view.entry === "none",
    () => ({ [T3_RECEIPT_KEY]: null }),
  );
}

// Signing in ------------------------------------------------------------------------------------
// The steps; the engine that runs a sign-in window and owns its link is `t3-sign-in.ts`.

/** What the window keeps in the receipt besides the address: a time set, or taken out (null). */
type Marks = { windowAt?: number | null; signedInAt?: number | null };

/** The entry an attempt started on: its address, and the window it recorded. */
export type T3Attempt = { url: string; windowAt: number };

/** Whether the gateway still holds the entry this attempt started on. */
export const sameAttempt = (view: T3CodeView, attempt: T3Attempt): boolean =>
  view.entry === "ours" &&
  view.url === shownAddress(attempt.url) &&
  view.windowAt === attempt.windowAt;

/**
 * Switch Clawtrate's entry on or off: one `config.patch` of `enabled` alone, held to the hash of
 * the read it was built from and read back, then the receipt's marks. With `only`, nothing is
 * written unless the entry read is still that one. Whatever the answer, what is shown comes from a
 * read: a refused or lost switch is read back, never guessed.
 */
export async function switchT3Code(
  gateway: T3Gateway,
  on: boolean,
  marks: Marks = {},
  only?: (view: T3CodeView) => boolean,
): Promise<T3Outcome> {
  const outcome = await write(
    gateway,
    (view) =>
      only && !only(view)
        ? { status: "changed", view }
        : view.entry === "ours"
          ? { patch: { mcp: { servers: { [T3_SERVER]: { enabled: on } } } }, replacePaths: [] }
          : { status: "refused", reason: view.entry === "none" ? "nothing" : "theirs" },
    (view) => view.entry === "ours" && view.on === on,
    (after, held) => {
      const next: RawRecord = { ...(held ?? {}), hash: hashOf(after) ?? "unread" };
      for (const [key, value] of Object.entries(marks))
        if (value === null) delete next[key];
        else next[key] = value;
      return { [T3_RECEIPT_KEY]: next };
    },
  );
  if (outcome.status !== "refused") return outcome;
  const view = await loadT3Code(gateway.request).catch((error: unknown) => {
    if (gateway.stopped?.(error)) throw error;
    return null;
  });
  return { ...outcome, view };
}

/**
 * The window's start, written to the receipt and read back before the server is switched on: a
 * switched-on entry of Clawtrate's then always has its window recorded, or someone else switched
 * it on.
 */
export async function markT3Window(gateway: T3Gateway, windowAt: number): Promise<T3Outcome> {
  const { request } = gateway;
  const receipt = await readReceiptPref(request);
  const view = readT3Code(await request("config.get", {}), receipt);
  if (!receipt.kept) return { status: "refused", reason: "no-receipts" };
  const held = readReceipt(receipt.raw);
  if (view.entry !== "ours" || !held)
    return { status: "refused", reason: view.entry === "none" ? "nothing" : "theirs" };
  try {
    await request("users.prefs.set", {
      entries: { [T3_RECEIPT_KEY]: { ...held, windowAt } },
      expectedEntries: { [T3_RECEIPT_KEY]: receipt.raw },
    });
  } catch (error) {
    if (gateway.stopped?.(error)) throw error;
  }
  const after = await loadT3Code(request);
  return after.windowAt === windowAt
    ? { status: "done", view: after }
    : { status: "unsure", view: after };
}

/** A sign-in window Clawtrate recorded, found on by a connect with no attempt of its own running. */
export function strayWindow(view: T3CodeView): boolean {
  return view.entry === "ours" && view.on && view.windowAt !== null;
}

/** Whether a proved sign-in still holds: T3 Code's lasts `T3_SIGN_IN_MS` and is never refreshed. */
export function signedIn(view: T3CodeView, now: number): boolean {
  return view.signedInAt !== null && now - view.signedInAt < T3_SIGN_IN_MS;
}

/** A gateway's answer to `mcp.authLogin {serverName}`: done, or the link to open. */
export function readLogin(
  answer: unknown,
): { authorized: true } | { link: string; returnTo: string | null; state: string | null } | null {
  const read = rec(answer);
  if (read.status === "authorized") return { authorized: true };
  const link = read.authorizationUrl;
  if (read.status !== "redirect" || typeof link !== "string" || link.length > MAX_T3_LINK_CHARS)
    return null;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  return { link, returnTo: loopbackReturn(read), state: linkState(url.search) };
}

/** The link's one `state`, decoded as a query is; null when it has none, or more than one. */
function linkState(search: string): string | null {
  const states = search
    .replace(/^\?/, "")
    .split("&")
    .filter((part) => part.startsWith("state="));
  if (states.length !== 1) return null;
  try {
    return decodeURIComponent(states[0]!.slice("state=".length).replace(/\+/g, " "));
  } catch {
    return null;
  }
}

/**
 * Where the browser's return lands when only the gateway's own computer can reach it: the
 * gateway's loopback callback (`http://127.0.0.1[:<port>]/…`, port 80 when none is written) and
 * no public origin. Null otherwise.
 */
function loopbackReturn(read: RawRecord): string | null {
  if (read.usesPublicOrigin === true || typeof read.redirectUrl !== "string") return null;
  try {
    const url = new URL(read.redirectUrl);
    return url.protocol === "http:" && url.hostname === "127.0.0.1" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The proof's tool: a `t3code__` name no tool has (the entry lists only `t3_thread_send`), so
 * asking for it makes the gateway connect to T3 Code with its sign-in and run nothing.
 */
export const T3_CHECK_TOOL = `${T3_SERVER}__clawtrate_sign_in_check`;

/**
 * The gateway's answer to `tools.invoke` of `T3_CHECK_TOOL`: connected only when it reached T3
 * Code's tools and found no such tool (`not_found`). "Requires OAuth authorization", a refusal or
 * anything else is no proof.
 */
export function readProof(answer: unknown): boolean {
  const read = rec(answer);
  return read.ok === false && rec(read.error).code === "not_found";
}

/** One real signed-in call, while the server is still on: no session, no turn, no tool run. */
export async function proveT3SignIn(gateway: T3Gateway): Promise<boolean> {
  try {
    return readProof(await gateway.request("tools.invoke", { name: T3_CHECK_TOOL }));
  } catch (error) {
    if (gateway.stopped?.(error)) throw error;
    return false;
  }
}
