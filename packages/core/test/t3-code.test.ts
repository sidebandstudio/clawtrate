// T3 Code's address on the gateway (t3-code.ts): what is written (the one entry, switched off, and
// the receipt), what is never touched, and what decides that an entry is Clawtrate's, against a
// gateway held in memory that merges patches as `config.patch` does and keeps preferences as
// `users.prefs` does.
import { describe, expect, it } from "vitest";
import {
  atT3sOwnPort,
  connectPatch,
  connectT3Code,
  disconnectT3Code,
  loadT3Code,
  readProof,
  shownAddress,
  signedIn,
  t3Address,
  T3_CHECK_TOOL,
  T3_RECEIPT_KEY,
  T3_SIGN_IN_MS,
  T3_USUAL_ADDRESS,
  T3_WINDOW_MS,
  type T3Gateway,
  readLogin,
  t3AddressAway,
  t3LinkAt,
} from "../src/t3-code.ts";
import { enforceState, MAX_T3_ADDRESS_CHARS } from "../src/state-bounds.ts";
import { ClawtrateClient } from "../src/client.ts";
import { ADMIN_SCOPES } from "../src/scopes.ts";
import { gatewayStamp, initialState } from "../src/types.ts";
import { FAST, identifiedGateway, URL_A, URL_B } from "./client-harness.ts";
import { guidesOff, helloOk, memoryStorage, testHost, tokenKey, until } from "./fake-gateway.ts";
import {
  initialT3Code,
  T3_CHECK_MS,
  T3_LEAVE_MS,
  T3SignInEngine,
  type T3CatchReturn,
  type T3CodeState,
} from "../src/t3-sign-in.ts";

/** A user name and password in an address, built in parts so no address-shaped text is written. */
const WITH_PASSWORD = `${["someone", "made-up"].join(":")}${"@"}`;
const WITH_NAME = `someone${"@"}`;

type Json = Record<string, unknown>;
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** RFC 7386, as `config.patch` merges a patch: objects merge, `null` deletes, the rest replaces. */
function merge(target: unknown, patch: unknown): unknown {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) return patch;
  const out: Json =
    target !== null && typeof target === "object" && !Array.isArray(target)
      ? { ...(target as Json) }
      : {};
  for (const [key, value] of Object.entries(patch as Json)) {
    if (value === null) delete out[key];
    else out[key] = merge(out[key], value);
  }
  return out;
}

class AnswerError extends Error {}
class Stopped extends Error {}

/** The paths of arrays in `before` that `after` shortens, changes away or removes. */
function shrunkArrays(before: unknown, after: unknown, path = ""): string[] {
  if (Array.isArray(before)) {
    const kept = Array.isArray(after) ? after.map((each) => JSON.stringify(each)) : [];
    return before.every((each) => kept.includes(JSON.stringify(each))) ? [] : [path];
  }
  if (before === null || typeof before !== "object") return [];
  const next = after !== null && typeof after === "object" ? (after as Json) : {};
  return Object.entries(before as Json).flatMap(([key, value]) =>
    shrunkArrays(value, next[key], path ? `${path}.${key}` : key),
  );
}

/** A gateway's settings and the person's preferences, with the hashes `config.get` reports. */
function gateway(
  config: Json,
  options: {
    reloadOff?: boolean;
    staleOnce?: boolean;
    lostOnce?: boolean;
    noHash?: boolean;
    noPrefs?: boolean;
    prefs?: Json;
    /** Another device changes the receipt's preference just before Clawtrate writes it. */
    prefsRaced?: boolean;
    /** The caller's binding stops the step at this request (another gateway or connection). */
    stopAt?: string;
  } = {},
) {
  let revision = 1;
  let applied = 1;
  let stale = options.staleOnce === true;
  let lost = options.lostOnce === true;
  const prefs: Json = clone(options.prefs ?? {});
  const calls: { method: string; params: Json }[] = [];
  const request = async (method: string, params: Json): Promise<unknown> => {
    if (method === options.stopAt) throw new Stopped("stopped");
    calls.push({ method, params: clone(params) });
    if (method === "config.get")
      return {
        config: clone(config),
        ...(options.noHash ? {} : { hash: `h${revision}` }),
        configRevisionHash: `r${revision}`,
        appliedConfigHash: `r${applied}`,
      };
    if (method === "config.patch") {
      if (stale) {
        stale = false;
        // Another device wrote first.
        revision += 1;
        applied = revision;
        throw new AnswerError("config changed since last load; re-run config.get and retry");
      }
      if (params.baseHash !== `h${revision}`)
        throw new AnswerError("config changed since last load");
      const next = merge(config, JSON.parse(String(params.raw))) as Json;
      // As OpenClaw's `config.patch`: an array that loses entries must be named.
      const named = new Set((params.replacePaths as string[] | undefined) ?? []);
      const shrunk = shrunkArrays(config, next).filter((path) => !named.has(path));
      if (shrunk.length > 0)
        throw new AnswerError(
          `config.patch would remove entries from array path(s): ${shrunk.join(", ")}`,
        );
      config = next;
      revision += 1;
      if (!options.reloadOff) applied = revision;
      if (lost) {
        lost = false;
        throw new Error("timed out");
      }
      return { ok: true };
    }
    if (method === "users.prefs.get") {
      if (options.noPrefs) return { status: "no_durable_identity" };
      const keys = (params.keys as string[] | undefined) ?? Object.keys(prefs);
      return {
        status: "ok",
        entries: Object.fromEntries(keys.filter((k) => k in prefs).map((k) => [k, prefs[k]])),
      };
    }
    if (method === "users.prefs.set") {
      if (options.noPrefs) return { status: "no_durable_identity" };
      if (options.prefsRaced) prefs[T3_RECEIPT_KEY] = { someone: "else" };
      // As the gateway compares: null is absent; anything else must be equal.
      for (const [key, value] of Object.entries((params.expectedEntries as Json) ?? {}))
        if (value === null ? key in prefs : JSON.stringify(prefs[key]) !== JSON.stringify(value))
          return { status: "conflict" };
      for (const [key, value] of Object.entries(params.entries as Json))
        if (value === null) delete prefs[key];
        else prefs[key] = value;
      return { status: "ok" };
    }
    throw new Error(`unexpected ${method}`);
  };
  let clock = 0;
  const access: T3Gateway = {
    request,
    answered: (error) => error instanceof AnswerError,
    stopped: (error) => error instanceof Stopped,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  return {
    access,
    calls,
    config: () => config,
    prefs: () => prefs,
    patches: () => calls.filter((c) => c.method === "config.patch"),
    writes: () =>
      calls.filter((c) => c.method === "config.patch" || c.method === "users.prefs.set"),
  };
}

const ADDRESS = "https://code.example.net/mcp";
/** The one entry Clawtrate writes: switched off. */
const ENTRY = {
  enabled: false,
  url: ADDRESS,
  transport: "streamable-http",
  auth: "oauth",
  toolFilter: { include: ["t3_thread_send"] },
};
const BEFORE: Json = {
  mcp: { servers: { coder: { transport: "stdio", command: "/bin/coder", args: [] } } },
  tools: { deny: ["gateway"], allow: ["*"] },
  agents: {
    entries: {
      otto: { workspace: "/w/otto", tools: { deny: ["browser", "exec", "t3code__*"] } },
      pip: { workspace: "/w/pip" },
    },
  },
};
const OURS = { [T3_RECEIPT_KEY]: { address: ADDRESS, hash: "h2" } };
const VIEW = {
  entry: "ours",
  url: ADDRESS,
  applied: true,
  receipts: true,
  on: false,
  windowAt: null,
  signedInAt: null,
};

describe("saving T3 Code's address", () => {
  it("F-482: writes, in one patch held to the read's hash, the one entry switched off and nothing else, then its receipt", async () => {
    const gw = gateway(clone(BEFORE));
    expect(await connectT3Code(gw.access, ADDRESS)).toEqual({ status: "done", view: VIEW });
    expect(gw.calls.map((c) => c.method)).toEqual([
      "config.get",
      "users.prefs.get",
      "config.patch",
      "config.get",
      "users.prefs.set",
    ]);
    const [sent] = gw.patches();
    expect(sent!.params.baseHash).toBe("h1");
    expect(JSON.parse(String(sent!.params.raw))).toEqual({ mcp: { servers: { t3code: ENTRY } } });
    expect(sent!.params.replacePaths).toBeUndefined();
    expect(connectPatch(ADDRESS).patch).toEqual({ mcp: { servers: { t3code: ENTRY } } });
    // Everything else as it was: other servers, the gateway's tools, every bot's own lists.
    expect(gw.config()).toEqual({
      ...BEFORE,
      mcp: { servers: { ...(BEFORE.mcp as { servers: Json }).servers, t3code: ENTRY } },
    });
    // The receipt: the address and the settings' hash after the write, held to its absence.
    expect(gw.calls.at(-1)!.params).toEqual({
      entries: OURS,
      expectedEntries: { [T3_RECEIPT_KEY]: null },
    });
    expect(gw.prefs()).toEqual(OURS);
  });

  it("F-487: no bot can reach T3 Code from it: the server is switched off, and no bot's settings are written", async () => {
    const gw = gateway(clone(BEFORE));
    await connectT3Code(gw.access, ADDRESS);
    const written = JSON.parse(String(gw.patches()[0]!.params.raw)) as Json;
    expect((written.mcp as { servers: { t3code: Json } }).servers.t3code.enabled).toBe(false);
    expect(written.agents).toBeUndefined();
    expect(written.tools).toBeUndefined();
  });

  it("F-482: an entry with no receipt, one of exactly Clawtrate's shape included, was added outside Clawtrate: nothing is written", async () => {
    for (const theirs of [
      ENTRY,
      { url: "https://t3.example.org/mcp", transport: "streamable-http" },
    ]) {
      const config = clone(BEFORE);
      (config.mcp as { servers: Json }).servers.t3code = clone(theirs);
      const gw = gateway(config);
      expect((await loadT3Code(gw.access.request)).entry).toBe("theirs");
      expect(await connectT3Code(gw.access, ADDRESS)).toEqual({
        status: "refused",
        reason: "theirs",
      });
      expect(await disconnectT3Code(gw.access)).toEqual({ status: "refused", reason: "theirs" });
      expect(gw.writes()).toEqual([]);
    }
    // A receipt for another address doesn't make it Clawtrate's either.
    const config = clone(BEFORE);
    (config.mcp as { servers: Json }).servers.t3code = clone(ENTRY);
    const other = gateway(config, {
      prefs: { [T3_RECEIPT_KEY]: { address: "https://other.example.net/mcp", hash: "h1" } },
    });
    expect((await loadT3Code(other.access.request)).entry).toBe("theirs");
    expect(await disconnectT3Code(other.access)).toEqual({ status: "refused", reason: "theirs" });
    expect(other.writes()).toEqual([]);
  });

  it("F-482: connecting never touches an entry already there, Clawtrate's own included", async () => {
    const config = clone(BEFORE);
    (config.mcp as { servers: Json }).servers.t3code = clone(ENTRY);
    const gw = gateway(config, { prefs: OURS });
    expect(await connectT3Code(gw.access, "https://code.example.net/other")).toEqual({
      status: "refused",
      reason: "theirs",
    });
    expect(gw.writes()).toEqual([]);
  });

  it("F-482: an address that isn't https, or http to the gateway's own machine, or that could carry a secret, is refused before anything is sent", async () => {
    const gw = gateway(clone(BEFORE));
    for (const [address, problem] of [
      ["", "empty"],
      ["   ", "empty"],
      ["http://code.example.net/mcp", "not-secure"],
      ["ftp://code.example.net/mcp", "not-an-address"],
      ["not an address", "not-an-address"],
      ["https://code.example.net/mcp?access_token=MADE-UP", "not-plain"],
      ["https://code.example.net/mcp?", "not-plain"],
      ["https://code.example.net/mcp#part", "not-plain"],
      [`https://${WITH_PASSWORD}code.example.net/mcp`, "not-plain"],
      [`https://${WITH_NAME}code.example.net/mcp`, "not-plain"],
      [`https://code.example.net/${"a".repeat(MAX_T3_ADDRESS_CHARS)}`, "too-long"],
    ] as const) {
      expect(t3Address(address), address).toEqual({ problem });
      expect(await connectT3Code(gw.access, address)).toEqual({
        status: "refused",
        reason: "address",
        problem,
      });
    }
    expect(gw.calls).toEqual([]);
    expect(t3Address("http://127.0.0.1:8787/mcp")).toEqual({ url: "http://127.0.0.1:8787/mcp" });
    expect(t3Address("http://localhost/mcp")).toEqual({ url: "http://localhost/mcp" });
    expect(t3Address(" https://code.example.net/mcp ")).toEqual({ url: ADDRESS });
  });

  it("F-482: an entry's address is shown without its name, password, query or fragment", async () => {
    expect(shownAddress(`https://${WITH_PASSWORD}t3.example.org/mcp?access_token=MADE-UP#x`)).toBe(
      "https://t3.example.org/mcp",
    );
    expect(shownAddress("not an address")).toBeNull();
    expect(shownAddress(42)).toBeNull();
    const config = clone(BEFORE);
    (config.mcp as { servers: Json }).servers.t3code = {
      url: "https://t3.example.org/mcp?access_token=MADE-UP",
      transport: "streamable-http",
    };
    expect((await loadT3Code(gateway(config).access.request)).url).toBe(
      "https://t3.example.org/mcp",
    );
  });

  it("F-482: a read without a hash writes nothing", async () => {
    for (const hash of [undefined, "", "  "]) {
      const gw = gateway(clone(BEFORE), { noHash: true });
      if (hash !== undefined) {
        const request = gw.access.request;
        gw.access.request = async (method, params) => {
          const answer = (await request(method, params)) as Json;
          return method === "config.get" ? { ...answer, hash } : answer;
        };
      }
      expect(await connectT3Code(gw.access, ADDRESS)).toEqual({
        status: "refused",
        reason: "no-hash",
      });
      expect(gw.writes()).toEqual([]);
    }
  });

  it("F-482: a connection that keeps no preferences on the gateway can't keep a receipt: nothing is written", async () => {
    const gw = gateway(clone(BEFORE), { noPrefs: true });
    const view = await loadT3Code(gw.access.request);
    expect(view.receipts).toBe(false);
    expect(await connectT3Code(gw.access, ADDRESS)).toEqual({
      status: "refused",
      reason: "no-receipts",
    });
    expect(gw.writes()).toEqual([]);
  });

  it("F-482: when the gateway's settings changed meanwhile, nothing is written over them: they are read again", async () => {
    const gw = gateway(clone(BEFORE), { staleOnce: true });
    const outcome = await connectT3Code(gw.access, ADDRESS);
    expect(outcome.status).toBe("changed");
    expect(gw.patches()).toHaveLength(1);
    expect(gw.config()).toEqual(BEFORE);
    expect(gw.prefs()).toEqual({});
  });

  it("F-482: with reload off, a saved write the gateway hasn't applied is not shown as saved", async () => {
    const gw = gateway(clone(BEFORE), { reloadOff: true });
    const outcome = await connectT3Code(gw.access, ADDRESS);
    expect(outcome).toEqual({ status: "saved", view: { ...VIEW, applied: false } });
    // It read until its limit, never more than 100 times.
    const reads = gw.calls.filter((c) => c.method === "config.get").length;
    expect(reads).toBeGreaterThan(1);
    expect(reads).toBeLessThanOrEqual(101);
  });

  it("F-482: a lost answer is read again and never sent twice; the receipt follows only a read that shows exactly this write", async () => {
    const gw = gateway(clone(BEFORE), { lostOnce: true });
    expect(await connectT3Code(gw.access, ADDRESS)).toEqual({ status: "done", view: VIEW });
    expect(gw.patches()).toHaveLength(1);
    expect(gw.prefs()).toEqual(OURS);
  });

  it("F-482: a receipt another device changed meanwhile isn't written over: the entry shows as added outside", async () => {
    const gw = gateway(clone(BEFORE), { prefsRaced: true });
    const outcome = await connectT3Code(gw.access, ADDRESS);
    expect(outcome.status).toBe("unrecorded");
    expect(gw.prefs()).toEqual({ [T3_RECEIPT_KEY]: { someone: "else" } });
  });

  it("F-482: a step the caller's binding stops ends there: nothing more is sent", async () => {
    for (const stopAt of ["users.prefs.get", "config.patch", "users.prefs.set"]) {
      const gw = gateway(clone(BEFORE), { stopAt });
      await expect(connectT3Code(gw.access, ADDRESS)).rejects.toThrow("stopped");
      const methods = gw.calls.map((c) => c.method);
      expect(methods.indexOf(stopAt)).toBe(-1);
      if (stopAt !== "users.prefs.set") expect(gw.writes()).toEqual([]);
    }
  });
});

describe("disconnecting T3 Code", () => {
  it("F-482: removes exactly the entry Clawtrate wrote, then its receipt, and says so from a read-back", async () => {
    const gw = gateway(clone(BEFORE));
    await connectT3Code(gw.access, ADDRESS);
    const outcome = await disconnectT3Code(gw.access);
    expect(outcome).toEqual({
      status: "done",
      view: { ...VIEW, entry: "none", url: null },
    });
    const sent = gw.patches()[1]!;
    expect(sent.params.baseHash).toBe("h2");
    expect(JSON.parse(String(sent.params.raw))).toEqual({ mcp: { servers: { t3code: null } } });
    // The entry's own tool list is named, as the gateway asks of an array that loses entries.
    expect(sent.params.replacePaths).toEqual(["mcp.servers.t3code.toolFilter.include"]);
    expect(gw.config()).toEqual(BEFORE);
    expect(gw.calls.at(-1)!.params).toEqual({
      entries: { [T3_RECEIPT_KEY]: null },
      expectedEntries: OURS,
    });
    expect(gw.prefs()).toEqual({});
  });

  it("F-482: with nothing saved, nothing is written", async () => {
    const gw = gateway(clone(BEFORE));
    expect(await disconnectT3Code(gw.access)).toEqual({ status: "refused", reason: "nothing" });
    expect(gw.writes()).toEqual([]);
  });
});

describe("T3 Code is the person's choice", () => {
  it("F-487: reading what is on the gateway writes nothing, and asks only the gateway", async () => {
    const gw = gateway(clone(BEFORE));
    expect(await loadT3Code(gw.access.request)).toEqual({
      ...VIEW,
      entry: "none",
      url: null,
    });
    expect(gw.calls.map((c) => c.method)).toEqual(["config.get", "users.prefs.get"]);
  });
});

/**
 * A gateway that also signs in as OpenClaw 2026.12.1 does (`mcp.authLogin {serverName}`), refused
 * while the server is off, and answers the proof (`tools.invoke` of a `t3code__` name no tool has)
 * as it does: `not_found` while it holds a working sign-in, otherwise that OAuth authorization is
 * required.
 */
function signingGateway(
  options: Parameters<typeof gateway>[1] & {
    /** The links the gateway answers in turn; the last one stays. */
    links?: string[];
    signedIn?: () => boolean;
    loginFails?: boolean;
    authorized?: boolean;
    /** The next switch-off is refused, or its answer lost. */
    offRefused?: boolean;
    offLost?: boolean;
    /** Another device writes this (or something else) just before each of the next switch-offs. */
    offStale?: number;
    staleBy?: Json;
    /** Runs as the proof is asked for: another device's change meanwhile. */
    duringProof?: () => void;
    /** The proof's answer waits for this (held in flight). */
    proofHold?: Promise<void>;
    /** The asks after the first that are never answered (a poll that hangs). */
    pollHangs?: boolean;
    /** The gateway's own callback, as it names it, and whether it has a public origin. */
    redirectUrl?: string;
    publicOrigin?: boolean;
    /** How it answers a whole return handed to it (`callbackUrl`): its status, or a refusal. */
    callback?: "authorized" | "expired" | "refused";
    /** The link it gets for the entry's address, as T3 Code builds it; null: not reached. */
    linkFor?: (url: string) => string | null;
  } = {},
  config: Json = clone(BEFORE),
) {
  const gw = gateway(config, options);
  const links = [...(options.links ?? [LINK])];
  let offRefused = options.offRefused === true;
  let offLost = options.offLost === true;
  let offStale = options.offStale ?? 0;
  const base = gw.access.request;
  const extra: { method: string; params: Json }[] = [];
  let clock = 1_000_000;
  const on = () =>
    (gw.config() as { mcp?: { servers?: { t3code?: { enabled?: boolean } } } }).mcp?.servers?.t3code
      ?.enabled === true;
  const request = async (method: string, params: Json): Promise<unknown> => {
    if (method === "config.patch") {
      const off = String(params.raw) === JSON.stringify(OFF);
      if (off && offStale > 0) {
        offStale -= 1;
        const { hash } = (await base("config.get", {})) as Json;
        await base("config.patch", {
          raw: JSON.stringify(options.staleBy ?? { tools: { profile: "full" } }),
          baseHash: hash,
        });
      }
      if (off && offRefused) {
        offRefused = false;
        gw.calls.push({ method, params: clone(params) });
        throw new AnswerError("invalid config");
      }
      if (off && offLost) {
        offLost = false;
        gw.calls.push({ method, params: clone(params) });
        throw new Error("timed out");
      }
    }
    if (method === "mcp.authLogin") {
      extra.push({ method, params: clone(params) });
      if (options.pollHangs && extra.filter((c) => c.method === method).length > 1)
        return new Promise(() => {});
      if (!on()) throw new AnswerError("This MCP server has no shared OAuth sign-in.");
      if (options.loginFails) throw new AnswerError("MCP sign-in could not be started.");
      if (options.authorized) return { status: "authorized", serverName: "t3code" };
      if (typeof params.callbackUrl === "string") {
        if (options.callback === "refused")
          throw new AnswerError("MCP sign-in could not be completed. Try connecting again.");
        return { status: options.callback ?? "authorized", serverName: "t3code" };
      }
      const url = (gw.config() as { mcp?: { servers?: { t3code?: { url?: string } } } }).mcp
        ?.servers?.t3code?.url;
      const link = options.linkFor
        ? options.linkFor(url ?? "")
        : links.length > 1
          ? links.shift()!
          : links[0]!;
      if (link === null) throw new AnswerError("MCP sign-in could not be started.");
      return {
        status: "redirect",
        serverName: "t3code",
        authorizationUrl: link,
        redirectUrl: options.redirectUrl ?? "http://127.0.0.1:19400/oauth/mcp/callback",
        usesPublicOrigin: options.publicOrigin === true,
      };
    }
    if (method === "tools.invoke") {
      extra.push({ method, params: clone(params) });
      options.duringProof?.();
      await options.proofHold;
      return on() && (options.signedIn?.() ?? false)
        ? {
            ok: false,
            toolName: params.name,
            error: { code: "not_found", message: "Tool not available" },
          }
        : {
            ok: false,
            toolName: params.name,
            error: {
              code: "internal_error",
              message:
                'MCP server "t3code" is unavailable: MCP server "t3code" requires OAuth authorization.',
            },
          };
    }
    return base(method, params);
  };
  const access: T3Gateway = {
    ...gw.access,
    request,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  return {
    ...gw,
    access,
    extra,
    logins: () => extra.filter((c) => c.method === "mcp.authLogin"),
    switches: () =>
      gw
        .patches()
        .map((c) => String(c.params.raw))
        .filter((raw) => raw === JSON.stringify(ON) || raw === JSON.stringify(OFF))
        .map((raw) => JSON.parse(raw) as Json),
    advance: (ms: number) => {
      clock += ms;
    },
    at: () => clock,
    on,
  };
}

/** Every step in flight settles (a few switch-offs in a row take more turns than `pass` gives). */
const settled = async () => {
  for (let turn = 0; turn < 500; turn += 1) await Promise.resolve();
};

const LINK = "https://code.example.net/oauth/mcp/authorize?state=a";
const LINK_2 = "https://code.example.net/oauth/mcp/authorize?state=b";
const ON = { mcp: { servers: { t3code: { enabled: true } } } };
const OFF = { mcp: { servers: { t3code: { enabled: false } } } };
const STAMP = { gatewayId: "gw-1", target: 1 };

/** The engine on a signing gateway, its time and timers driven by the test. */
function engineOn(
  gw: ReturnType<typeof signingGateway>,
  options: {
    canWrite?: boolean;
    linkSignIn?: boolean;
    devBuild?: boolean;
    local?: boolean;
    gatewayHost?: string;
    /** The address the host offers (`HostInfo.t3CodeAddress`). */
    offered?: string;
    catchReturn?: T3CatchReturn;
    /** The gateway refuses the call's stamp (another gateway or connection meanwhile). */
    refused?: () => boolean;
    /** A subscriber of the state throws. */
    setThrows?: () => boolean;
  } = {},
) {
  let state: T3CodeState = initialT3Code;
  const due: { at: number; run: () => void; handle: number }[] = [];
  let next = 0;
  const engine = new T3SignInEngine({
    get: () => state,
    set: (value) => {
      state = value;
      if (options.setThrows?.()) throw new Error("A subscriber failed.");
    },
    request: gw.access.request,
    gateway: async () => {
      if (options.refused?.()) throw new Error("The connection changed.");
      return gw.access;
    },
    canWrite: () => options.canWrite ?? true,
    linkSignIn: () => options.linkSignIn ?? true,
    devBuild: () => options.devBuild ?? false,
    local: () => options.local ?? true,
    gatewayHost: () => options.gatewayHost ?? "",
    offered: () => options.offered ?? null,
    catchReturn: () => options.catchReturn,
    now: () => gw.at(),
    timers: {
      after: (run, ms) => {
        next += 1;
        due.push({ at: gw.at() + ms, run, handle: next });
        return next;
      },
      clear: (handle) => {
        const at = due.findIndex((each) => each.handle === handle);
        if (at >= 0) due.splice(at, 1);
      },
    },
  });
  /** Time goes on by `ms`; each timer due runs, and its work settles. */
  const pass = async (ms: number) => {
    const end = gw.at() + ms;
    for (;;) {
      due.sort((a, b) => a.at - b.at);
      const first = due[0];
      if (!first || first.at > end) break;
      due.shift();
      gw.advance(first.at - gw.at());
      first.run();
      for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    }
    gw.advance(end - gw.at());
  };
  /** The computer sleeps for `ms`: the clock goes on, and its timers don't. */
  const sleep = (ms: number) => {
    gw.advance(ms);
    for (const each of due) each.at += ms;
  };
  /** The clock is set back by `ms`; the timers go on as they were. */
  const setBack = (ms: number) => {
    gw.advance(-ms);
    for (const each of due) each.at -= ms;
  };
  /** Each of the next `count` ticks, and what it set going, settles. */
  const ticks = async (count: number) => {
    for (let tick = 0; tick < count; tick += 1) {
      await pass(T3_CHECK_MS);
      await settled();
    }
  };
  return { engine, state: () => state, pass, sleep, setBack, ticks, timers: () => due.length };
}

describe("signing in to T3 Code", () => {
  it("records the window in the receipt, read back, before the server is switched on", async () => {
    const gw = signingGateway();
    const { engine } = engineOn(gw);
    expect(await engine.start(ADDRESS, STAMP)).toEqual({
      status: "link",
      link: LINK,
      url: ADDRESS,
    });
    const writes = gw.writes().map((c) => ({
      method: c.method,
      raw: c.method === "config.patch" ? String(c.params.raw) : null,
      windowAt: (c.params.entries as Json | undefined)?.[T3_RECEIPT_KEY]
        ? ((c.params.entries as Json)[T3_RECEIPT_KEY] as Json).windowAt
        : undefined,
    }));
    const marked = writes.findIndex((w) => w.windowAt === gw.at());
    const opened = writes.findIndex((w) => w.raw === JSON.stringify(ON));
    expect(marked).toBeGreaterThan(-1);
    expect(opened).toBeGreaterThan(marked);
  });

  it("opens the window only from the press: a connect, a read and a check switch nothing on", async () => {
    const gw = signingGateway();
    await connectT3Code(gw.access, ADDRESS);
    const { engine } = engineOn(gw);
    await engine.connected();
    await engine.read();
    await engine.check();
    expect(gw.switches()).toEqual([]);
    expect(gw.logins()).toEqual([]);
  });

  it("writes only `enabled` on the entry, each switch in one patch held to the read's hash", async () => {
    const gw = signingGateway({ links: [LINK, LINK_2], signedIn: () => true });
    const { engine, pass } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    await pass(T3_CHECK_MS);
    expect(gw.switches()).toEqual([ON, OFF]);
    for (const write of gw.patches().slice(1)) {
      expect(write.params.baseHash).toMatch(/^h\d+$/);
      expect(write.params.replacePaths).toBeUndefined();
    }
    expect((gw.config().mcp as { servers: Json }).servers.t3code).toEqual(ENTRY);
  });

  it("an old attempt's proof that answers after Cancel and a new Connect leaves the new attempt as it is", async () => {
    let release: () => void = () => {};
    const proofHold = new Promise<void>((resolve) => (release = resolve));
    const gw = signingGateway({ links: [LINK, LINK_2, LINK], signedIn: () => true, proofHold });
    const { engine, state, pass, timers } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    // The return was used: the old attempt's proof is in flight.
    await pass(T3_CHECK_MS);
    expect(gw.extra.filter((c) => c.method === "tools.invoke")).toHaveLength(1);
    await engine.end(STAMP);
    expect(gw.on()).toBe(false);
    expect(await engine.start(ADDRESS, STAMP)).toEqual({
      status: "link",
      link: LINK,
      url: ADDRESS,
    });
    const waiting = timers();
    release();
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    // The new attempt keeps its window, its timers and its link.
    expect(gw.on()).toBe(true);
    expect(timers()).toBe(waiting);
    expect(state()).toMatchObject({ waiting: true, view: { on: true, signedInAt: null } });
    // And its own bound still closes it.
    await pass(T3_WINDOW_MS);
    expect(gw.on()).toBe(false);
  });

  it("the bound closes the window by itself while an ask hangs", async () => {
    const gw = signingGateway({ pollHangs: true });
    const { engine, state, pass } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    await pass(T3_CHECK_MS);
    // The ask is in flight and never answers.
    expect(gw.logins()).toHaveLength(2);
    await pass(T3_WINDOW_MS);
    expect(gw.on()).toBe(false);
    expect(state()).toMatchObject({ waiting: false, view: { on: false, windowAt: null } });
  });

  it("Cancel, Turn off and Disconnect refused for their stamp leave the attempt and its timers as they were", async () => {
    let refuse = false;
    const gw = signingGateway();
    const { engine, state, pass, timers } = engineOn(gw, { refused: () => refuse });
    await engine.start(ADDRESS, STAMP);
    const waiting = timers();
    refuse = true;
    await expect(engine.end(STAMP)).rejects.toThrow("The connection changed.");
    await expect(engine.disconnect(STAMP)).rejects.toThrow("The connection changed.");
    expect(timers()).toBe(waiting);
    expect(state()).toMatchObject({ waiting: true, view: { on: true } });
    // Its bound still closes it.
    refuse = false;
    await pass(T3_WINDOW_MS);
    expect(gw.on()).toBe(false);
  });

  it("the engine waits on its own timer while the link is the same, then proves the sign-in and closes the window: connected", async () => {
    const gw = signingGateway({ links: [LINK, LINK, LINK_2], signedIn: () => true });
    const { engine, state, pass, timers } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    expect(state()).toMatchObject({ waiting: true, view: { on: true } });
    await pass(T3_CHECK_MS);
    expect(gw.on()).toBe(true);
    const at = gw.at() + T3_CHECK_MS;
    await pass(T3_CHECK_MS);
    expect(state()).toMatchObject({
      waiting: false,
      ended: null,
      view: { on: false, windowAt: null, signedInAt: at },
    });
    expect(gw.extra.filter((c) => c.method === "tools.invoke")).toEqual([
      { method: "tools.invoke", params: { name: T3_CHECK_TOOL } },
    ]);
    // The window's timers and its link go with it.
    expect(timers()).toBe(0);
    await engine.check();
    expect(gw.logins()).toHaveLength(3);
  });

  it("a used return the proof doesn't pass is never connected: the window closes, not completed", async () => {
    const gw = signingGateway({ links: [LINK, LINK_2], signedIn: () => false });
    const { engine, state, pass } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    await pass(T3_CHECK_MS);
    expect(state()).toMatchObject({
      ended: "not-completed",
      view: { on: false, windowAt: null, signedInAt: null },
    });
  });

  it("the proof reads only a gateway that reached T3 Code and found no such tool", () => {
    expect(readProof({ ok: false, error: { code: "not_found" } })).toBe(true);
    for (const answer of [
      { ok: false, error: { code: "internal_error", message: "requires OAuth authorization" } },
      { ok: false, error: { code: "forbidden" } },
      { ok: true, output: {} },
      null,
      "not_found",
    ])
      expect(readProof(answer)).toBe(false);
  });

  it("F-482: the sign-in has started only once this attempt's link is in, not while the server is on and the link is asked for; Cancel ends it", async () => {
    const gw = signingGateway();
    const { engine, state } = engineOn(gw);
    const base = gw.access.request;
    let asked: T3CodeState | null = null;
    gw.access.request = (method, params) => {
      if (method === "mcp.authLogin") asked ??= state();
      return base(method, params);
    };
    await engine.start(ADDRESS, STAMP);
    expect(asked).toMatchObject({ waiting: true, started: null, view: { on: true } });
    // Started at the address this attempt sent.
    expect(state()).toMatchObject({ waiting: true, started: ADDRESS });
    await engine.end(STAMP);
    expect(state()).toMatchObject({ waiting: false, started: null });
  });

  it("F-482: on another computer, the sign-in started at the address typed, not the one beside the gateway", async () => {
    const gw = signingGateway({
      linkFor: () => "https://t3.example.org/oauth/mcp/authorize?state=s",
    });
    const { engine, state } = engineOn(gw, { local: false, gatewayHost: "gw.example.net" });
    await engine.read();
    expect(state().planned).toBe("https://gw.example.net/mcp");
    await engine.start("https://t3.example.org/mcp", STAMP);
    expect(state()).toMatchObject({ waiting: true, started: "https://t3.example.org/mcp" });
  });

  it("F-482: an address of the longest length accepted reaches the state whole", () => {
    const long = "https://code.example.net/" + "a".repeat(MAX_T3_ADDRESS_CHARS - 25);
    expect(t3Address(long)).toEqual({ url: long });
    const t3Code = {
      ...initialT3Code,
      view: {
        entry: "ours" as const,
        url: long,
        applied: true,
        receipts: true,
        on: true,
        windowAt: 1,
        signedInAt: null,
        linkSignIn: true,
      },
      tried: long,
      planned: long,
      started: long,
    };
    const kept = enforceState({ ...initialState, t3Code });
    expect(kept.t3Code).toEqual(t3Code);
  });

  it("F-482: T3 Code's page typed alone goes to its `/mcp`, on this computer as on another", async () => {
    const gw = signingGateway();
    const { engine } = engineOn(gw);
    await engine.start("https://code.example.net", STAMP);
    expect((await loadT3Code(gw.access.request)).url).toBe("https://code.example.net/mcp");
  });

  it("closes on Cancel, and drops the link", async () => {
    const gw = signingGateway();
    const { engine, state, timers } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    expect(await engine.end(STAMP)).toMatchObject({ status: "done" });
    expect(state()).toMatchObject({ waiting: false, view: { on: false, windowAt: null } });
    expect(timers()).toBe(0);
    const asked = gw.logins().length;
    await engine.check();
    expect(gw.logins()).toHaveLength(asked);
  });

  it("closes at nine minutes on its own timer and never asks the gateway again from then on", async () => {
    const gw = signingGateway();
    const { engine, state, pass } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    await pass(T3_WINDOW_MS - 1);
    expect(gw.on()).toBe(true);
    const asked = gw.logins().length;
    await pass(1);
    // An expired link would also have changed: it is never asked for, so never read as used.
    expect(gw.logins()).toHaveLength(asked);
    expect(gw.on()).toBe(false);
    expect(state()).toMatchObject({ waiting: false, view: { on: false, windowAt: null } });
    expect(T3_WINDOW_MS).toBe(9 * 60_000);
  });

  it("every connect switches off a window the gateway still records, whatever its age; one it doesn't record is left on", async () => {
    const gw = signingGateway();
    const first = engineOn(gw);
    await first.engine.start(ADDRESS, STAMP);
    // The app quits a second later; the next run connects.
    gw.advance(1_000);
    const next = engineOn(gw);
    await next.engine.connected();
    expect(gw.on()).toBe(false);
    expect(next.state()).toMatchObject({ view: { on: false, windowAt: null } });
    // Someone else switched it on: no window recorded, so it is shown on and left.
    const raw = (gw.config().mcp as { servers: { t3code: Json } }).servers.t3code;
    raw.enabled = true;
    const third = engineOn(gw);
    await third.engine.connected();
    expect(gw.on()).toBe(true);
    expect(third.state()).toMatchObject({ view: { on: true, windowAt: null } });
  });

  it("a refused switch-off is read back: on for every bot, and tried again at the next connect", async () => {
    const gw = signingGateway({ offRefused: true });
    const { engine, state } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    expect(await engine.end(STAMP)).toMatchObject({ status: "refused", reason: "gateway" });
    expect(state()).toMatchObject({ view: { on: true } });
    expect(gw.on()).toBe(true);
    const next = engineOn(gw);
    await next.engine.connected();
    expect(gw.on()).toBe(false);
  });

  it("a switch-off refused because the settings changed meanwhile is asked again at the watch's next tick, from a fresh read", async () => {
    const gw = signingGateway({ offStale: 1 });
    const { engine, state, ticks } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    expect(await engine.end(STAMP)).toMatchObject({ status: "changed" });
    expect(state()).toMatchObject({ waiting: true, view: { on: true } });
    await ticks(1);
    expect(gw.on()).toBe(false);
    expect(gw.switches()).toEqual([ON, OFF, OFF]);
    expect(state()).toMatchObject({ waiting: false, view: { on: false, windowAt: null } });
    // The bound's switch-off too.
    const timed = signingGateway({ offStale: 2 });
    const bound = engineOn(timed);
    await bound.engine.start(ADDRESS, STAMP);
    await bound.ticks(T3_WINDOW_MS / T3_CHECK_MS + 2);
    expect(timed.on()).toBe(false);
    expect(bound.state()).toMatchObject({ waiting: false, view: { on: false, windowAt: null } });
  });

  it("asking for a switch-off stops after about a minute of ticks: what the gateway holds is shown, on, for Turn off", async () => {
    const gw = signingGateway({ offStale: 1_000 });
    const { engine, state, ticks, timers } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    await engine.end(STAMP);
    await ticks(25);
    const asked = gw.switches().length;
    expect(asked).toBeLessThanOrEqual(1 + 60_000 / T3_CHECK_MS);
    await ticks(25);
    expect(gw.switches()).toHaveLength(asked);
    expect(timers()).toBe(0);
    expect(state()).toMatchObject({ waiting: false, view: { on: true } });
  });

  it("a switch-off whose read times out is asked again at the next tick, and ends off", async () => {
    const gw = signingGateway();
    let fail = false;
    const base = gw.access.request;
    gw.access.request = async (method, params) => {
      if (fail && method === "config.get") {
        fail = false;
        throw new Error("timed out");
      }
      return base(method, params);
    };
    const { engine, state, pass, ticks } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    fail = true;
    await pass(T3_WINDOW_MS);
    await settled();
    expect(gw.on()).toBe(true);
    expect(state()).toMatchObject({ waiting: true });
    await ticks(1);
    expect(gw.on()).toBe(false);
    expect(state()).toMatchObject({ waiting: false, view: { on: false, windowAt: null } });
  });

  it("Cancel shuts only its own attempt's window: a newer one of another device stays open, with its time", async () => {
    const gw = signingGateway();
    const { engine, state, ticks } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    const newer = gw.at() + 60_000;
    (gw.prefs()[T3_RECEIPT_KEY] as Json).windowAt = newer;
    expect(await engine.end(STAMP)).toMatchObject({ status: "changed" });
    await ticks(3);
    expect(gw.switches()).toEqual([ON]);
    expect((gw.prefs()[T3_RECEIPT_KEY] as Json).windowAt).toBe(newer);
    expect(state()).toMatchObject({ waiting: false, view: { on: true, windowAt: newer } });
  });

  it("a clock set back an hour two minutes in still closes the window at nine minutes of ticks", async () => {
    const gw = signingGateway();
    const { engine, pass, setBack } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    await pass(2 * 60_000);
    setBack(60 * 60_000);
    await pass(T3_WINDOW_MS - 2 * 60_000 - 1);
    expect(gw.on()).toBe(true);
    await pass(1);
    expect(gw.on()).toBe(false);
  });

  it("a switch away while the bound's switch-off is reading still shuts the window there", async () => {
    const gw = signingGateway();
    let hold: Promise<void> | null = null;
    let release = () => {};
    let gone = false;
    const base = gw.access.request;
    gw.access.request = async (method, params) => {
      if (gone) throw new Stopped("stopped");
      if (hold && method === "config.get") {
        const held = hold;
        hold = null;
        await held;
      }
      const answer = await base(method, params);
      // The switch went through: the answer comes back on a connection that is gone.
      if (gone) throw new Stopped("stopped");
      return answer;
    };
    const { engine, state, pass } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    hold = new Promise((resolve) => (release = resolve));
    await pass(T3_WINDOW_MS);
    expect(state()).toMatchObject({ waiting: true });
    const leaving = engine.leaving();
    release();
    await leaving;
    gone = true;
    await settled();
    expect(gw.on()).toBe(false);
  });

  it("leaving waits five seconds at most for a gateway that never answers, and never fails", async () => {
    const gw = signingGateway();
    let hang = false;
    const base = gw.access.request;
    gw.access.request = (method, params) => (hang ? new Promise(() => {}) : base(method, params));
    const { engine, state, pass, timers } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    hang = true;
    let left = false;
    void engine.leaving().then(() => (left = true));
    await pass(T3_LEAVE_MS - 1);
    expect(left).toBe(false);
    await pass(1);
    await settled();
    expect(left).toBe(true);
    expect(timers()).toBe(0);
    expect(state()).toMatchObject({ waiting: false });
    // A subscriber of the state that throws doesn't fail it either.
    let throwing = false;
    const other = engineOn(signingGateway(), { setThrows: () => throwing });
    await other.engine.start(ADDRESS, STAMP);
    throwing = true;
    const leaving = other.engine.leaving();
    await other.pass(T3_LEAVE_MS);
    await expect(leaving).resolves.toBeUndefined();
  });

  it("a switch-off refused because the entry changed to another address is not sent again", async () => {
    const other = "https://code.example.net/other/mcp";
    const gw = signingGateway({
      offStale: 1,
      staleBy: { mcp: { servers: { t3code: { url: other } } } },
    });
    const { engine, pass } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    await pass(T3_WINDOW_MS);
    await settled();
    expect(gw.switches()).toEqual([ON, OFF]);
    expect((gw.config().mcp as { servers: Json }).servers.t3code).toMatchObject({
      url: other,
      enabled: true,
    });
  });

  it("a computer that sleeps through the bound closes the window as it wakes, by the window's own time", async () => {
    const elsewhere = {
      local: false,
      catchReturn: (async () => ({
        listening: true,
        returned: new Promise<string | null>(() => {}),
      })) as T3CatchReturn,
    };
    // An ask that hangs, or a return listened for: nothing but the bound is left to close it.
    for (const [gw, options] of [
      [signingGateway({ pollHangs: true }), {}],
      [signingGateway(), elsewhere],
    ] as const) {
      const { engine, state, pass, sleep } = engineOn(gw, options);
      await engine.start(ADDRESS, STAMP);
      await pass(T3_CHECK_MS);
      sleep(60 * 60_000);
      await pass(T3_CHECK_MS);
      expect(gw.on()).toBe(false);
      expect(state()).toMatchObject({ waiting: false, view: { on: false, windowAt: null } });
    }
    // A shorter sleep: nine minutes from the time in the receipt, not from the wake.
    const gw = signingGateway({ pollHangs: true });
    const { engine, pass, sleep } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    const windowAt = (gw.prefs()[T3_RECEIPT_KEY] as Json).windowAt as number;
    await pass(60_000);
    sleep(5 * 60_000);
    await pass(windowAt + T3_WINDOW_MS - gw.at() - 1);
    expect(gw.on()).toBe(true);
    await pass(1);
    expect(gw.on()).toBe(false);
  });

  it("a lost switch-off is read back, not guessed", async () => {
    const gw = signingGateway({ offLost: true });
    const { engine, state } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    expect(await engine.end(STAMP)).toMatchObject({ status: "unsure" });
    expect(state()).toMatchObject({ view: { on: true } });
  });

  it("an attempt finishes only on the entry it started: another device's address meanwhile is left as it is", async () => {
    const other = "https://code.example.net/other/mcp";
    const gw: ReturnType<typeof signingGateway> = signingGateway({
      links: [LINK, LINK_2],
      signedIn: () => true,
      duringProof: () => {
        const servers = (gw.config().mcp as { servers: { t3code: Json } }).servers;
        servers.t3code = { ...servers.t3code, url: other };
        (gw.prefs()[T3_RECEIPT_KEY] as Json).address = other;
      },
    });
    const { engine, state, pass } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    const written = gw.writes().length;
    await pass(T3_CHECK_MS);
    expect(gw.writes()).toHaveLength(written);
    expect((gw.prefs()[T3_RECEIPT_KEY] as Json).signedInAt).toBeUndefined();
    expect(state()).toMatchObject({ waiting: false, view: { url: other, signedInAt: null } });
  });

  it("an `authorized` answer is no new sign-in: the receipt keeps its earlier time", async () => {
    const gw = signingGateway({ authorized: true });
    await connectT3Code(gw.access, ADDRESS);
    (gw.prefs()[T3_RECEIPT_KEY] as Json).signedInAt = 5;
    const { engine, state } = engineOn(gw);
    expect(await engine.start(ADDRESS, STAMP)).toEqual({ status: "ended" });
    expect(state()).toMatchObject({ view: { on: false, signedInAt: 5 }, ended: null });
  });

  it("an `authorized` answer while the window waits is no new sign-in either", async () => {
    let authorized = false;
    const gw = signingGateway({ signedIn: () => true });
    await connectT3Code(gw.access, ADDRESS);
    (gw.prefs()[T3_RECEIPT_KEY] as Json).signedInAt = 5;
    const base = gw.access.request;
    gw.access.request = async (method, params) =>
      method === "mcp.authLogin" && authorized
        ? { status: "authorized", serverName: "t3code" }
        : base(method, params);
    const { engine, state, pass } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    authorized = true;
    await pass(T3_CHECK_MS);
    expect(state()).toMatchObject({ waiting: false, view: { on: false, signedInAt: 5 } });
  });

  it("a sign-in the gateway can't start closes the window again: unreachable, with the address tried", async () => {
    const gw = signingGateway({ loginFails: true });
    const { engine, state } = engineOn(gw);
    expect(await engine.start(ADDRESS, STAMP)).toEqual({ status: "ended" });
    expect(state()).toMatchObject({
      ended: "unreachable",
      tried: ADDRESS,
      view: { on: false, windowAt: null },
    });
    expect(gw.switches()).toEqual([ON, OFF]);
  });

  it("the gateway's settings changing reads them again: a window opened elsewhere shows on", async () => {
    const gw = signingGateway();
    await connectT3Code(gw.access, ADDRESS);
    const { engine, state } = engineOn(gw);
    await engine.read();
    (gw.config().mcp as { servers: { t3code: Json } }).servers.t3code.enabled = true;
    engine.configChanged();
    for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    expect(state()).toMatchObject({ view: { on: true } });
  });

  it("a connection that can't write switches nothing off, and a gateway without the link sign-in isn't read on connect", async () => {
    const gw = signingGateway();
    const { engine } = engineOn(gw);
    await engine.start(ADDRESS, STAMP);
    const written = gw.writes().length;
    await engineOn(gw, { canWrite: false }).engine.connected();
    await engineOn(gw, { linkSignIn: false }).engine.connected();
    expect(gw.writes()).toHaveLength(written);
    expect(gw.on()).toBe(true);
  });

  it("a development build never uses T3 Code's own port, typed or saved", async () => {
    const gw = signingGateway();
    const { engine } = engineOn(gw, { devBuild: true });
    for (const address of [T3_USUAL_ADDRESS, "http://localhost:3773/mcp", "http://[::1]:3773/x"])
      expect(await engine.start(address, STAMP)).toEqual({
        status: "stopped",
        outcome: { status: "refused", reason: "address", problem: "own-port" },
      });
    expect(gw.calls).toEqual([]);
    expect(atT3sOwnPort("https://code.example.net:3773/mcp")).toBe(false);
  });

  it("another address replaces Clawtrate's saved one, switched off, before the window opens", async () => {
    const gw = signingGateway();
    await connectT3Code(gw.access, ADDRESS);
    const { engine, state } = engineOn(gw);
    const other = "https://code.example.net/other/mcp";
    expect(await engine.start(other, STAMP)).toMatchObject({ status: "link" });
    expect(state()).toMatchObject({ view: { entry: "ours", url: other, on: true } });
  });

  it("leaves an entry Clawtrate didn't add alone", async () => {
    const theirs = clone(BEFORE);
    (theirs.mcp as { servers: Json }).servers.t3code = { ...ENTRY, enabled: true };
    const gw = signingGateway({}, theirs);
    const { engine } = engineOn(gw);
    expect(await engine.start(ADDRESS, STAMP)).toMatchObject({
      status: "stopped",
      outcome: { status: "refused", reason: "theirs" },
    });
    expect(await engine.end(STAMP)).toMatchObject({ status: "refused", reason: "theirs" });
    await engine.connected();
    expect(gw.patches()).toEqual([]);
  });

  it("a gateway on another computer: this one listens for the return and the gateway's answer decides, with no asking meanwhile", async () => {
    for (const [answer, connected] of [
      ["authorized", true],
      ["expired", false],
      ["refused", false],
    ] as const) {
      const gw = signingGateway({ callback: answer });
      const caught: string[] = [];
      let give: (address: string | null) => void = () => {};
      const { engine, state, pass } = engineOn(gw, {
        local: false,
        catchReturn: async (returnTo, state) => {
          caught.push(returnTo, state);
          return { listening: true, returned: new Promise((resolve) => (give = resolve)) };
        },
      });
      expect(await engine.start(ADDRESS, STAMP)).toEqual({
        status: "link",
        link: LINK,
        url: ADDRESS,
      });
      // Listened for with the link's own state: only that return is taken.
      expect(caught).toEqual(["http://127.0.0.1:19400/oauth/mcp/callback", "a"]);
      await pass(5 * T3_CHECK_MS);
      await engine.check();
      expect(gw.logins()).toHaveLength(1);
      const back = "http://127.0.0.1:19400/oauth/mcp/callback?code=c-1&state=s-1";
      give(back);
      for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
      expect(gw.logins().at(-1)!.params).toEqual({ serverName: "t3code", callbackUrl: back });
      expect(gw.on()).toBe(false);
      expect(state()).toMatchObject({
        waiting: false,
        ended: connected ? null : "not-completed",
        view: { signedInAt: connected ? gw.at() : null },
      });
    }
  });

  it("a port that can't be had here: the attempt goes on as on the same computer, and the proof decides; Cancel stops the listening", async () => {
    const taken = signingGateway({ links: [LINK, LINK_2], signedIn: () => true });
    const busy = engineOn(taken, { local: false, catchReturn: async () => ({ taken: true }) });
    expect(await busy.engine.start(ADDRESS, STAMP)).toEqual({
      status: "link",
      link: LINK,
      url: ADDRESS,
    });
    expect(busy.state()).toMatchObject({ waiting: true, ended: null, view: { on: true } });
    await busy.pass(T3_CHECK_MS);
    expect(taken.logins()).toHaveLength(2);
    expect(busy.state()).toMatchObject({
      waiting: false,
      ended: null,
      view: { on: false, signedInAt: taken.at() },
    });
    const gw = signingGateway();
    let signal: AbortSignal | null = null;
    const { engine } = engineOn(gw, {
      local: false,
      catchReturn: async (_returnTo, _state, given) => {
        signal = given;
        return { listening: true, returned: new Promise(() => {}) };
      },
    });
    await engine.start(ADDRESS, STAMP);
    expect(signal!.aborted).toBe(false);
    await engine.end(STAMP);
    expect(signal!.aborted).toBe(true);
  });

  it("a gateway's loopback callback with no port written is on port 80, and is listened for", () => {
    const answer = (redirectUrl: string) => ({
      status: "redirect",
      authorizationUrl: LINK,
      redirectUrl,
      usesPublicOrigin: false,
    });
    expect(readLogin(answer("http://127.0.0.1/oauth/mcp/callback"))).toEqual({
      link: LINK,
      returnTo: "http://127.0.0.1/oauth/mcp/callback",
      state: "a",
    });
    expect(readLogin(answer("http://127.0.0.1:80/oauth/mcp/callback"))).toMatchObject({
      returnTo: "http://127.0.0.1/oauth/mcp/callback",
    });
  });

  it("listens only for a gateway elsewhere whose callback is its own loopback address", async () => {
    for (const [local, publicOrigin, redirectUrl] of [
      [true, false, undefined],
      [false, true, undefined],
      [false, false, "https://gateway.example.net/oauth/mcp/callback"],
    ] as const) {
      const gw = signingGateway({ publicOrigin, ...(redirectUrl ? { redirectUrl } : {}) });
      let asked = 0;
      const { engine } = engineOn(gw, {
        local,
        catchReturn: async () => {
          asked += 1;
          return { taken: true };
        },
      });
      expect(await engine.start(ADDRESS, STAMP)).toMatchObject({ status: "link" });
      expect(asked).toBe(0);
    }
  });

  it("a sign-in counts for 30 days from its proof", () => {
    const view = { ...VIEW, signedInAt: 0 } as Parameters<typeof signedIn>[0];
    expect(signedIn(view, T3_SIGN_IN_MS - 1)).toBe(true);
    expect(signedIn(view, T3_SIGN_IN_MS)).toBe(false);
    expect(signedIn({ ...view, signedInAt: null }, 0)).toBe(false);
  });
});

/** A client on a 2026.12.1 gateway (`first`, an admin connection) that signs in as `signing` does. */
async function signingClient(
  options: {
    holdLogin?: Promise<void>;
    /** Where the gateway is reached: by default at loopback, on this computer. */
    url?: string;
    linkFor?: (url: string) => string | null;
  } = {},
) {
  const home = options.url ?? URL_A;
  const signing = signingGateway(options.linkFor ? { linkFor: options.linkFor } : {});
  const first = identifiedGateway("first");
  first.connectReply = (params) => {
    const { scopes } = params as { scopes: string[] };
    const hello = helloOk(scopes, "device-token");
    return { ok: true, payload: { ...hello, server: { ...hello.server, version: "2026.12.1" } } };
  };
  for (const method of ["config.get", "config.patch", "users.prefs.get", "users.prefs.set"])
    first.handlers[method] = (params) => signing.access.request(method, params as Json);
  first.handlers["mcp.authLogin"] = async (params) => {
    await options.holdLogin;
    return signing.access.request("mcp.authLogin", params as Json);
  };
  const second = identifiedGateway("second");
  const storage = guidesOff(
    memoryStorage({
      connection: JSON.stringify({ url: home, token: null }),
      [tokenKey(home)]: JSON.stringify({
        token: "device-token",
        grantedScopes: ADMIN_SCOPES,
        heldScopes: ADMIN_SCOPES.filter((scope) => scope !== "operator.admin"),
        adminHeld: true,
      }),
    }),
  );
  const client = new ClawtrateClient(
    {
      ...testHost(first, storage),
      createWebSocket: (url) => (url === URL_B ? second : first).createWebSocket(url),
    },
    { ...FAST, keepGuides: false },
  );
  await client.start();
  await until(() => client.state.connection.gatewayId === "first");
  return { client, signing, first };
}

describe("leaving a gateway while its sign-in window is held", () => {
  it("switching to another gateway closes the window on the first one before leaving it", async () => {
    const { client, signing } = await signingClient();
    expect(
      await client.startT3SignIn(ADDRESS, gatewayStamp(client.state.connection)),
    ).toMatchObject({ status: "link" });
    expect(signing.on()).toBe(true);
    await client.connect({ url: URL_B, token: "t" });
    expect(signing.on()).toBe(false);
    expect(signing.switches()).toEqual([ON, OFF]);
    expect(signing.prefs()[T3_RECEIPT_KEY]).not.toHaveProperty("windowAt");
    client.stop();
  });

  it("a switch between the window's record and its link shuts it on the first gateway", async () => {
    const { client, signing } = await signingClient({ holdLogin: new Promise(() => {}) });
    void client.startT3SignIn(ADDRESS, gatewayStamp(client.state.connection)).catch(() => {});
    await until(() => signing.on());
    await client.connect({ url: URL_B, token: "t" });
    expect(signing.on()).toBe(false);
    expect(signing.prefs()[T3_RECEIPT_KEY]).not.toHaveProperty("windowAt");
    client.stop();
  });

  it("setting up again at the same address shuts the window before the socket goes", async () => {
    const { client, signing, first } = await signingClient();
    await client.startT3SignIn(ADDRESS, gatewayStamp(client.state.connection));
    const hellos = first.connects.length;
    let offBefore: boolean | null = null;
    const patch = first.handlers["config.patch"]!;
    first.handlers["config.patch"] = (params) => {
      offBefore ??= first.connects.length === hellos;
      return patch(params);
    };
    await client.connectForSetup(URL_A);
    expect(signing.on()).toBe(false);
    expect(offBefore).toBe(true);
    client.stop();
  });
});

describe("Connect T3 Code with the gateway on another computer", () => {
  const HOST = "gw.example.net";
  const AT_HOST = `https://${HOST}/mcp`;
  const TYPED = "https://t3.example.org/mcp";
  /** T3 Code as it builds its link: at the origin it was asked at, when that origin reaches it. */
  const t3At =
    (...reached: string[]) =>
    (url: string) => {
      const origin = url.replace(/\/mcp$/, "");
      return reached.includes(origin) ? `${origin}/oauth/mcp/authorize?state=s` : null;
    };
  const entryUrls = (gw: ReturnType<typeof signingGateway>) =>
    gw
      .patches()
      .map((c) => (JSON.parse(String(c.params.raw)) as Json).mcp as Json | undefined)
      .map((mcp) => ((mcp?.servers as Json | undefined)?.t3code as Json | null)?.url)
      .filter((url) => url !== undefined);
  /** The entry Clawtrate wrote at `url`, with a sign-in proved there. */
  const workedAt = async (gw: ReturnType<typeof signingGateway>, url: string) => {
    await connectT3Code(gw.access, url);
    const held = gw.prefs()[T3_RECEIPT_KEY] as Json;
    await gw.access.request("users.prefs.set", {
      entries: { [T3_RECEIPT_KEY]: { ...held, signedInAt: gw.at() } },
    });
  };

  it("chooses one address, in order: the one typed, the one that worked, T3 Code beside the gateway", () => {
    expect(t3AddressAway(TYPED, "https://kept.example.org/mcp", HOST)).toEqual({
      url: TYPED,
      inferred: false,
      retry: TYPED,
    });
    // After a remembered address, the field offers the inferred one.
    expect(t3AddressAway(null, "https://kept.example.org/mcp", HOST)).toEqual({
      url: "https://kept.example.org/mcp",
      inferred: false,
      retry: AT_HOST,
    });
    expect(t3AddressAway(null, null, HOST)).toEqual({
      url: AT_HOST,
      inferred: true,
      retry: AT_HOST,
    });
    // T3 Code's page address is enough: its `/mcp` is used.
    expect(t3AddressAway("https://t3.example.org", null, HOST)?.url).toBe(TYPED);
  });

  it("never chooses loopback, however it is written, nor what the gateway's settings refuse", () => {
    for (const looped of [
      "http://localhost:3773/mcp",
      "http://LOCALHOST.:3773/mcp",
      // Any 127.x, built in parts so no other address-shaped text is written.
      `http://${[127, 4, 5, 6].join(".")}:3773/mcp`,
      "http://[::1]:3773/mcp",
      "http://[::ffff:127.0.0.1]:3773/mcp",
      "https://localhost/mcp",
      "https://localhost./mcp",
    ]) {
      expect(t3AddressAway(looped, looped, HOST)).toMatchObject({ url: AT_HOST, inferred: true });
      expect(t3AddressAway(looped, null, new URL(looped).hostname)).toBeNull();
    }
    expect(t3AddressAway("http://t3.example.org:3773/mcp", null, HOST)?.url).toBe(AT_HOST);
    expect(t3AddressAway(null, null, "")).toBeNull();
  });

  it("takes a link only at the address's origin, never loopback, and an inferred one only at T3 Code's page", () => {
    const page = `https://${HOST}/oauth/mcp/authorize?state=s`;
    expect(t3LinkAt(page, AT_HOST, true)).toBe(true);
    expect(t3LinkAt(`https://${HOST}/login?state=s`, AT_HOST, true)).toBe(false);
    expect(t3LinkAt(`https://${HOST}/login?state=s`, AT_HOST, false)).toBe(true);
    expect(t3LinkAt("https://other.example.org/oauth/mcp/authorize", AT_HOST, false)).toBe(false);
    for (const looped of ["127.0.0.1:3773", "localhost.", "[::1]", "[::ffff:7f00:1]"])
      expect(t3LinkAt(`http://${looped}/oauth/mcp/authorize`, `http://${looped}/mcp`, false)).toBe(
        false,
      );
  });

  it("an offered loopback address: the address beside the gateway is written and its link opened", async () => {
    const gw = signingGateway({ linkFor: t3At("http://127.0.0.1:3773", `https://${HOST}`) });
    const { engine, state } = engineOn(gw, { local: false, gatewayHost: HOST });
    expect(await engine.start(T3_USUAL_ADDRESS, STAMP, true)).toEqual({
      status: "link",
      link: `https://${HOST}/oauth/mcp/authorize?state=s`,
      url: AT_HOST,
    });
    expect(entryUrls(gw)).toEqual([AT_HOST]);
    expect(state()).toMatchObject({ waiting: true, away: true, view: { url: AT_HOST, on: true } });
  });

  it("the address that worked is used first, and an old loopback entry is replaced", async () => {
    const kept = signingGateway({ linkFor: t3At("https://kept.example.org") });
    await workedAt(kept, "https://kept.example.org/mcp");
    const { engine } = engineOn(kept, { local: false, gatewayHost: HOST });
    expect(await engine.start("https://kept.example.org/mcp", STAMP, true)).toMatchObject({
      status: "link",
      url: "https://kept.example.org/mcp",
    });
    expect(entryUrls(kept)).toEqual(["https://kept.example.org/mcp"]);
    // The old fault's entry, at loopback and never signed in: the inferred address takes its place.
    const old = signingGateway({ linkFor: t3At(`https://${HOST}`) });
    await connectT3Code(old.access, T3_USUAL_ADDRESS);
    const again = engineOn(old, { local: false, gatewayHost: HOST });
    expect(await again.engine.start(T3_USUAL_ADDRESS, STAMP, true)).toMatchObject({
      status: "link",
    });
    expect((await loadT3Code(old.access.request)).url).toBe(AT_HOST);
  });

  it("F-482: step one shows the press's own choice: with no entry on another computer, the address beside the gateway, never the offered loopback", async () => {
    const gw = signingGateway({ linkFor: t3At("http://127.0.0.1:3773", `https://${HOST}`) });
    const { engine, state } = engineOn(gw, {
      local: false,
      gatewayHost: HOST,
      offered: T3_USUAL_ADDRESS,
    });
    await engine.read();
    expect(state().planned).toBe(AT_HOST);
    // A press with nothing typed (an untouched Change included) writes and opens what was shown.
    expect(await engine.start(state().planned!, STAMP, true)).toEqual({
      status: "link",
      link: `https://${HOST}/oauth/mcp/authorize?state=s`,
      url: AT_HOST,
    });
    expect(entryUrls(gw)).toEqual([AT_HOST]);
    // An old entry at loopback, never signed in: the address beside the gateway, as the press.
    const old = signingGateway();
    await connectT3Code(old.access, T3_USUAL_ADDRESS);
    const again = engineOn(old, { local: false, gatewayHost: HOST, offered: T3_USUAL_ADDRESS });
    await again.engine.read();
    expect(again.state().planned).toBe(AT_HOST);
    // No host to find it beside: none, and the field asks.
    const bare = engineOn(signingGateway(), { local: false, offered: T3_USUAL_ADDRESS });
    await bare.engine.read();
    expect(bare.state().planned).toBeNull();
    // On this computer, the address the host offers.
    const here = engineOn(signingGateway(), { offered: T3_USUAL_ADDRESS });
    await here.engine.read();
    expect(here.state().planned).toBe(T3_USUAL_ADDRESS);
  });

  it("nothing is written to the entry between the window's record and its shut but the switch", async () => {
    const gw = signingGateway({
      linkFor: () => "https://elsewhere.example.org/oauth/mcp/authorize",
    });
    const { engine, state } = engineOn(gw, { local: false, gatewayHost: HOST });
    expect(await engine.start(TYPED, STAMP)).toEqual({ status: "ended" });
    expect(gw.logins()).toHaveLength(1);
    expect(entryUrls(gw)).toEqual([TYPED]);
    expect(gw.switches()).toEqual([ON, OFF]);
    // Not taken: the window is shut, the entry stays off where it was tried, and the field holds it.
    expect(await loadT3Code(gw.access.request)).toMatchObject({ url: TYPED, on: false });
    expect(state()).toMatchObject({ waiting: false, ended: "unreachable", tried: TYPED });
  });

  it("never opens a loopback link, nor an inferred one at another page", async () => {
    for (const link of [
      "http://127.0.0.1:3773/oauth/mcp/authorize?state=s",
      "http://[::1]:3773/oauth/mcp/authorize?state=s",
      `https://${HOST}/login?state=s`,
    ]) {
      const gw = signingGateway({ linkFor: () => link });
      const { engine, state } = engineOn(gw, { local: false, gatewayHost: HOST });
      expect(await engine.start(T3_USUAL_ADDRESS, STAMP, true)).toEqual({ status: "ended" });
      expect(state()).toMatchObject({ ended: "unreachable", tried: AT_HOST });
    }
  });

  it("the field after each ending that didn't connect, and what it holds", async () => {
    // Cancelled: the address tried.
    const cancelled = signingGateway({ linkFor: t3At("https://t3.example.org") });
    const one = engineOn(cancelled, { local: false, gatewayHost: HOST });
    await one.engine.start(TYPED, STAMP);
    await one.engine.end(STAMP);
    await settled();
    expect(one.state()).toMatchObject({ waiting: false, ended: null, tried: TYPED });
    // Timed out after a remembered address: the inferred one, for one more press.
    const kept = signingGateway({ linkFor: t3At("https://kept.example.org") });
    await workedAt(kept, "https://kept.example.org/mcp");
    const two = engineOn(kept, { local: false, gatewayHost: HOST });
    await two.engine.start("https://kept.example.org/mcp", STAMP, true);
    await two.ticks(T3_WINDOW_MS / T3_CHECK_MS + 2);
    expect(two.state()).toMatchObject({ waiting: false, ended: "not-completed", tried: AT_HOST });
    // Nothing left to choose: nothing is sent, and the field is empty.
    const none = signingGateway();
    const three = engineOn(none, { local: false, gatewayHost: "127.0.0.1" });
    expect(await three.engine.start(T3_USUAL_ADDRESS, STAMP, true)).toEqual({ status: "ended" });
    expect(none.writes()).toEqual([]);
    expect(three.state()).toMatchObject({ tried: "", away: true });
    // Connected: no field.
    const done = signingGateway({ linkFor: t3At("https://t3.example.org"), signedIn: () => true });
    const four = engineOn(done, { local: false, gatewayHost: HOST });
    await four.engine.start(TYPED, STAMP);
    await four.ticks(1);
    expect(four.state()).toMatchObject({ ended: null, tried: null });
  });

  it("the answer names the address its link is for, a held press's too", async () => {
    const gw = signingGateway({ linkFor: t3At("https://t3.example.org", `https://${HOST}`) });
    const { engine } = engineOn(gw, { local: false, gatewayHost: HOST });
    const first = await engine.start(TYPED, STAMP);
    expect(first).toMatchObject({ status: "link", url: TYPED });
    // Pressed again while the window is held: the same link, for the same address.
    expect(await engine.start(T3_USUAL_ADDRESS, STAMP, true)).toEqual(first);
  });

  it("the field only once a read shows the window shut; one left on says so with Turn off", async () => {
    const elsewhere = () => "https://elsewhere.example.org/oauth/mcp/authorize";
    // The first switch-off is refused: the window reads as being shut until a read shows it off.
    const gw = signingGateway({ linkFor: elsewhere, offRefused: true });
    const one = engineOn(gw, { local: false, gatewayHost: HOST });
    expect(await one.engine.start(TYPED, STAMP)).toEqual({ status: "ended" });
    expect(one.state()).toMatchObject({ waiting: true, ended: null, tried: null });
    await one.ticks(1);
    expect(one.state()).toMatchObject({ waiting: false, ended: "unreachable", tried: TYPED });
    // A switch-off that keeps failing: left on, with no invitation to type.
    const stuck = signingGateway({ linkFor: elsewhere, offStale: 1_000 });
    const two = engineOn(stuck, { local: false, gatewayHost: HOST });
    await two.engine.start(TYPED, STAMP);
    await two.ticks(25);
    expect(stuck.on()).toBe(true);
    expect(two.state()).toMatchObject({
      waiting: false,
      ended: null,
      tried: null,
      view: { on: true },
    });
  });

  it("not known to be on this computer is another computer", async () => {
    const gw = signingGateway({ linkFor: t3At("http://127.0.0.1:3773") });
    const engine = new T3SignInEngine({
      get: () => initialT3Code,
      set: () => {},
      request: gw.access.request,
      gateway: async () => gw.access,
      canWrite: () => true,
      linkSignIn: () => true,
    });
    expect(await engine.start(T3_USUAL_ADDRESS, STAMP, true)).toEqual({ status: "ended" });
    expect(gw.writes()).toEqual([]);
  });

  it("two presses start once", async () => {
    const gw = signingGateway({ linkFor: t3At("https://t3.example.org") });
    const { engine } = engineOn(gw, { local: false, gatewayHost: HOST });
    const [a, b] = await Promise.all([engine.start(TYPED, STAMP), engine.start(TYPED, STAMP)]);
    expect(a).toEqual(b);
    expect(gw.logins()).toHaveLength(1);
    expect(gw.switches()).toEqual([ON]);
  });

  it("the client gives the engine the host it reaches the gateway at", async () => {
    const { client, signing } = await signingClient({
      url: `wss://${HOST}:8443`,
      linkFor: t3At(`https://${HOST}`, "http://127.0.0.1:3773"),
    });
    expect(
      await client.startT3SignIn(T3_USUAL_ADDRESS, gatewayStamp(client.state.connection), true),
    ).toEqual({
      status: "link",
      link: `https://${HOST}/oauth/mcp/authorize?state=s`,
      url: AT_HOST,
    });
    expect(entryUrls(signing)).toEqual([AT_HOST]);
    client.stop();
  });

  it("a gateway on this computer is as before: its loopback link is opened at the address given", async () => {
    const gw = signingGateway({ linkFor: t3At("http://127.0.0.1:3773") });
    const { engine, state } = engineOn(gw, { gatewayHost: "127.0.0.1" });
    expect(await engine.start(T3_USUAL_ADDRESS, STAMP, true)).toEqual({
      status: "link",
      link: "http://127.0.0.1:3773/oauth/mcp/authorize?state=s",
      url: T3_USUAL_ADDRESS,
    });
    expect(entryUrls(gw)).toEqual([T3_USUAL_ADDRESS]);
    expect(state().away).toBe(false);
  });
});
