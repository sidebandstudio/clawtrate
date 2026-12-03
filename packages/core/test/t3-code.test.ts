// Connecting T3 Code to the gateway (t3-code.ts): what is written, what is never touched, and what
// decides that it is connected, against a gateway held in memory that merges patches as
// `config.patch` does.
import { describe, expect, it } from "vitest";
import {
  connectPatch,
  connectT3Code,
  disconnectT3Code,
  loadT3Code,
  t3Address,
  T3_DENY,
  type T3Gateway,
} from "../src/t3-code.ts";
import { MAX_T3_ADDRESS_CHARS, MAX_T3_BOTS } from "../src/state-bounds.ts";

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

/** A gateway's settings and bots, with the hashes `config.get` reports. */
function gateway(
  config: Json,
  bots: string[],
  options: { reloadOff?: boolean; staleOnce?: boolean; lostOnce?: boolean } = {},
) {
  let revision = 1;
  let applied = 1;
  let stale = options.staleOnce === true;
  let lost = options.lostOnce === true;
  const calls: { method: string; params: Json }[] = [];
  const request = async (method: string, params: Json): Promise<unknown> => {
    calls.push({ method, params: clone(params) });
    if (method === "agents.list") return { agents: bots.map((id) => ({ id })) };
    if (method === "config.get")
      return {
        config: clone(config),
        hash: `h${revision}`,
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
    throw new Error(`unexpected ${method}`);
  };
  let clock = 0;
  const access: T3Gateway = {
    request,
    answered: (error) => error instanceof AnswerError,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  };
  return {
    access,
    calls,
    config: () => config,
    patches: () => calls.filter((c) => c.method === "config.patch"),
  };
}

const ADDRESS = "https://code.example.net/mcp";
const ENTRY = {
  url: ADDRESS,
  transport: "streamable-http",
  auth: "oauth",
  toolFilter: { include: ["t3_thread_send"] },
};
const BEFORE: Json = {
  mcp: { servers: { coder: { transport: "stdio", command: "/bin/coder", args: [] } } },
  tools: { deny: ["gateway"] },
  agents: {
    entries: {
      otto: { workspace: "/w/otto", tools: { deny: ["browser", "exec"], allow: ["read"] } },
      pip: { workspace: "/w/pip" },
    },
  },
};
const BOTS = ["main", "otto", "pip"];

describe("connecting T3 Code", () => {
  it("F-482: writes, in one patch held to the read's hash, the server entry and a deny beside each bot's own, and nothing else", async () => {
    const gw = gateway(clone(BEFORE), BOTS);
    const outcome = await connectT3Code(gw.access, `  ${ADDRESS}  `);
    expect(outcome.status).toBe("done");
    const [sent, ...more] = gw.patches();
    expect(more).toEqual([]);
    expect(sent!.params.baseHash).toBe("h1");
    expect(sent!.params.replacePaths).toBeUndefined();
    expect(JSON.parse(String(sent!.params.raw))).toEqual({
      mcp: { servers: { t3code: ENTRY } },
      agents: {
        entries: {
          main: { tools: { deny: [T3_DENY] } },
          otto: { tools: { deny: ["browser", "exec", T3_DENY] } },
          pip: { tools: { deny: [T3_DENY] } },
        },
      },
    });
    // A bot's own lists, every other server and the gateway's own denies stay as they were.
    const after = gw.config() as typeof BEFORE & Json;
    expect(after.mcp).toEqual({
      servers: { ...((BEFORE.mcp as Json).servers as Json), t3code: ENTRY },
    });
    expect(after.tools).toEqual(BEFORE.tools);
    expect((after.agents as Json).entries).toMatchObject({
      otto: {
        workspace: "/w/otto",
        tools: { deny: ["browser", "exec", T3_DENY], allow: ["read"] },
      },
      pip: { workspace: "/w/pip", tools: { deny: [T3_DENY] } },
    });
    expect(outcome).toEqual({
      status: "done",
      view: {
        entry: "ours",
        url: ADDRESS,
        applied: true,
        undenied: [],
        signInPath: "/settings/mcp",
      },
    });
  });

  it("F-482: a bot that already denies T3 Code's tools is left as it is", () => {
    const config = clone(BEFORE) as Json;
    ((config.agents as Json).entries as Json).pip = { tools: { deny: [T3_DENY, "exec"] } };
    const { patch } = connectPatch({ config }, BOTS, ADDRESS);
    expect(Object.keys((patch.agents as Json).entries as Json)).toEqual(["main", "otto"]);
  });

  it("F-482: a t3code entry Clawtrate didn't write is shown as it is and left alone: nothing is written", async () => {
    for (const theirs of [
      { transport: "stdio", command: "/usr/bin/t3" },
      { ...ENTRY, headers: { "t3-mode-limit": "auto/default" } },
      { ...ENTRY, url: "http://code.example.net/mcp" },
    ]) {
      const config = clone(BEFORE) as Json;
      ((config.mcp as Json).servers as Json).t3code = theirs;
      const gw = gateway(config, BOTS);
      expect(await loadT3Code(gw.access.request)).toEqual({
        entry: "theirs",
        url: "url" in theirs ? theirs.url : null,
        applied: true,
        undenied: [],
        signInPath: "/settings/mcp",
      });
      expect(await connectT3Code(gw.access, ADDRESS)).toEqual({
        status: "refused",
        reason: "theirs",
      });
      expect(await disconnectT3Code(gw.access)).toEqual({ status: "refused", reason: "theirs" });
      expect(gw.patches()).toEqual([]);
    }
  });

  it("F-482: an address that isn't https, or http to the gateway's own machine, is refused before anything is sent", async () => {
    const refused = {
      "": "empty",
      "   ": "empty",
      "http://code.example.net/mcp": "not-secure",
      "http://192.168.1.20:3773/mcp": "not-secure",
      "ftp://code.example.net/mcp": "not-an-address",
      "code.example.net/mcp": "not-an-address",
      "https://person:secret@code.example.net/mcp": "not-an-address",
      "https://code.example.net/mcp#x": "not-an-address",
      [`https://code.example.net/${"a".repeat(MAX_T3_ADDRESS_CHARS)}`]: "too-long",
    };
    for (const [address, problem] of Object.entries(refused)) {
      expect(t3Address(address), address).toEqual({ problem });
      const gw = gateway(clone(BEFORE), BOTS);
      expect(await connectT3Code(gw.access, address)).toEqual({
        status: "refused",
        reason: "address",
        problem,
      });
      expect(gw.calls).toEqual([]);
    }
    for (const address of [
      "https://code.example.net/mcp",
      "http://127.0.0.1:3773/mcp",
      "http://localhost:3773/mcp",
      "http://[::1]:3773/mcp",
    ])
      expect(t3Address(address), address).toEqual({ url: address });
  });

  it("F-482: when the gateway's settings changed meanwhile, nothing is written over them: they are read again", async () => {
    const gw = gateway(clone(BEFORE), BOTS, { staleOnce: true });
    const outcome = await connectT3Code(gw.access, ADDRESS);
    expect(outcome).toEqual({
      status: "changed",
      view: { entry: "none", url: null, applied: true, undenied: [], signInPath: "/settings/mcp" },
    });
    // One write was sent and refused; none after it.
    expect(gw.patches()).toHaveLength(1);
    expect(gw.config()).toEqual(BEFORE);
  });

  it("F-482: with reload off, a saved write the gateway hasn't applied is not connected", async () => {
    const gw = gateway(clone(BEFORE), BOTS, { reloadOff: true });
    const outcome = await connectT3Code(gw.access, ADDRESS);
    expect(outcome).toEqual({
      status: "saved",
      view: {
        entry: "ours",
        url: ADDRESS,
        applied: false,
        undenied: [],
        signInPath: "/settings/mcp",
      },
    });
    // Read back for its 20 seconds, at most 100 times.
    const reads = gw.calls.filter((c) => c.method === "config.get").length;
    expect(reads).toBeGreaterThan(2);
    expect(reads).toBeLessThanOrEqual(101);
  });

  it("F-482: a lost answer is read again and never sent twice", async () => {
    const gw = gateway(clone(BEFORE), BOTS, { lostOnce: true });
    expect(await connectT3Code(gw.access, ADDRESS)).toEqual({
      status: "unsure",
      view: {
        entry: "ours",
        url: ADDRESS,
        applied: true,
        undenied: [],
        signInPath: "/settings/mcp",
      },
    });
    expect(gw.patches()).toHaveLength(1);
  });

  it("F-482: with more bots than one write may name, nothing is written", async () => {
    const many = Array.from({ length: MAX_T3_BOTS + 1 }, (_, i) => `bot-${i}`);
    const gw = gateway(clone(BEFORE), many);
    expect(await connectT3Code(gw.access, ADDRESS)).toEqual({
      status: "refused",
      reason: "too-many-bots",
    });
    expect(gw.patches()).toEqual([]);
  });

  it("F-482: a bot made after connecting is named as not denying the tools", async () => {
    const gw = gateway(clone(BEFORE), BOTS);
    await connectT3Code(gw.access, ADDRESS);
    const later = gateway(gw.config(), [...BOTS, "juniper"]);
    expect((await loadT3Code(later.access.request)).undenied).toEqual(["juniper"]);
  });
});

describe("the gateway's own sign-in page", () => {
  it("F-482: is its MCP settings under the page's base path, and none when it serves no page", async () => {
    const path = async (controlUi: Json | undefined) =>
      (await loadT3Code(gateway({ ...clone(BEFORE), gateway: { controlUi } }, BOTS).access.request))
        .signInPath;
    expect(await path(undefined)).toBe("/settings/mcp");
    expect(await path({ basePath: "/openclaw/" })).toBe("/openclaw/settings/mcp");
    expect(await path({ enabled: false })).toBeNull();
    expect(await path({ basePath: "/x?y=<z>" })).toBeNull();
  });
});

describe("disconnecting T3 Code", () => {
  it("F-482: removes exactly what connecting wrote, and says so from a read-back", async () => {
    const gw = gateway(clone(BEFORE), BOTS);
    await connectT3Code(gw.access, ADDRESS);
    const outcome = await disconnectT3Code(gw.access);
    expect(outcome).toEqual({
      status: "done",
      view: { entry: "none", url: null, applied: true, undenied: [], signInPath: "/settings/mcp" },
    });
    const sent = gw.patches()[1]!;
    expect(JSON.parse(String(sent.params.raw))).toEqual({
      mcp: { servers: { t3code: null } },
      agents: {
        entries: {
          main: { tools: { deny: null } },
          otto: { tools: { deny: ["browser", "exec"] } },
          pip: { tools: { deny: null } },
        },
      },
    });
    // Every array that loses entries is named, as the gateway asks: the entry's own tool list too.
    expect(sent.params.replacePaths).toEqual([
      "mcp.servers.t3code.toolFilter.include",
      "agents.entries.main.tools.deny",
      "agents.entries.otto.tools.deny",
      "agents.entries.pip.tools.deny",
    ]);
    // Every bot's own lists as they were; what is left of the entries Clawtrate made is empty.
    const entries = ((gw.config().agents as Json).entries as Json) ?? {};
    expect(entries.otto).toEqual((BEFORE.agents as Json & { entries: Json }).entries.otto);
    expect(entries.pip).toEqual({ workspace: "/w/pip", tools: {} });
    expect(gw.config().mcp).toEqual(BEFORE.mcp);
    expect(gw.config().tools).toEqual(BEFORE.tools);
  });

  it("F-482: with nothing connected, nothing is written", async () => {
    const gw = gateway(clone(BEFORE), BOTS);
    expect(await disconnectT3Code(gw.access)).toEqual({ status: "refused", reason: "nothing" });
    expect(gw.patches()).toEqual([]);
  });
});

describe("T3 Code is the person's choice", () => {
  it("F-487: reading what is on the gateway writes nothing, and asks only the gateway", async () => {
    const gw = gateway(clone(BEFORE), BOTS);
    expect(await loadT3Code(gw.access.request)).toEqual({
      entry: "none",
      url: null,
      applied: true,
      undenied: [],
      signInPath: "/settings/mcp",
    });
    expect(gw.calls.map((c) => c.method)).toEqual(["agents.list", "config.get"]);
  });

  it("F-487: connecting gives no bot T3 Code's tools: every bot that exists denies them", async () => {
    const gw = gateway(clone(BEFORE), BOTS);
    await connectT3Code(gw.access, ADDRESS);
    const entries = (gw.config().agents as Json).entries as Record<string, { tools: Json }>;
    for (const bot of BOTS) expect(entries[bot]!.tools.deny).toContain(T3_DENY);
    expect((await loadT3Code(gw.access.request)).undenied).toEqual([]);
  });
});
