// Connecting T3 Code to the gateway (docs/design/bots.md section 16). Only the gateway talks to T3
// Code: Clawtrate writes one tool server entry to the gateway's settings and, in the same
// `config.patch`, a deny of that server's tools beside each bot's own denies, so no bot gets T3
// Code's tools by connecting it. It never fetches the address, and keeps no T3 Code credential: the
// gateway signs in to T3 Code itself, and the person approves it on T3 Code's page.
//
// What is written is a short list of fixed things, never a filter of what was read:
//   mcp.servers.t3code                 {url, transport: "streamable-http", auth: "oauth",
//                                       toolFilter: {include: ["t3_thread_send"]}}
//   agents.entries.<bot>.tools.deny    the bot's own list, as it is, and "t3code__*"
// A `t3code` entry Clawtrate did not write is shown as it is and left alone; other servers and a
// bot's own lists are never touched. Disconnecting removes exactly the entry and those denies.

import { MAX_ERROR_JSON_CHARS, MAX_T3_ADDRESS_CHARS, MAX_T3_BOTS } from "./state-bounds.ts";

type RawRecord = Record<string, unknown>;
const rec = (value: unknown): RawRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as RawRecord) : {};

/** The gateway's name for T3 Code's server; its tools reach a bot as `t3code__<tool>`. */
export const T3_SERVER = "t3code";
/** The deny Clawtrate adds beside each bot's own: every tool of that server. */
export const T3_DENY = `${T3_SERVER}__*`;
/** The only T3 Code tool the gateway lists from the server: sending to a thread. */
export const T3_INCLUDED_TOOLS = ["t3_thread_send"] as const;

export type T3AddressProblem = "empty" | "too-long" | "not-an-address" | "not-secure";

/**
 * The address as the gateway will use it, or why it can't be: `https`, or `http` only to a
 * loopback address (the gateway's own machine, as the gateway sees it). No user name or password
 * in it, and nothing after `#`. Nothing is fetched to check it.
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
  if (url.username || url.password || value.includes("#") || !url.hostname)
    return { problem: "not-an-address" };
  // The address as the URL parser writes it; the length is checked again in that form.
  const href = url.toString();
  if (href.length > MAX_T3_ADDRESS_CHARS) return { problem: "too-long" };
  if (url.protocol === "https:") return { url: href };
  if (url.protocol === "http:" && isLoopback(url.hostname)) return { url: href };
  return { problem: url.protocol === "http:" ? "not-secure" : "not-an-address" };
}

function isLoopback(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "[::1]") return true;
  const parts = host.split(".");
  return parts.length === 4 && parts[0] === "127" && parts.every((part) => /^\d{1,3}$/.test(part));
}

/** The one server entry Clawtrate writes, for an address `t3Address` accepted. */
export function t3Entry(url: string) {
  return {
    url,
    transport: "streamable-http",
    auth: "oauth",
    toolFilter: { include: [...T3_INCLUDED_TOOLS] },
  };
}

const isOurs = (entry: unknown): entry is ReturnType<typeof t3Entry> => {
  const e = rec(entry);
  return (
    typeof e.url === "string" &&
    "url" in t3Address(e.url) &&
    JSON.stringify(e) === JSON.stringify(t3Entry(e.url))
  );
};

const denyOf = (config: RawRecord, botId: string): unknown[] | null => {
  const deny = rec(rec(rec(rec(rec(config.agents).entries)[botId]).tools)).deny;
  return Array.isArray(deny) ? deny : null;
};

export type T3CodeView = {
  /** No `t3code` entry; Clawtrate's own; or one Clawtrate did not write, shown as it is. */
  entry: "none" | "ours" | "theirs";
  /** The entry's address: Clawtrate's, or the other entry's when it names one. */
  url: string | null;
  /** The saved settings are the ones the running gateway applied (its applied hash). */
  applied: boolean;
  /** With Clawtrate's entry: bots that don't deny its tools (made after it was connected). */
  undenied: string[];
  /**
   * Where on the gateway's own address its page signs in to tool servers (Settings › MCP, under
   * `gateway.controlUi.basePath`); null when the gateway serves no page.
   */
  signInPath: string | null;
};

/** The gateway page's path for its MCP settings, from its settings; null when it serves none. */
function signInPathOf(config: RawRecord): string | null {
  const ui = rec(rec(config.gateway).controlUi);
  if (ui.enabled === false) return null;
  const base = typeof ui.basePath === "string" ? ui.basePath.trim().replace(/\/+$/, "") : "";
  if (base !== "" && !/^\/[A-Za-z0-9._~\-/]*$/.test(base)) return null;
  return `${base}/settings/mcp`;
}

/** What the gateway's settings (`config.get`'s answer) say of T3 Code, for these bots. */
export function readT3Code(answer: unknown, bots: readonly string[]): T3CodeView {
  const read = rec(answer);
  const config = rec(read.config);
  const entry = rec(rec(config.mcp).servers)[T3_SERVER];
  const ours = isOurs(entry);
  const url = rec(entry).url;
  return {
    entry: entry === undefined ? "none" : ours ? "ours" : "theirs",
    url: typeof url === "string" ? url.slice(0, MAX_T3_ADDRESS_CHARS) : null,
    applied:
      read.configRevisionHash === undefined || read.appliedConfigHash === read.configRevisionHash,
    undenied: ours
      ? bots.filter((bot) => !(denyOf(config, bot) ?? []).includes(T3_DENY)).slice(0, MAX_T3_BOTS)
      : [],
    signInPath: signInPathOf(config),
  };
}

export type T3Patch = { patch: RawRecord; replacePaths: string[] };

/** The patch that connects T3 Code at `url`: the entry, and the deny on each bot lacking it. */
export function connectPatch(answer: unknown, bots: readonly string[], url: string): T3Patch {
  const config = rec(rec(answer).config);
  const entries: RawRecord = {};
  for (const bot of bots) {
    const own = denyOf(config, bot) ?? [];
    if (own.includes(T3_DENY)) continue;
    entries[bot] = { tools: { deny: [...own, T3_DENY] } };
  }
  return {
    patch: {
      mcp: { servers: { [T3_SERVER]: t3Entry(url) } },
      ...(Object.keys(entries).length > 0 ? { agents: { entries } } : {}),
    },
    replacePaths: [],
  };
}

/**
 * The patch that takes out exactly what `connectPatch` wrote: the entry, and that one deny. The
 * gateway takes a write that removes array entries only when it names each such array
 * (`replacePaths`): the entry's own tool list, and each deny it shortens or removes.
 */
export function disconnectPatch(answer: unknown, bots: readonly string[]): T3Patch {
  const config = rec(rec(answer).config);
  const entries: RawRecord = {};
  const replacePaths: string[] = [];
  const entry = rec(rec(rec(config.mcp).servers)[T3_SERVER]);
  if (Array.isArray(rec(entry.toolFilter).include))
    replacePaths.push(`mcp.servers.${T3_SERVER}.toolFilter.include`);
  for (const bot of bots) {
    const own = denyOf(config, bot);
    if (!own?.includes(T3_DENY)) continue;
    const kept = own.filter((each) => each !== T3_DENY);
    // A list that held only that deny goes as it came.
    entries[bot] = { tools: { deny: kept.length === 0 ? null : kept } };
    replacePaths.push(`agents.entries.${bot}.tools.deny`);
  }
  return {
    patch: {
      mcp: { servers: { [T3_SERVER]: null } },
      ...(Object.keys(entries).length > 0 ? { agents: { entries } } : {}),
    },
    replacePaths,
  };
}

export type T3Request = (method: string, params: RawRecord) => Promise<unknown>;

/** How a write reaches the gateway, and how to tell its own answer from a lost one. */
export type T3Gateway = {
  request: T3Request;
  /** The gateway answered this error (a refusal in its words); otherwise the answer was lost. */
  answered: (error: unknown) => boolean;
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
  | {
      status: "refused";
      reason: "address" | "theirs" | "too-many-bots" | "nothing" | "gateway";
      problem?: T3AddressProblem;
      message?: string;
    };

/** The bots that exist on the gateway (`agents.list`), at most `MAX_T3_BOTS`, or null past it. */
async function botsOf(request: T3Request): Promise<string[] | null> {
  const agents = rec(await request("agents.list", {})).agents;
  const ids = (Array.isArray(agents) ? agents : [])
    .map((agent) => rec(agent).id)
    .filter((id): id is string => typeof id === "string" && id !== "");
  const unique = [...new Set(ids)];
  return unique.length > MAX_T3_BOTS ? null : unique;
}

/** What T3 Code is on the gateway now. */
export async function loadT3Code(request: T3Request): Promise<T3CodeView> {
  const bots = (await botsOf(request)) ?? [];
  return readT3Code(await request("config.get", {}), bots);
}

const STALE = /config changed since last load|base hash/i;
const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const READ_BACK_MS = 20_000;

/**
 * One `config.patch` with the hash of the read it was built from, then reads until the running
 * gateway applied it. Only an applied read is "done"; a write the gateway refused because the
 * settings changed meanwhile is never sent again.
 */
async function write(
  gateway: T3Gateway,
  build: (answer: unknown, bots: string[]) => T3Patch | T3Outcome,
): Promise<T3Outcome> {
  const { request, now = Date.now, sleep = realSleep } = gateway;
  const bots = await botsOf(request);
  if (bots === null) return { status: "refused", reason: "too-many-bots" };
  const before = rec(await request("config.get", {}));
  const built = build(before, bots);
  if ("status" in built) return built;
  try {
    await request("config.patch", {
      raw: JSON.stringify(built.patch),
      ...(typeof before.hash === "string" ? { baseHash: before.hash } : {}),
      ...(built.replacePaths.length > 0 ? { replacePaths: built.replacePaths } : {}),
    });
  } catch (error) {
    // A lost answer may have been taken: what the gateway holds is read, never written again.
    if (!gateway.answered(error))
      return { status: "unsure", view: await loadT3Code(request).catch(() => null) };
    const message = error instanceof Error ? error.message : String(error);
    if (STALE.test(message)) return { status: "changed", view: await loadT3Code(request) };
    return {
      status: "refused",
      reason: "gateway",
      message: message.slice(0, MAX_ERROR_JSON_CHARS),
    };
  }
  const started = now();
  let view = readT3Code(await request("config.get", {}), bots);
  for (let reads = 1; !view.applied && reads < 100 && now() - started < READ_BACK_MS; reads += 1) {
    await sleep(200);
    view = readT3Code(await request("config.get", {}), bots);
  }
  return { status: view.applied ? "done" : "saved", view };
}

/** Connect T3 Code at the address the person gave. Admin; the caller checks the connection. */
export function connectT3Code(gateway: T3Gateway, address: string): Promise<T3Outcome> {
  const checked = t3Address(address);
  if ("problem" in checked)
    return Promise.resolve({ status: "refused", reason: "address", problem: checked.problem });
  return write(gateway, (answer, bots) => {
    const view = readT3Code(answer, bots);
    if (view.entry === "theirs") return { status: "refused", reason: "theirs" };
    return connectPatch(answer, bots, checked.url);
  });
}

/** Disconnect T3 Code: only an entry Clawtrate wrote, and its denies. */
export function disconnectT3Code(gateway: T3Gateway): Promise<T3Outcome> {
  return write(gateway, (answer, bots) => {
    const view = readT3Code(answer, bots);
    if (view.entry === "theirs") return { status: "refused", reason: "theirs" };
    if (view.entry === "none") return { status: "refused", reason: "nothing" };
    return disconnectPatch(answer, bots);
  });
}
