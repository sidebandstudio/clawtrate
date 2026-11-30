// Approving a waiting device (setup-effortless.md §5): the code, and each outcome of a pick.
import { describe, expect, it } from "vitest";
import { sha256Hex, toBase64, utf8Bytes } from "../src/bytes.ts";
import {
  DeviceApprovals,
  MAX_COLLIDED,
  MAX_DEVICE_REQUESTS,
  addedScopes,
  PAIR_CODE_CHARS,
  PAIR_CODE_CHOICES,
  codeChoices,
  pairCode,
  shownRequest,
  spokenCode,
  type DeviceRequestBlock,
  type DeviceRequestsState,
  type ShownRequest,
} from "../src/device-approval.ts";
import { FULL_SCOPES } from "../src/scopes.ts";
import { enforceState } from "../src/state-bounds.ts";
import { initialState } from "../src/types.ts";

let keys = 0;
/**
 * A new 32-byte public key as the gateway lists it: base64url, and its hex SHA-256 as the device
 * id. The code reads only the bytes, so any 32 distinct bytes stand in for an Ed25519 key.
 */
function newKey() {
  const raw = Uint8Array.from(sha256Hex(utf8Bytes(`key ${(keys += 1)}`)).match(/../g)!, (pair) =>
    parseInt(pair, 16),
  );
  return {
    publicKey: toBase64(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    deviceId: sha256Hex(raw),
  };
}

type Row = Record<string, unknown>;
const pendingRow = (key = newKey(), extra: Row = {}): Row => ({
  requestId: `req-${key.deviceId.slice(0, 8)}`,
  ...key,
  displayName: "Clawtrate Desktop",
  platform: "darwin",
  clientId: "gateway-client",
  clientMode: "ui",
  role: "operator",
  roles: ["operator"],
  scopes: [...FULL_SCOPES],
  remoteIp: "203.0.113.7",
  isRepair: false,
  ts: 1000,
  ...extra,
});
const pairedOf = (row: Row, extra: Row = {}): Row => ({
  deviceId: row.deviceId,
  publicKey: row.publicKey,
  role: "operator",
  roles: ["operator"],
  scopes: row.scopes,
  tokens: [{ role: "operator", scopes: row.scopes }],
  ...extra,
});

class Refusal extends Error {}

/** A gateway that lists `pending` and `paired`, and records what it was asked. */
type Options = {
  admin?: boolean;
  pairing?: boolean;
  pending?: Row[];
  /** Requests whose ids are listed here count as sharing one code. */
  sameCode?: string[];
};
function setup(options: Options = {}) {
  const gw = { pending: options.pending ?? [], paired: [] as Row[] };
  const calls: string[] = [];
  const answers: Record<string, (params: Row) => unknown> = {};
  let state: DeviceRequestsState | undefined;
  const timers: Array<() => void> = [];
  const delays = new Map<() => void, number>();
  let admin = options.admin ?? true;
  const real = new DeviceApprovals({
    request: async (method, params) => {
      calls.push(method);
      const answer = answers[method];
      if (answer) return answer(params as Row);
      if (method === "device.pair.list") return { pending: gw.pending, paired: gw.paired };
      const id = (params as Row).requestId;
      const row = gw.pending.find((each) => each.requestId === id);
      if (method === "device.pair.approve") {
        if (!row) throw new Refusal("unknown requestId");
        gw.pending = gw.pending.filter((each) => each !== row);
        gw.paired.push(pairedOf(row));
        return { requestId: id };
      }
      if (method === "device.pair.reject") {
        if (!row) throw new Refusal("unknown requestId");
        gw.pending = gw.pending.filter((each) => each !== row);
        return { requestId: id };
      }
      if (method === "device.pair.remove") {
        gw.paired = gw.paired.filter((each) => each.deviceId !== (params as Row).deviceId);
        return {};
      }
      throw new Error(`unexpected ${method}`);
    },
    admin: () => admin,
    pairing: () => options.pairing ?? admin,
    answered: (error) => error instanceof Refusal,
    now: () => now,
    later: (run, ms) => {
      timers.push(run);
      delays.set(run, ms);
      return () => void timers.splice(timers.indexOf(run), 1);
    },
    get: () => state,
    set: (next) => (state = next),
    random: (n) => new Uint8Array(n).fill(7),
    ...(options.sameCode
      ? {
          code: (key: string, id: string) =>
            options.sameCode!.includes(id) ? "SAME-CODE" : pairCode(key, id),
        }
      : {}),
  });
  /** The engine, its decisions made on the list as last published unless a test says otherwise. */
  const engine = {
    onHello: () => real.onHello(),
    onClose: () => real.onClose(),
    reset: () => real.reset(),
    onEvent: (event: string, payload: unknown) => real.onEvent(event, payload),
    refresh: () => real.refresh(),
    takePrompt: (id: string) => real.takePrompt(id),
    listDevices: () => real.listDevices(),
    approve: (id: string, code: string, scopes: readonly string[], listedOn?: number) =>
      real.approve(id, code, scopes, listedOn ?? state?.listedOn ?? 0),
    refuse: (id: string, why: "not-mine" | "none-match", listedOn?: number) =>
      real.refuse(id, why, listedOn ?? state?.listedOn ?? 0),
  };
  let now = 10_000;
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) await new Promise<void>((r) => setTimeout(() => r(), 0));
  };
  return {
    gw,
    calls,
    answers,
    engine,
    real,
    state: () => state!,
    request: (id: string) => state!.requests.find((each) => each.requestId === id)!,
    /** The delays of the timers still set. */
    delays: () => timers.map((run) => delays.get(run)),
    fire: async () => {
      while (timers.length > 0) timers.shift()!();
      await settle();
    },
    settle,
    setAdmin: (on: boolean) => (admin = on),
    advance: (ms: number) => (now += ms),
  };
}

async function listed(rows: Row[], options: Omit<Options, "pending"> = {}) {
  const t = setup({ ...options, pending: rows });
  t.engine.onHello();
  await t.settle();
  return t;
}

const codeOf = (row: Row) => pairCode(row.publicKey as string, row.requestId as string)!;
const wrongOf = (t: Awaited<ReturnType<typeof listed>>, row: Row) =>
  t.request(row.requestId as string).choices.find((code) => code !== codeOf(row))!;

describe("the pairing code", () => {
  it("is the same on the waiting device and the approving one for the same key and request", () => {
    const key = newKey();
    const code = pairCode(key.publicKey, "req-1");
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(pairCode(String(key.publicKey), "req-1")).toBe(code);
    expect(pairCode(newKey().publicKey, "req-1")).not.toBe(code);
    expect(pairCode("not a key", "req-1")).toBeNull();
    expect(pairCode(key.publicKey, "")).toBeNull();
  });

  it("changes with the gateway's request id, so it can't be known before the request exists", () => {
    const key = newKey();
    const codes = new Set(
      Array.from({ length: 50 }, (_, i) => pairCode(key.publicKey, `req-${i}`)),
    );
    expect(codes.size).toBe(50);
  });

  it("is 40 bits: a stranger's key matches a given code once in 2^40, about 1.1 trillion", () => {
    expect(PAIR_CODE_CHARS * 5).toBe(40);
    expect(2 ** (PAIR_CODE_CHARS * 5)).toBe(1_099_511_627_776);
    // A pick made without looking approves one time in the number of codes.
    expect(PAIR_CODE_CHOICES).toBe(4);
  });

  it("offers its own code among made-up ones that never equal it", () => {
    const secret = new Uint8Array(32).fill(3);
    for (let i = 0; i < 200; i += 1) {
      const key = newKey();
      const choices = codeChoices(key.publicKey, "req-1", secret)!;
      expect(choices).toHaveLength(PAIR_CODE_CHOICES);
      expect(new Set(choices).size).toBe(PAIR_CODE_CHOICES);
      expect(choices.filter((code) => code === pairCode(key.publicKey, "req-1"))).toHaveLength(1);
      expect(choices).toEqual([...choices].sort());
      // The same key gets the same choices; another engine's bytes give others.
      expect(codeChoices(key.publicKey, "req-1", secret)).toEqual(choices);
      expect(codeChoices(key.publicKey, "req-1", new Uint8Array(32))).not.toEqual(choices);
    }
  });

  it("is read one character at a time", () => {
    expect(spokenCode("K7QF-2MXA")).toBe("K 7 Q F, 2 M X A");
  });
});

describe("approving a waiting device", () => {
  it("approves the request's own code, after reading it again, and checks the paired device", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const decision = await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES]);
    expect(decision).toEqual({ kind: "approved", deviceId: row.deviceId });
    expect(t.calls.slice(1, 4)).toEqual([
      "device.pair.list",
      "device.pair.approve",
      "device.pair.list",
    ]);
  });

  it("approves nothing for another code, and takes no second pick for that request", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    expect(await t.engine.approve(id, wrongOf(t, row), [...FULL_SCOPES])).toEqual({
      kind: "wrong-code",
    });
    expect(t.calls).not.toContain("device.pair.approve");
    expect(t.request(id).spent).toBe(true);
    expect(await t.engine.approve(id, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    expect(t.calls).not.toContain("device.pair.approve");
  });

  it("sends nothing for None of these match, and denies for I didn't start this", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    expect(await t.engine.refuse(id, "none-match")).toEqual({ kind: "none-match" });
    expect(t.calls).toEqual(["device.pair.list"]);
    expect(await t.engine.refuse(id, "not-mine")).toEqual({ kind: "denied" });
    expect(t.calls).toContain("device.pair.reject");
    expect(t.gw.pending).toEqual([]);
  });

  it.each([
    ["key", { publicKey: newKey().publicKey }],
    ["role", { roles: ["operator", "node"] }],
    ["access", { scopes: ["operator.read"] }],
    ["origin", { browserOrigin: "https://elsewhere.example" }],
  ])("approves nothing when the request read again has another %s", async (what, change) => {
    const row = pendingRow();
    const t = await listed([row]);
    t.gw.pending = [{ ...row, ...change }];
    const decision = await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES]);
    expect(decision).toEqual({ kind: "changed", what: [what] });
    expect(t.calls).not.toContain("device.pair.approve");
  });

  it("approves nothing when the sheet showed other access than the list holds", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const decision = await t.engine.approve(row.requestId as string, codeOf(row), [
      "operator.read",
    ]);
    expect(decision).toEqual({ kind: "changed", what: ["access"] });
    expect(t.calls).toEqual(["device.pair.list"]);
  });

  it("approves nothing when, on the read before approving, it now shares its code", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    expect(t.request(row.requestId as string).blocked).toBeNull();
    t.gw.pending = [row, { ...row, ts: 0 }];
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    expect(t.calls).not.toContain("device.pair.approve");
    // The list it decided on is the one now published: the request, blocked for its code.
    const shown = t.state().requests.filter((each) => each.requestId === row.requestId);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((each) => each.blocked === "same-code")).toBe(true);
  });

  it("approves nothing when, on the read before approving, more now wait than are shown", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.gw.pending = [
      row,
      ...Array.from({ length: 16 }, (_, i) => pendingRow(newKey(), { ts: 2000 + i })),
    ];
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    expect(t.calls).not.toContain("device.pair.approve");
    // Published: the request hidden past the sixteen, one hidden, every one shown too-many.
    expect(t.state().requests.some((each) => each.requestId === row.requestId)).toBe(false);
    expect(t.state().omitted).toBe(1);
    expect(t.state().requests.every((each) => each.blocked === "too-many")).toBe(true);
  });

  /**
   * The decision's list read goes out first; a background read sent after it is answered and
   * applied first, with `newer`; then the decision's reply, `older`, arrives.
   */
  const outOfOrder = (t: Awaited<ReturnType<typeof listed>>, older: Row[], newer: Row[]) => {
    let lists = 0;
    t.answers["device.pair.list"] = async () => {
      lists += 1;
      if (lists === 1) {
        await t.engine.refresh();
        return { pending: older, paired: [] };
      }
      return { pending: newer, paired: [] };
    };
  };

  it("approves nothing a newer read hid past the sixteen, on an older decision read", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const newer = [
      row,
      ...Array.from({ length: 16 }, (_, i) => pendingRow(newKey(), { ts: 2000 + i })),
    ];
    outOfOrder(t, [row], newer);
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    expect(t.calls).not.toContain("device.pair.approve");
  });

  it("keeps a collision a newer read recorded, though an older decision read lacks it", async () => {
    const [mine, x, y] = [pendingRow(), pendingRow(), pendingRow()];
    const t = await listed([mine], { sameCode: [x.requestId as string, y.requestId as string] });
    // The decision's read goes out first and has only `mine`; a newer read sees x and y share a
    // code; then the older reply arrives; after it, y is gone and only x waits.
    let lists = 0;
    t.answers["device.pair.list"] = async () => {
      lists += 1;
      if (lists === 1) {
        await t.engine.refresh();
        return { pending: [mine], paired: [] };
      }
      return { pending: lists === 2 ? [mine, x, y] : [x], paired: [] };
    };
    await t.engine.approve(mine.requestId as string, codeOf(mine), [...FULL_SCOPES]);
    await t.settle();
    await t.engine.refresh();
    // Its twin gone, the survivor is still blocked: it takes Deny and Ask again.
    expect(t.request(x.requestId as string).blocked).toBe("same-code");
  });

  it("approves nothing on a decision read older than another decision's paired-device read", async () => {
    // W is approved first. While its approval is out, a decision on X sends its list read; then
    // W's check reads the paired device and that reply, the newer one, lists X and a twin Y
    // sharing its code; only then does X's older reply, without Y, arrive. The list read W's
    // decision starts after its check answers last of all.
    const [x, w, y] = [pendingRow(), pendingRow(), pendingRow()];
    const t = await listed([x, w], { sameCode: [x.requestId as string, y.requestId as string] });
    let lists = 0;
    let releaseX: () => void = () => {};
    let xDecision: Promise<unknown> = Promise.resolve();
    let releaseRefresh: () => void = () => {};
    t.answers["device.pair.list"] = async () => {
      lists += 1;
      if (lists === 1) return { pending: [x, w], paired: [] }; // W's read again
      if (lists === 2) {
        // X's read again: answered only after W's check has had its newer reply.
        await new Promise<void>((resolve) => (releaseX = resolve));
        return { pending: [x], paired: [] };
      }
      // W's paired-device read (3); the list read W's decision starts afterwards (4) answers last;
      // any later read answers at once.
      if (lists === 4) await new Promise<void>((resolve) => (releaseRefresh = resolve));
      return { pending: [x, y], paired: [pairedOf(w)] };
    };
    t.answers["device.pair.approve"] = (params) => {
      if ((params as Row).requestId === w.requestId)
        xDecision = t.engine.approve(x.requestId as string, codeOf(x), [...FULL_SCOPES]);
      return { requestId: (params as Row).requestId };
    };
    expect(await t.engine.approve(w.requestId as string, codeOf(w), [...FULL_SCOPES])).toEqual({
      kind: "approved",
      deviceId: w.deviceId,
    });
    releaseX();
    expect(await xDecision).toEqual({ kind: "not-allowed" });
    releaseRefresh();
    await t.settle();
    expect(t.calls.filter((call) => call === "device.pair.approve")).toHaveLength(1);
    expect(t.request(x.requestId as string).blocked).toBe("same-code");
  });

  it("changes nothing with a reply that has no pending list, and approves nothing on one", async () => {
    const [x, y] = [pendingRow(), pendingRow()];
    const t = await listed([x, y], { sameCode: [x.requestId as string, y.requestId as string] });
    const id = x.requestId as string;
    expect(t.request(id).blocked).toBe("same-code");
    t.answers["device.pair.list"] = () => ({ paired: [] });
    await t.engine.refresh();
    expect(
      t
        .state()
        .requests.map((each) => each.requestId)
        .sort(),
    ).toEqual([x.requestId, y.requestId].sort());
    expect(await t.engine.approve(id, codeOf(x), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    expect(t.calls).not.toContain("device.pair.approve");
    // The collision it would have pruned is still remembered once y is gone.
    delete t.answers["device.pair.list"];
    t.gw.pending = [x];
    await t.engine.refresh();
    expect(t.request(id).blocked).toBe("same-code");
  });

  it("approves nothing on a decision read with no pending list, for a request that takes a pick", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    expect(t.request(id)).toMatchObject({ blocked: null, spent: false });
    expect(t.request(id).choices).toContain(codeOf(row));
    const shown = t.state();
    const before = t.calls.length;
    t.answers["device.pair.list"] = () => ({ paired: [] });
    expect(await t.engine.approve(id, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    await t.settle();
    // The decision's read, then the list read again; no approval, and no list published: only
    // the decision under way, then its end.
    expect(t.calls.slice(before)).toEqual(["device.pair.list", "device.pair.list"]);
    expect(t.state()).toEqual(shown);
  });

  it("gives Settings, Machines the whole reply, applied like any read, and only with admin", async () => {
    const row = pendingRow();
    const t = await listed([]);
    t.gw.pending = [row];
    t.gw.paired = [pairedOf(pendingRow())];
    expect(await t.engine.listDevices()).toEqual({ pending: [row], paired: t.gw.paired });
    expect(t.state().requests.map((each) => each.requestId)).toEqual([row.requestId]);
    // Without admin (a pairing-only connection, or setup) the reply is the caller's alone.
    t.gw.pending = [];
    t.setAdmin(false);
    await t.engine.listDevices();
    expect(t.state().requests.map((each) => each.requestId)).toEqual([row.requestId]);
  });

  it("changes nothing with a reply older than one already applied", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const newer = [row, pendingRow(newKey(), { ts: 3000 })];
    outOfOrder(t, [row], newer);
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    // What is published is the newer list's, untouched by the older reply.
    expect(
      t
        .state()
        .requests.map((each) => each.requestId)
        .sort(),
    ).toEqual(newer.map((each) => each.requestId as string).sort());
    expect(t.calls).not.toContain("device.pair.approve");
  });

  it("honours a newer block this connection published while it read again", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    let lists = 0;
    t.answers["device.pair.list"] = async () => {
      lists += 1;
      if (lists === 1) {
        // Another read on this connection lands first, and says the request now asks for more.
        await t.engine.refresh();
        return { pending: [row], paired: [] };
      }
      return { pending: [{ ...row, isRepair: true }], paired: [] };
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    expect(t.calls).not.toContain("device.pair.approve");
    // The older reply didn't put the unblocked row back over the newer block.
    expect(t.request(row.requestId as string).blocked).toBe("repair");
    expect(t.request(row.requestId as string).choices).toEqual([]);
  });

  it("starts one approval for two quick presses on the same request", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    const [first, second] = await Promise.all([
      t.engine.approve(id, codeOf(row), [...FULL_SCOPES]),
      t.engine.approve(id, codeOf(row), [...FULL_SCOPES]),
    ]);
    expect([first.kind, second.kind].sort()).toEqual(["approved", "not-allowed"]);
    expect(t.calls.filter((call) => call === "device.pair.approve")).toHaveLength(1);
  });

  it("takes no refusal while an approval is under way, during its read or its call", async () => {
    for (const during of ["device.pair.list", "device.pair.approve"] as const) {
      const row = pendingRow();
      const t = await listed([row]);
      const id = row.requestId as string;
      const refusals: string[] = [];
      const inner = during === "device.pair.list" ? undefined : t.answers[during];
      t.answers[during] = async (params) => {
        delete t.answers[during];
        if (inner) t.answers[during] = inner;
        for (const why of ["none-match", "not-mine"] as const)
          refusals.push((await t.engine.refuse(id, why)).kind);
        if (during === "device.pair.list") return { pending: t.gw.pending, paired: t.gw.paired };
        t.gw.pending = [];
        t.gw.paired = [pairedOf(row)];
        return { requestId: (params as Row).requestId };
      };
      expect(await t.engine.approve(id, codeOf(row), [...FULL_SCOPES])).toEqual({
        kind: "approved",
        deviceId: row.deviceId,
      });
      expect(refusals).toEqual(["not-allowed", "not-allowed"]);
      expect(t.calls).not.toContain("device.pair.reject");
      expect(t.calls.filter((call) => call === "device.pair.approve")).toHaveLength(1);
    }
  });

  it("keeps a request taken after an approval whose answer was lost", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    t.answers["device.pair.approve"] = () => {
      throw new Error("connection closed");
    };
    expect(await t.engine.approve(id, codeOf(row), [...FULL_SCOPES])).toEqual({ kind: "unknown" });
    delete t.answers["device.pair.approve"];
    // Still listed, as the gateway may not have acted: nothing more is decided on it here.
    expect(await t.engine.approve(id, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    expect(await t.engine.refuse(id, "not-mine")).toEqual({ kind: "not-allowed" });
    expect(t.calls.filter((call) => call === "device.pair.approve")).toHaveLength(1);
  });

  it("publishes a decision under way on its request until it ends, though a lost answer keeps it taken", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    expect(t.request(id).deciding).toBe(false);
    const during: boolean[] = [];
    t.answers["device.pair.approve"] = () => {
      during.push(t.request(id).deciding);
      throw new Error("connection closed");
    };
    expect(await t.engine.approve(id, codeOf(row), [...FULL_SCOPES])).toEqual({ kind: "unknown" });
    // Under way through the read before approving, which publishes the list again, and the call.
    expect(during).toEqual([true]);
    expect(t.request(id).deciding).toBe(false);
    await t.engine.refresh();
    expect(t.request(id).deciding).toBe(false);
    expect(await t.engine.refuse(id, "not-mine")).toEqual({ kind: "not-allowed" });
    // A denial reads nothing first: it is published as under way when it is taken.
    const other = pendingRow();
    t.gw.pending = [row, other];
    await t.engine.refresh();
    t.answers["device.pair.reject"] = () => {
      during.push(t.request(other.requestId as string).deciding);
      throw new Error("connection closed");
    };
    expect(await t.engine.refuse(other.requestId as string, "not-mine")).toEqual({
      kind: "unknown",
    });
    expect(during).toEqual([true, true]);
    expect(t.request(other.requestId as string).deciding).toBe(false);
  });

  it("frees each request a decision kept taken once it leaves the list", async () => {
    // More approvals than the bound on requests taken, one after another: each approved request
    // leaves the list, and with it its hold, so the last is approved too.
    const t = await listed([]);
    for (let i = 0; i <= MAX_DEVICE_REQUESTS; i += 1) {
      const row = pendingRow();
      t.gw.pending = [row];
      await t.engine.refresh();
      expect(
        await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES]),
      ).toEqual({ kind: "approved", deviceId: row.deviceId });
    }
  });

  it("frees a request only by the decision that took it, across another gateway", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    let lists = 0;
    let releaseFirst: () => void = () => {};
    let releaseSecond: () => void = () => {};
    t.answers["device.pair.list"] = async () => {
      // The first decision's read again, then the second gateway's hello read, then the second
      // decision's read again; later reads answer at once.
      const read = (lists += 1);
      if (read === 1) await new Promise<void>((resolve) => (releaseFirst = resolve));
      if (read === 3) await new Promise<void>((resolve) => (releaseSecond = resolve));
      return { pending: t.gw.pending, paired: t.gw.paired };
    };
    const first = t.engine.approve(id, codeOf(row), [...FULL_SCOPES]);
    await t.settle();
    // Another gateway, which lists a request with the same id, and a decision on it.
    t.engine.reset();
    t.engine.onHello();
    await t.settle();
    const second = t.engine.approve(id, codeOf(row), [...FULL_SCOPES]);
    await t.settle();
    releaseFirst();
    expect(await first).toEqual({ kind: "interrupted" });
    // The stale decision ended; the second still holds the request, so nothing else decides it.
    expect(await t.engine.approve(id, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    expect(await t.engine.refuse(id, "not-mine")).toEqual({ kind: "not-allowed" });
    expect(t.calls.filter((call) => call === "device.pair.approve")).toHaveLength(0);
    releaseSecond();
    expect(await second).toEqual({ kind: "approved", deviceId: row.deviceId });
    expect(t.calls.filter((call) => call === "device.pair.approve")).toHaveLength(1);
    expect(t.calls).not.toContain("device.pair.reject");
  });

  it("takes one None of these match per request, and still denies it", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    expect(await t.engine.refuse(id, "none-match")).toEqual({ kind: "none-match" });
    t.advance(4 * 60_000);
    expect(await t.engine.refuse(id, "none-match")).toEqual({ kind: "not-allowed" });
    // "I didn't start this" still denies it, while it is listed and still picked for.
    await t.engine.refresh();
    expect(t.request(id).spent).toBe(true);
    expect(await t.engine.refuse(id, "not-mine")).toEqual({ kind: "denied" });
    expect(t.calls).toContain("device.pair.reject");
    // The quiet minutes run from the first pick: the refused one started none.
    const first = pendingRow();
    const u = await listed([first]);
    const firstId = first.requestId as string;
    expect(await u.engine.refuse(firstId, "none-match")).toEqual({ kind: "none-match" });
    u.advance(4 * 60_000);
    expect(await u.engine.refuse(firstId, "none-match")).toEqual({ kind: "not-allowed" });
    u.advance(60_000);
    const next = pendingRow();
    u.gw.pending = [next];
    await u.engine.refresh();
    expect(u.state().prompt).toBe(next.requestId);
  });

  it("says a removal failed only when the gateway said so, and not known when its answer is lost", async () => {
    const differing = async (remove: (t: Awaited<ReturnType<typeof listed>>) => unknown) => {
      const row = pendingRow();
      const t = await listed([row]);
      t.answers["device.pair.approve"] = () => {
        t.gw.pending = [];
        t.gw.paired = [pairedOf(row, { scopes: ["operator.admin"] })];
        return {};
      };
      t.answers["device.pair.remove"] = () => remove(t);
      return t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES]);
    };
    // The gateway refused the removal: it failed.
    expect(
      await differing(() => {
        throw new Refusal("busy");
      }),
    ).toEqual({ kind: "undo-failed", what: ["access"], message: "busy" });
    // The removal's answer was lost: it may have gone through.
    expect(
      await differing(() => {
        throw new Error("connection closed");
      }),
    ).toEqual({ kind: "undo-unknown", what: ["access"] });
    // The gateway answered, and its paired list still has the device: it failed.
    expect(await differing(() => ({}))).toEqual({
      kind: "undo-failed",
      what: ["access"],
      message: "The gateway still lists the device.",
    });
  });

  it("says no approval was sent when the read before it is lost, and refused only for the gateway's refusal", async () => {
    for (const [error, decision] of [
      [new Error("timed out"), { kind: "unread", message: "timed out" }],
      [new Refusal("missing scope"), { kind: "refused", message: "missing scope" }],
    ] as const) {
      const row = pendingRow();
      const t = await listed([row]);
      t.answers["device.pair.list"] = () => {
        throw error;
      };
      expect(
        await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES]),
      ).toEqual(decision);
      expect(t.calls).not.toContain("device.pair.approve");
    }
  });

  it("answers not fresh when the connection changes while a read under way is waited out", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const before = t.state().listedOn;
    let release = () => {};
    t.answers["device.pair.list"] = () =>
      new Promise((resolve) => {
        release = () => resolve({ pending: t.gw.pending, paired: [] });
      });
    void t.engine.refresh();
    const asked = t.real.readNow();
    await t.settle();
    // A new connection with admin reads its own list on its hello; the old read is let through.
    delete t.answers["device.pair.list"];
    t.engine.onClose();
    t.engine.onHello();
    await t.settle();
    const reads = t.calls.filter((call) => call === "device.pair.list").length;
    release();
    expect(await asked).toEqual({ fresh: false, error: null });
    // Nothing more was read for the caller, and the state is the new connection's own list.
    await t.settle();
    expect(t.calls.filter((call) => call === "device.pair.list").length).toBe(reads);
    expect(t.state().listedOn).toBeGreaterThan(before);
    expect(t.state().requests.map((each) => each.requestId)).toEqual([row.requestId]);
  });

  it("reads the list for a caller that waits, and says whether a list that new was applied", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    // A read under way is waited out, then one more is sent for the caller.
    let release = () => {};
    t.answers["device.pair.list"] = () =>
      new Promise((resolve) => {
        release = () => resolve({ pending: t.gw.pending, paired: [] });
      });
    void t.engine.refresh();
    const reads = t.calls.filter((call) => call === "device.pair.list").length;
    let done: unknown = null;
    const asked = t.real.readNow().then((read) => (done = read));
    await t.settle();
    expect(done).toBeNull();
    delete t.answers["device.pair.list"];
    release();
    await asked;
    expect(done).toEqual({ fresh: true, error: null });
    expect(t.calls.filter((call) => call === "device.pair.list").length).toBe(reads + 1);
    // A read that fails says why, and the list stays as last applied.
    t.answers["device.pair.list"] = () => {
      throw new Error("timed out");
    };
    expect(await t.real.readNow()).toEqual({ fresh: false, error: "timed out" });
    expect(t.request(row.requestId as string)).toBeDefined();
    // A reply without a waiting list isn't a list read.
    t.answers["device.pair.list"] = () => ({ paired: [] });
    expect((await t.real.readNow()).fresh).toBe(false);
    // Without admin nothing is read.
    t.setAdmin(false);
    expect(await t.real.readNow()).toEqual({ fresh: false, error: null });
  });

  it("compares and removes the paired device read once after a lost answer", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    let after = 0;
    t.answers["device.pair.approve"] = () => {
      t.gw.pending = [];
      t.gw.paired = [pairedOf(row, { scopes: ["operator.admin"] })];
      t.answers["device.pair.list"] = () => {
        // The one paired-device read; every read after it fails.
        if ((after += 1) === 1) return { pending: [], paired: t.gw.paired };
        throw new Error("timed out");
      };
      throw new Error("connection closed");
    };
    const decision = await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES]);
    // The pairing that differs is removed on that one read; the removal isn't confirmed, so
    // whether it is gone isn't known.
    expect(t.calls).toContain("device.pair.remove");
    expect(decision).toEqual({ kind: "undo-unknown", what: ["access"] });
  });

  it("confirms no removal from a read without a paired list", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.approve"] = () => {
      t.gw.pending = [];
      t.gw.paired = [pairedOf(row, { scopes: ["operator.admin"] })];
      return {};
    };
    t.answers["device.pair.remove"] = () => {
      // The gateway's next list answers without its paired devices.
      t.answers["device.pair.list"] = () => ({ pending: [] });
      return {};
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "undo-unknown",
      what: ["access"],
    });
    // An empty list is a confirmation.
    const u = await listed([row]);
    u.answers["device.pair.approve"] = () => {
      u.gw.pending = [];
      u.gw.paired = [pairedOf(row, { scopes: ["operator.admin"] })];
      return {};
    };
    u.answers["device.pair.remove"] = () => {
      u.answers["device.pair.list"] = () => ({ pending: [], paired: [] });
      return {};
    };
    expect(await u.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "undone",
      what: ["access"],
    });
  });

  it("decides nothing from a sheet an earlier connection showed", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    const sheet = t.state().listedOn;
    // Closed and connected again: the new connection reads its own list on its hello.
    t.engine.onClose();
    t.engine.onHello();
    await t.settle();
    expect(t.state().listedOn).not.toBe(sheet);
    const before = t.calls.length;
    expect(await t.engine.approve(id, codeOf(row), [...FULL_SCOPES], sheet)).toEqual({
      kind: "not-allowed",
    });
    expect(await t.engine.refuse(id, "not-mine", sheet)).toEqual({ kind: "not-allowed" });
    expect(await t.engine.refuse(id, "none-match", sheet)).toEqual({ kind: "not-allowed" });
    // Nothing was sent, and no read of its own: the spent pick and the quiet minutes untouched.
    expect(t.calls.slice(before)).toEqual([]);
    expect(t.request(id).spent).toBe(false);
    expect(t.state().prompt).toBe(id);
  });

  it("says a request decided elsewhere or expired is no longer pending", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.gw.pending = [];
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "gone",
    });
    expect(t.calls).not.toContain("device.pair.approve");
    await t.settle();
    expect(t.state().requests).toEqual([]);
    expect(await t.engine.refuse(row.requestId as string, "not-mine")).toEqual({ kind: "gone" });
  });

  it("says a request past the sixteen shown isn't among them, not that it is gone", async () => {
    const old = pendingRow(newKey(), { ts: 0 });
    const t = await listed([
      old,
      ...Array.from({ length: 16 }, (_, i) => pendingRow(newKey(), { ts: i + 1 })),
    ]);
    const id = old.requestId as string;
    expect(t.state().omitted).toBe(1);
    expect(await t.engine.approve(id, codeOf(old), [...FULL_SCOPES])).toEqual({
      kind: "not-shown",
    });
    expect(await t.engine.refuse(id, "not-mine")).toEqual({ kind: "not-shown" });
    expect(t.calls).not.toContain("device.pair.approve");
    expect(t.calls).not.toContain("device.pair.reject");
  });

  it("says the gateway's unknown requestId as no longer pending, and another refusal as it is", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.approve"] = () => {
      throw new Refusal("unknown requestId");
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "gone",
    });
    t.answers["device.pair.approve"] = () => {
      throw new Refusal("device pairing approval denied");
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "refused",
      message: "device pairing approval denied",
    });
  });

  it.each([
    ["access", { scopes: [...FULL_SCOPES, "operator.talk.secrets"] }],
    ["role", { roles: ["node", "operator"] }],
    ["key", { publicKey: newKey().publicKey }],
  ])(
    "removes a pairing whose %s differs from what was shown, and says so",
    async (what, change) => {
      const row = pendingRow();
      const t = await listed([row]);
      t.answers["device.pair.approve"] = () => {
        t.gw.pending = [];
        t.gw.paired = [pairedOf(row, change)];
        return {};
      };
      const decision = await t.engine.approve(row.requestId as string, codeOf(row), [
        ...FULL_SCOPES,
      ]);
      expect(decision).toEqual({ kind: "undone", what: [what] });
      expect(t.calls).toContain("device.pair.remove");
      expect(t.gw.paired).toEqual([]);
    },
  );

  it("says when removing a pairing that differs failed", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.approve"] = () => {
      t.gw.paired = [pairedOf(row, { tokens: [{ role: "operator", scopes: ["operator.admin"] }] })];
      return {};
    };
    t.answers["device.pair.remove"] = () => {
      throw new Refusal("not now");
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "undo-failed",
      what: ["token"],
      message: "not now",
    });
  });

  it("checks what the gateway did when the approval's answer is lost", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.approve"] = () => {
      t.gw.paired = [pairedOf(row)];
      throw new Error("connection closed");
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "approved",
      deviceId: row.deviceId,
    });
    const other = pendingRow();
    const u = await listed([other]);
    u.answers["device.pair.approve"] = () => {
      throw new Error("connection closed");
    };
    expect(
      await u.engine.approve(other.requestId as string, codeOf(other), [...FULL_SCOPES]),
    ).toEqual({ kind: "unknown" });
  });

  it.each([
    ["not-operator", { role: "node", roles: ["node"] }],
    ["not-operator", { roles: ["operator", "node"] }],
    ["repair", { isRepair: true }],
    ["unknown-scope", { scopes: ["operator.read", "operator.talk.secrets"] }],
    ["bad-key", { deviceId: "0".repeat(64) }],
  ])("lists a %s request but approves nothing for it", async (blocked, change) => {
    const row = pendingRow(newKey(), change);
    const t = await listed([row]);
    const shown = t.request(row.requestId as string);
    expect(shown.blocked).toBe(blocked);
    expect(shown.choices).toEqual([]);
    expect(await t.engine.approve(row.requestId as string, codeOf(row), shown.scopes)).toEqual({
      kind: "not-allowed",
    });
    expect(t.calls).not.toContain("device.pair.approve");
  });

  it("decides nothing on a connection without admin", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.setAdmin(false);
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    expect(await t.engine.refuse(row.requestId as string, "not-mine")).toEqual({
      kind: "not-allowed",
    });
    expect(t.calls).toEqual(["device.pair.list"]);
  });
});

describe("a connection that changes during a decision", () => {
  it("approves nothing when it changes while the request is read again", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.list"] = () => {
      t.engine.onHello();
      return { pending: [row], paired: [] };
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "interrupted",
    });
    expect(t.calls).not.toContain("device.pair.approve");
  });

  it("removes nothing when it changes while the paired device is read", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    let lists = 0;
    t.answers["device.pair.list"] = () => {
      lists += 1;
      // The second read is the paired device's, after the approval.
      if (lists === 2) t.engine.onHello();
      return {
        pending: lists === 1 ? [row] : [],
        paired: lists === 1 ? [] : [pairedOf(row, { scopes: ["operator.admin"] })],
      };
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "unknown",
    });
    expect(t.calls).not.toContain("device.pair.remove");
  });

  /** A new connection without admin: its hello reads nothing, so every later read is the decision's. */
  const reconnect = (t: Awaited<ReturnType<typeof listed>>) => {
    t.setAdmin(false);
    t.engine.onHello();
  };
  const readsAfter = (t: Awaited<ReturnType<typeof listed>>, method: string) =>
    t.calls.slice(t.calls.lastIndexOf(method) + 1).filter((call) => call === "device.pair.list");

  it("reads nothing on a new connection after the approval's answer", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.approve"] = () => {
      t.gw.paired = [pairedOf(row)];
      reconnect(t);
      return {};
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "unknown",
    });
    expect(readsAfter(t, "device.pair.approve")).toEqual([]);
  });

  it("reads nothing on a new connection after a lost answer", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.approve"] = () => {
      t.gw.paired = [pairedOf(row)];
      reconnect(t);
      throw new Error("connection closed");
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "unknown",
    });
    expect(readsAfter(t, "device.pair.approve")).toEqual([]);
  });

  it("doesn't confirm a removal on a new connection", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.approve"] = () => {
      t.gw.paired = [pairedOf(row, { scopes: ["operator.admin"] })];
      return {};
    };
    t.answers["device.pair.remove"] = () => {
      t.gw.paired = [];
      reconnect(t);
      return {};
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "undo-unknown",
      what: ["access"],
    });
    expect(readsAfter(t, "device.pair.remove")).toEqual([]);
  });

  it("adds no read of its own to a new admin connection, whose hello reads its list once", async () => {
    for (const step of ["device.pair.approve", "device.pair.reject"] as const) {
      const row = pendingRow();
      const t = await listed([row]);
      t.answers[step] = () => {
        t.gw.pending = [];
        t.gw.paired = step === "device.pair.approve" ? [pairedOf(row)] : [];
        t.engine.onHello();
        return {};
      };
      const id = row.requestId as string;
      if (step === "device.pair.approve") await t.engine.approve(id, codeOf(row), [...FULL_SCOPES]);
      else await t.engine.refuse(id, "not-mine");
      await t.settle();
      // The hello's own read, and nothing the stale decision asked for: none queued either.
      expect(readsAfter(t, step)).toEqual(["device.pair.list"]);
      expect(t.delays()).toEqual([]);
      await t.fire();
      expect(readsAfter(t, step)).toEqual(["device.pair.list"]);
    }
  });

  it("checks and removes nothing on another connection than the approval's", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.approve"] = () => {
      t.gw.paired = [pairedOf(row, { scopes: ["operator.admin"] })];
      t.engine.onHello();
      return {};
    };
    expect(await t.engine.approve(row.requestId as string, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "unknown",
    });
    expect(t.calls).not.toContain("device.pair.remove");
  });
});

describe("the waiting requests", () => {
  it("keeps the newest sixteen of twenty, counts the rest, and opens none by itself", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => pendingRow(newKey(), { ts: i }));
    const t = await listed(rows);
    expect(MAX_DEVICE_REQUESTS).toBe(16);
    expect(t.state().requests.map((each) => each.at)).toEqual(
      Array.from({ length: 16 }, (_, i) => 19 - i),
    );
    expect(t.state().omitted).toBe(4);
    expect(t.state().prompt).toBeNull();
  });

  it("opens the only one by itself, once, in the first window that takes it", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    expect(t.state().prompt).toBe(id);
    expect(t.engine.takePrompt(id)).toBe(true);
    expect(t.engine.takePrompt(id)).toBe(false);
    await t.engine.refresh();
    expect(t.state().prompt).toBeNull();
  });

  it("doesn't open by itself the request a denied device's last retry files", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    expect(await t.engine.refuse(row.requestId as string, "not-mine")).toEqual({ kind: "denied" });
    await t.settle();
    // The device's next connect learns of the denial, and files one more request as it stops.
    t.gw.pending = [{ ...row, requestId: "req-again" }];
    await t.engine.refresh();
    expect(t.state().requests.map((each) => each.requestId)).toEqual(["req-again"]);
    expect(t.state().prompt).toBeNull();
    // Five minutes on, a request from it opens by itself again.
    t.advance(5 * 60_000);
    await t.engine.refresh();
    expect(t.state().prompt).toBe("req-again");
  });

  it("brings the 30-second read forward for an event", async () => {
    const t = await listed([pendingRow()]);
    expect(t.delays()).toEqual([30_000]);
    t.advance(5_000);
    t.engine.onEvent("device.pair.requested", { requestId: "new" });
    expect(t.delays()).toEqual([0]);
  });

  it("takes no pick while more requests wait than are shown, and says so", async () => {
    const rows = Array.from({ length: 17 }, (_, i) => pendingRow(newKey(), { ts: i }));
    const t = await listed(rows);
    expect(t.state().omitted).toBe(1);
    for (const shown of t.state().requests) {
      expect(shown.blocked).toBe("too-many");
      expect(shown.choices).toEqual([]);
    }
    const newest = rows[16]!;
    expect(
      await t.engine.approve(newest.requestId as string, codeOf(newest), [...FULL_SCOPES]),
    ).toEqual({ kind: "not-allowed" });
    expect(await t.engine.refuse(newest.requestId as string, "none-match")).toEqual({
      kind: "not-allowed",
    });
    // Denying is how the hidden ones come into view.
    expect(await t.engine.refuse(newest.requestId as string, "not-mine")).toEqual({
      kind: "denied",
    });
    await t.engine.refresh();
    expect(t.state().omitted).toBe(0);
    expect(t.state().requests.every((each) => each.blocked === null)).toBe(true);
    expect(t.calls).not.toContain("device.pair.approve");
  });

  it("takes no None of these match on a blocked request, whatever its reason", async () => {
    const spent = Array.from({ length: 16 }, (_, i) => pendingRow(newKey(), { ts: i }));
    const t = await listed(spent);
    for (const row of spent) await t.engine.refuse(row.requestId as string, "none-match");
    const machine = pendingRow(newKey(), { ts: 100, role: "node", roles: ["node"] });
    t.gw.pending = [...spent, machine];
    await t.engine.refresh();
    expect(t.request(machine.requestId as string).blocked).toBe("not-operator");
    expect(await t.engine.refuse(machine.requestId as string, "none-match")).toEqual({
      kind: "not-allowed",
    });
    expect(t.request(machine.requestId as string).spent).toBe(false);
  });

  it("keeps a collision blocked for as long as either request waits, whichever survives", async () => {
    for (const survivor of [0, 1]) {
      const pair = [pendingRow(), pendingRow()];
      const ids = pair.map((row) => row.requestId as string);
      const t = await listed(pair, { sameCode: ids });
      expect(t.state().requests.map((each) => each.blocked)).toEqual(["same-code", "same-code"]);
      const kept = pair[survivor]!;
      t.gw.pending = [kept];
      await t.engine.refresh();
      expect(t.request(kept.requestId as string).blocked).toBe("same-code");
      expect(
        await t.engine.approve(kept.requestId as string, codeOf(kept), [...FULL_SCOPES]),
      ).toEqual({ kind: "not-allowed" });
      await t.settle();
      // Deny, then the device asks again: a new id is a new request, with nothing against it.
      expect(await t.engine.refuse(kept.requestId as string, "not-mine")).toEqual({
        kind: "denied",
      });
      await t.settle();
      const again = { ...kept, requestId: `${kept.requestId as string}-again` };
      t.gw.pending = [again];
      await t.engine.refresh();
      expect(t.request(again.requestId).blocked).toBeNull();
    }
  });

  it("blocks every request once more collisions are seen than it keeps, until none waits", async () => {
    const many = Array.from({ length: MAX_COLLIDED + 1 }, (_, i) =>
      pendingRow(newKey(), { ts: i }),
    );
    const t = await listed(many, { sameCode: many.map((row) => row.requestId as string) });
    const fresh = pendingRow(newKey(), { ts: 500 });
    t.gw.pending = [fresh];
    await t.engine.refresh();
    expect(t.request(fresh.requestId as string).blocked).toBe("same-code");
    t.gw.pending = [];
    await t.engine.refresh();
    t.gw.pending = [fresh];
    await t.engine.refresh();
    expect(t.request(fresh.requestId as string).blocked).toBeNull();
  });

  it("blocks two waiting requests that show the same code, one of them past the sixteen", async () => {
    const twin = pendingRow(newKey(), { ts: 100 });
    const rows = [
      twin,
      ...Array.from({ length: 15 }, (_, i) => pendingRow(newKey(), { ts: 50 + i })),
      // The same key and id again, oldest: it shows the same code, and is past the sixteen.
      { ...twin, ts: 0 },
    ];
    const t = await listed(rows);
    expect(t.state().omitted).toBe(1);
    const shown = t.state().requests.find((each) => each.at === 100)!;
    expect(shown.blocked).toBe("same-code");
    expect(shown.choices).toEqual([]);
    expect(
      await t.engine.approve(twin.requestId as string, codeOf(twin), [...FULL_SCOPES]),
    ).toEqual({
      kind: "not-allowed",
    });
    t.gw.pending = [twin, { ...twin, ts: 0 }];
    await t.engine.refresh();
    expect(t.state().requests.map((each) => each.blocked)).toEqual(["same-code", "same-code"]);
  });

  it("keeps a pick spent while its request is past the sixteen shown", async () => {
    const old = pendingRow(newKey(), { ts: 0 });
    const t = await listed([old]);
    expect(await t.engine.refuse(old.requestId as string, "none-match")).toEqual({
      kind: "none-match",
    });
    t.gw.pending = [
      old,
      ...Array.from({ length: 16 }, (_, i) => pendingRow(newKey(), { ts: i + 1 })),
    ];
    await t.engine.refresh();
    expect(t.state().omitted).toBe(1);
    t.gw.pending = [old];
    await t.engine.refresh();
    expect(t.request(old.requestId as string).spent).toBe(true);
  });

  it("keeps what a device reports whole in the state, up to its bound", async () => {
    const origin = `https://${"\u{1F600}".repeat(56)}`;
    const t = await listed([
      pendingRow(newKey(), { browserOrigin: origin, displayName: "a".repeat(64) }),
    ]);
    const kept = enforceState({ ...initialState, deviceRequests: t.state() }).deviceRequests!;
    expect(kept.requests[0]!.origin).toBe(origin);
    expect(kept.requests[0]!.name).toBe("a".repeat(64));
  });

  it("opens no sheet by itself for any device for five minutes after a refusal or a wrong pick", async () => {
    for (const refusal of ["not-mine", "none-match", "wrong"] as const) {
      const first = pendingRow();
      const t = await listed([first]);
      const id = first.requestId as string;
      if (refusal === "wrong") await t.engine.approve(id, wrongOf(t, first), [...FULL_SCOPES]);
      else await t.engine.refuse(id, refusal);
      await t.settle();
      expect(t.state().prompt).toBeNull();
      // Another key's request, the only one waiting: listed, not opened by itself.
      const next = pendingRow();
      t.gw.pending = [next];
      await t.engine.refresh();
      expect(t.state().requests.map((each) => each.requestId)).toEqual([next.requestId]);
      expect(t.state().prompt).toBeNull();
      t.advance(5 * 60_000);
      await t.engine.refresh();
      expect(t.state().prompt).toBe(next.requestId);
    }
  });

  it("publishes no failure older than a list a decision read, and reads that list again in 30 seconds", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const id = row.requestId as string;
    t.answers["device.pair.list"] = async () => {
      // A background read, sent first, fails last.
      await new Promise<void>((resolve) => (failRead = resolve));
      throw new Error("timed out");
    };
    let failRead: () => void = () => {};
    void t.engine.refresh();
    await t.settle();
    // The decision's read, sent later, answers first: a good list in which the request now
    // shares its code, so nothing is approved and nothing more is read.
    t.answers["device.pair.list"] = () => ({ pending: [row, { ...row, ts: 0 }], paired: [] });
    expect(await t.engine.approve(id, codeOf(row), [...FULL_SCOPES])).toEqual({
      kind: "not-allowed",
    });
    const shown = t.state();
    failRead();
    await t.settle();
    expect(t.state()).toBe(shown);
    expect(t.state().error).toBeNull();
    // Not the failure's retry: the re-read of the list the decision applied, so none expires shown.
    expect(t.delays()).toEqual([30_000]);
  });

  it("tries a reply without a pending list again like a failed read, keeping the list shown", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    const shown = t.state();
    t.answers["device.pair.list"] = () => ({ paired: [] });
    const waits: Array<number | undefined> = [];
    for (let i = 0; i < 8; i += 1) {
      waits.push(...t.delays());
      await t.fire();
    }
    expect(waits).toEqual([30_000, 1_000, 4_000, 16_000, 64_000]);
    expect(t.state()).toBe(shown);
  });

  it("drops the 30-second read when Machines' read finds none waiting, never an event's", async () => {
    const t = await listed([pendingRow()]);
    expect(t.delays()).toEqual([30_000]);
    t.gw.pending = [];
    await t.engine.listDevices();
    expect(t.state().requests).toEqual([]);
    expect(t.delays()).toEqual([]);
    // An event's read stays: the empty list may have been sent before the event.
    t.advance(5_000);
    t.engine.onEvent("device.pair.requested", { requestId: "new" });
    await t.engine.listDevices();
    expect(t.delays()).toEqual([0]);
  });

  it("keeps a failed read's retry that an event joined, though Machines' read then finds none waiting", async () => {
    const t = await listed([pendingRow()]);
    t.answers["device.pair.list"] = () => {
      throw new Error("timed out");
    };
    await t.fire();
    expect(t.delays()).toHaveLength(1);
    // Inside the retry's gap, so the event's read is the retry already armed.
    t.engine.onEvent("device.pair.requested", { requestId: "new" });
    t.answers["device.pair.list"] = () => ({ pending: [], paired: [] });
    await t.engine.listDevices();
    expect(t.delays()).toHaveLength(1);
  });

  it("keeps a failed event read's retry when Machines' older list with none waiting arrives after it", async () => {
    const t = await listed([]);
    let machines: (value: unknown) => void = () => {};
    t.answers["device.pair.list"] = () => new Promise((resolve) => (machines = resolve));
    // Machines' read is out when a device asks to pair, and the event's read fails.
    const opened = t.engine.listDevices();
    t.answers["device.pair.list"] = () => {
      throw new Error("timed out");
    };
    t.engine.onEvent("device.pair.requested", { requestId: "new" });
    await t.fire();
    expect(t.delays()).toEqual([1_000]);
    // Machines' list, sent before the request, finds none waiting: the retry stays to show it.
    machines({ pending: [], paired: [] });
    await opened;
    expect(t.delays()).toEqual([1_000]);
  });

  it("keeps a failed event read's retry that a sooner 30-second read replaced, though a list with none waiting comes after", async () => {
    const t = await listed([]);
    t.answers["device.pair.list"] = () => {
      throw new Error("timed out");
    };
    t.engine.onEvent("device.pair.requested", { requestId: "new" });
    // The event's read fails, and its retries move out to 64 seconds.
    for (let i = 0; i < 4; i += 1) await t.fire();
    expect(t.delays()).toEqual([64_000]);
    // Two of Machines' reads overlap: one finds a request, and a later one, as old as the event,
    // finds none.
    const replies: Array<(value: unknown) => void> = [];
    t.answers["device.pair.list"] = () => new Promise((resolve) => replies.push(resolve));
    const first = t.engine.listDevices();
    const second = t.engine.listDevices();
    replies[0]!({ pending: [pendingRow()], paired: [] });
    await first;
    expect(t.delays()).toEqual([30_000]);
    replies[1]!({ pending: [], paired: [] });
    await second;
    // The sooner read keeps the retry's reason: a list with none waiting doesn't end it.
    expect(t.delays()).toEqual([30_000]);
  });

  it("stops after four retries, keeping the last list read, though requests were waiting", async () => {
    const row = pendingRow();
    const t = await listed([row]);
    t.answers["device.pair.list"] = () => {
      throw new Error("timed out");
    };
    const waits: Array<number | undefined> = [];
    for (let i = 0; i < 8; i += 1) {
      waits.push(...t.delays());
      await t.fire();
    }
    // The 30-second read, then the four retries, then nothing until an event, hello or refresh.
    expect(waits).toEqual([30_000, 1_000, 4_000, 16_000, 64_000]);
    expect(t.delays()).toEqual([]);
    // What the person sees: the last list read, and the read's failure.
    expect(t.state()).toMatchObject({ error: "timed out" });
    expect(t.state().requests.map((each) => each.requestId)).toEqual([row.requestId]);
  });

  it("tries a failed read again, four times, each four times later, and polls no empty list", async () => {
    const row = pendingRow();
    const t = setup({ pending: [row] });
    let fail = true;
    t.answers["device.pair.list"] = () => {
      if (fail) throw new Error("timed out");
      return { pending: [row], paired: [] };
    };
    // A request already waiting when the admin connects, and the first read fails.
    t.engine.onHello();
    await t.settle();
    expect(t.state()).toMatchObject({ requests: [], error: "timed out" });
    expect(t.delays()).toEqual([1_000]);
    fail = false;
    await t.fire();
    expect(t.state().requests.map((each) => each.requestId)).toEqual([row.requestId]);
    // A read that keeps failing is tried four times, then left to an event or a refresh.
    const u = setup();
    u.answers["device.pair.list"] = () => {
      throw new Error("timed out");
    };
    u.engine.onHello();
    await u.settle();
    const waits: Array<number | undefined> = [];
    for (let i = 0; i < 6; i += 1) {
      waits.push(...u.delays());
      await u.fire();
    }
    expect(waits).toEqual([1_000, 4_000, 16_000, 64_000]);
    expect(u.calls.filter((call) => call === "device.pair.list")).toHaveLength(5);
    // A read that succeeds with nothing waiting sets no timer.
    const v = await listed([]);
    expect(v.delays()).toEqual([]);
  });

  it("reads a burst of events once", async () => {
    const t = await listed([]);
    for (let i = 0; i < 5; i += 1)
      t.engine.onEvent("device.pair.requested", { requestId: `r${i}` });
    t.gw.pending = [pendingRow()];
    await t.fire();
    expect(t.calls.filter((call) => call === "device.pair.list")).toHaveLength(2);
    expect(t.state().requests).toHaveLength(1);
  });

  it("cleans and bounds what a device reports, and marks the gateway's address apart", async () => {
    const row = pendingRow(newKey(), {
      displayName: `Pip\u202e's\u0000 ${"x".repeat(200)}`,
      platform: undefined,
      remoteIp: undefined,
    });
    const t = await listed([row]);
    const shown = t.request(row.requestId as string);
    expect(shown.name).toMatch(/^Pip 's x+$/);
    expect(shown.name!.length).toBe(64);
    expect(shown.platform).toBeNull();
    expect(shown.remoteIp).toBeNull();
  });

  it("notices a request on a connection without admin, until it ends or expires", async () => {
    const t = setup({ admin: false, pairing: true });
    t.engine.onHello();
    t.engine.onEvent("device.pair.requested", { requestId: "a" });
    t.engine.onEvent("device.pair.requested", { requestId: "b" });
    expect(t.state()).toMatchObject({ access: "notice", noticed: 2, requests: [] });
    t.engine.onEvent("device.pair.resolved", { requestId: "a" });
    expect(t.state().noticed).toBe(1);
    // The notice ends when its five minutes are up, with no event needed.
    t.advance(5 * 60_000);
    await t.fire();
    expect(t.state()).toMatchObject({ access: "none", noticed: 0 });
    expect(t.calls).toEqual([]);
  });

  it("forgets the list when the connection closes", async () => {
    const t = await listed([pendingRow()]);
    t.engine.onClose();
    expect(t.state()).toMatchObject({ access: "none", requests: [] });
  });
});

describe("a paired device asking for more (F-621)", () => {
  const READ = ["operator.read"];
  const FOUR = ["operator.read", "operator.write", "operator.approvals", "operator.questions"];

  /**
   * A gateway with a device paired to `holds` that asks for `asks` (the whole set, as both
   * OpenClaw versions list it). Approving adds what it asks to what it holds and makes its token
   * anew, as the gateway does; `grant` replaces what the approval leaves it holding.
   */
  async function asking(
    options: {
      holds?: string[];
      asks?: string[];
      paired?: Row;
      row?: Row;
      grant?: (device: Row) => Row;
      admin?: boolean;
    } = {},
  ) {
    const key = newKey();
    const holds = options.holds ?? READ;
    const row = pendingRow(key, {
      isRepair: true,
      scopes: options.asks ?? FOUR,
      displayName: "Pip's phone",
      platform: "ios",
      ...options.row,
    });
    const device = pairedOf(
      { ...row, scopes: holds },
      { displayName: "Pip's phone", ...options.paired },
    );
    const t = setup({ pending: [row], admin: options.admin ?? true });
    t.gw.paired.push(device);
    t.answers["device.pair.approve"] = (params) => {
      const found = t.gw.pending.find((each) => each.requestId === params.requestId);
      if (!found) throw new Refusal("unknown requestId");
      t.gw.pending = t.gw.pending.filter((each) => each !== found);
      const at = t.gw.paired.findIndex((each) => each.deviceId === found.deviceId);
      const before = t.gw.paired[at]!;
      const scopes = [...new Set([...(before.scopes as string[]), ...(found.scopes as string[])])];
      const after = { ...before, scopes, tokens: [{ role: "operator", scopes, rotatedAtMs: 2 }] };
      t.gw.paired[at] = options.grant ? options.grant(after) : after;
      return { requestId: params.requestId };
    };
    t.engine.onHello();
    await t.settle();
    const id = row.requestId as string;
    /** Approve, as a sheet showing the request as now published would press it, with `change`. */
    const more = (change: Partial<ShownRequest> = {}, listedOn?: number) =>
      t.real.approveMore(
        id,
        { ...shownRequest(t.request(id)), ...change },
        listedOn ?? t.state().listedOn,
      );
    return { ...t, row, device, id, more };
  }

  it("F-621: shows what it holds beside what it asks to add, with no code to pick", async () => {
    const t = await asking();
    const shown = t.request(t.id);
    expect(shown).toMatchObject({
      repair: true,
      blocked: null,
      choices: [],
      paired: { name: "Pip's phone", nameReported: true, scopes: READ },
    });
    expect(addedScopes(shown)).toEqual(
      ["operator.write", "operator.approvals", "operator.questions"].sort(),
    );
    expect(t.calls).toEqual(["device.pair.list"]);
  });

  it("F-621: names it by the name given it on the gateway, unmarked, before its own report", async () => {
    const t = await asking({ paired: { operatorLabel: "Kitchen iPad" } });
    expect(t.request(t.id).paired).toMatchObject({ name: "Kitchen iPad", nameReported: false });
  });

  it("F-621: approves exactly what was shown, then reads it holding exactly both", async () => {
    const t = await asking();
    expect(await t.more()).toEqual({
      kind: "access-approved",
      deviceId: t.row.deviceId,
      holds: [...FOUR].sort(),
    });
    expect(t.calls).toEqual([
      "device.pair.list",
      "device.pair.list",
      "device.pair.approve",
      "device.pair.list",
      "device.pair.list",
    ]);
  });

  it.each<[DeviceRequestBlock, { holds?: string[]; asks?: string[]; paired?: Row }]>([
    ["asks-settings", { asks: [...FOUR, "operator.admin"] }],
    ["asks-pairing", { asks: [...FOUR, "operator.pairing"] }],
    ["asks-settings", { holds: ["operator.read", "operator.admin"] }],
    ["unknown-scope", { asks: [...FOUR, "operator.talk.secrets"] }],
    ["paired-beyond", { paired: { roles: ["operator", "node"] } }],
    [
      "paired-beyond",
      {
        paired: {
          tokens: [
            { role: "operator", scopes: READ },
            { role: "node", scopes: [] },
          ],
        },
      },
    ],
    ["bad-key", { paired: { publicKey: newKey().publicKey } }],
    ["repair", { paired: { deviceId: "f".repeat(64) } }],
    ["repair", { paired: { tokens: [{ role: "operator", scopes: FOUR }] } }],
    ["repair", { paired: { scopes: undefined } }],
    ["repair", { paired: { tokens: [{ role: "operator" }] } }],
    ["nothing-new", { holds: FOUR, asks: ["operator.read", "operator.write"] }],
  ])("F-621: shows a %s request but approves nothing for it", async (blocked, change) => {
    const t = await asking(change);
    const shown = t.request(t.id);
    expect(shown.blocked).toBe(blocked);
    expect(shown.choices).toEqual([]);
    expect(await t.more()).toEqual({ kind: "not-allowed" });
    expect(t.calls).not.toContain("device.pair.approve");
    // "I didn't start this" still denies it.
    expect(await t.engine.refuse(t.id, "not-mine")).toEqual({ kind: "denied" });
  });

  it("F-621: a paired row or its token that lists no scopes shows nothing as held, and isn't approved", async () => {
    const bare = await asking({ paired: { scopes: undefined } });
    expect(bare.request(bare.id)).toMatchObject({ blocked: "repair", paired: null });
    const tokenless = await asking({ paired: { tokens: [{ role: "operator" }] } });
    expect(tokenless.request(tokenless.id).blocked).toBe("repair");
    // Neither lists any: read as two empty lists they would agree, on a baseline nobody read.
    const neither = await asking({ paired: { scopes: undefined, tokens: [{ role: "operator" }] } });
    expect(neither.request(neither.id)).toMatchObject({ blocked: "repair", paired: null });
    for (const t of [bare, tokenless, neither]) {
      expect(await t.more()).toEqual({ kind: "not-allowed" });
      expect(t.calls).not.toContain("device.pair.approve");
    }
  });

  it("F-621: shows nothing it holds when the list's reply had no paired devices", async () => {
    const t = await asking();
    t.answers["device.pair.list"] = () => ({ pending: t.gw.pending });
    await t.engine.refresh();
    expect(t.request(t.id)).toMatchObject({ blocked: "repair", paired: null });
    expect(await t.more({ holds: READ, scopes: [...READ, "operator.write"] })).toEqual({
      kind: "not-allowed",
    });
    expect(t.calls).not.toContain("device.pair.approve");
  });

  it("F-621: takes no code and no None of these match", async () => {
    const t = await asking();
    const code = codeOf(t.row);
    expect(await t.engine.approve(t.id, code, t.request(t.id).scopes)).toEqual({
      kind: "not-allowed",
    });
    expect(await t.engine.refuse(t.id, "none-match")).toEqual({ kind: "not-allowed" });
    expect(t.calls).not.toContain("device.pair.approve");
    expect(t.request(t.id).spent).toBe(false);
  });

  it.each([
    [
      "it asks for more",
      (t: Asking) => (t.gw.pending[0]!.scopes = [...FOUR, "operator.admin"]),
      ["access"],
    ],
    [
      "it asks for less",
      (t: Asking) => (t.gw.pending[0]!.scopes = ["operator.read", "operator.write"]),
      ["access"],
    ],
    [
      "it holds more now",
      (t: Asking) => setHeld(t, ["operator.read", "operator.write"]),
      ["current access"],
    ],
    ["its key", (t: Asking) => (t.gw.pending[0]!.publicKey = newKey().publicKey), ["key"]],
    ["its pairing is gone", (t: Asking) => (t.gw.paired = []), ["current access"]],
  ])(
    "F-621: approves nothing when %s between the sheet and the press, and says what changed",
    async (_, change, what) => {
      const t = await asking();
      change(t);
      expect(await t.more()).toEqual({ kind: "changed", what });
      expect(t.calls).not.toContain("device.pair.approve");
    },
  );

  it.each([
    [
      "its pairing's key changed",
      (t: Asking) => (t.gw.paired[0] = { ...t.gw.paired[0]!, publicKey: newKey().publicKey }),
      ["key"],
    ],
    [
      "it holds a second live token",
      (t: Asking) =>
        (t.gw.paired[0] = {
          ...t.gw.paired[0]!,
          tokens: [
            { role: "operator", scopes: READ },
            { role: "node", scopes: [] },
          ],
        }),
      ["role"],
    ],
    [
      "its token holds other than its pairing",
      (t: Asking) =>
        (t.gw.paired[0] = { ...t.gw.paired[0]!, tokens: [{ role: "operator", scopes: FOUR }] }),
      ["current access"],
    ],
  ])(
    "F-621: approves nothing when %s between the sheet and the press, its scopes unchanged, and says so",
    async (_, change, what) => {
      const t = await asking();
      change(t);
      expect(t.gw.paired[0]!.scopes).toEqual(READ);
      expect(await t.more()).toEqual({ kind: "changed", what });
      expect(t.calls).not.toContain("device.pair.approve");
    },
  );

  it.each([
    [
      "its key and device",
      (t: Asking) => {
        // Another device, itself paired to read, under the same request id: unblocked here.
        const other = newKey();
        t.gw.pending[0] = { ...t.gw.pending[0]!, ...other };
        t.gw.paired.push(pairedOf({ ...t.gw.pending[0]!, scopes: READ }));
      },
      ["key"],
    ],
    [
      "its role",
      (t: Asking) => (t.gw.pending[0] = { ...t.gw.pending[0]!, roles: ["operator", "node"] }),
      ["role"],
    ],
    [
      "its origin, past where it is cut for display",
      (t: Asking) => (t.gw.pending[0] = { ...t.gw.pending[0]!, browserOrigin: `${LONG_ORIGIN}b` }),
      ["origin"],
    ],
  ] as const)(
    "F-621: a press is bound to the row the sheet showed: a refresh under it that changes %s sends nothing and names it",
    async (_, change, what) => {
      const t = await asking({ row: { browserOrigin: `${LONG_ORIGIN}a` } });
      // What the open sheet showed, before the host read the list again.
      const showed = shownRequest(t.request(t.id));
      change(t);
      await t.engine.refresh();
      await t.settle();
      const listed = t.calls.length;
      expect(await t.real.approveMore(t.id, showed, t.state().listedOn)).toEqual({
        kind: "changed",
        what,
      });
      expect(t.calls.slice(listed)).not.toContain("device.pair.approve");
    },
  );

  it("F-621: approves nothing when the press carries other lists than the sheet was shown", async () => {
    const t = await asking();
    expect(await t.more({ scopes: ["operator.read", "operator.write"] })).toEqual({
      kind: "changed",
      what: ["access"],
    });
    expect(await t.more({ holds: FOUR })).toEqual({
      kind: "changed",
      what: ["current access"],
    });
    expect(t.calls).toEqual(["device.pair.list"]);
  });

  it("F-621: says the request is no longer pending when it was decided elsewhere", async () => {
    const t = await asking();
    t.gw.pending = [];
    expect(await t.more()).toEqual({ kind: "gone" });
    expect(t.calls).not.toContain("device.pair.approve");
  });

  it.each([
    ["more", (d: Row) => withHeld(d, [...FOUR, "operator.admin"]), ["access", "token"]],
    ["less", (d: Row) => withHeld(d, READ), ["access", "token"]],
    [
      "another token",
      (d: Row) => ({ ...d, tokens: [{ role: "operator", scopes: READ }] }),
      ["token"],
    ],
    ["another key", (d: Row) => ({ ...d, publicKey: newKey().publicKey }), ["key"]],
    ["another role", (d: Row) => ({ ...d, roles: ["operator", "node"] }), ["role"]],
  ])(
    "F-621: says what differs when the gateway left it holding %s than shown, and removes nothing",
    async (_, grant, what) => {
      const t = await asking({ grant });
      const decision = await t.more();
      expect(decision).toMatchObject({ kind: "access-differs", deviceId: t.row.deviceId, what });
      expect(t.calls).not.toContain("device.pair.remove");
      expect(t.gw.paired).toHaveLength(1);
    },
  );

  it("F-621: reads a lost answer back once, and sends no second approval", async () => {
    for (const [granted, kind] of [
      [true, "access-approved"],
      [false, "unknown"],
    ] as const) {
      const t = await asking();
      const approve = t.answers["device.pair.approve"]!;
      t.answers["device.pair.approve"] = (params) => {
        if (granted) approve(params);
        throw new Error("connection lost");
      };
      expect((await t.more()).kind).toBe(kind);
      expect(t.calls.filter((call) => call === "device.pair.approve")).toHaveLength(1);
      // The request stays taken until it leaves the list: no second approval goes from here.
      if (!granted) {
        expect(await t.more()).toEqual({ kind: "not-allowed" });
        expect(t.calls.filter((call) => call === "device.pair.approve")).toHaveLength(1);
      }
    }
    const other = await asking({ grant: (d) => withHeld(d, READ.concat("operator.write")) });
    const approve = other.answers["device.pair.approve"]!;
    other.answers["device.pair.approve"] = (params) => {
      approve(params);
      throw new Error("connection lost");
    };
    expect(await other.more()).toMatchObject({
      kind: "access-differs",
      what: ["access", "token"],
    });
    expect(other.calls).not.toContain("device.pair.remove");
  });

  it("F-621: a second live operator token after the approval differs, and nothing is removed", async () => {
    const t = await asking({
      grant: (d) => ({
        ...d,
        tokens: [
          { role: "operator", scopes: d.scopes },
          { role: "operator", scopes: d.scopes },
        ],
      }),
    });
    expect(await t.more()).toEqual({
      kind: "access-differs",
      deviceId: t.row.deviceId,
      what: ["token"],
      holds: null,
    });
    expect(t.calls).not.toContain("device.pair.remove");
    expect(t.gw.paired).toHaveLength(1);
  });

  it("F-621: what the device can do is its token's, never its pairing's list", async () => {
    // The pairing says the four; its one live token holds read alone.
    const t = await asking({
      grant: (d) => ({ ...d, tokens: [{ role: "operator", scopes: READ }] }),
    });
    expect(await t.more()).toEqual({
      kind: "access-differs",
      deviceId: t.row.deviceId,
      what: ["token"],
      holds: READ,
    });
  });

  it("F-621: starts one approval for two quick presses", async () => {
    const t = await asking();
    const [first, second] = await Promise.all([t.more(), t.more()]);
    expect([first.kind, second.kind].sort()).toEqual(["access-approved", "not-allowed"]);
    expect(t.calls.filter((call) => call === "device.pair.approve")).toHaveLength(1);
  });

  it("F-621: decides nothing on a connection without full control", async () => {
    const t = await asking();
    t.setAdmin(false);
    expect(await t.more()).toEqual({ kind: "not-allowed" });
    expect(t.calls).toEqual(["device.pair.list"]);
    // Such a connection lists nothing at all: it sees what it saw before.
    const u = await asking({ admin: false });
    expect(u.state()).toMatchObject({ access: "none", requests: [] });
    expect(u.calls).toEqual([]);
  });

  it("F-621: decides nothing on a list an earlier connection published", async () => {
    const t = await asking();
    const listedOn = t.state().listedOn;
    t.engine.onClose();
    t.engine.onHello();
    await t.settle();
    const calls = t.calls.length;
    expect(await t.more({}, listedOn)).toEqual({ kind: "not-allowed" });
    expect(t.calls.slice(calls)).toEqual([]);
  });

  it("F-621: a denial starts the quiet minutes, as for a first pairing", async () => {
    const t = await asking();
    expect(t.state().prompt).toBe(t.id);
    expect(await t.engine.refuse(t.id, "not-mine")).toEqual({ kind: "denied" });
    t.gw.pending = [pendingRow(newKey(), { isRepair: true, scopes: FOUR, requestId: "req-next" })];
    t.gw.paired.push(pairedOf({ ...t.gw.pending[0]!, scopes: READ }));
    await t.engine.refresh();
    expect(t.state().prompt).toBeNull();
  });

  it("F-621: keeps what it holds within the state's bounds", async () => {
    const t = await asking({
      paired: { displayName: `Pip‮ ${"x".repeat(200)}` },
    });
    const kept = enforceState({ ...initialState, deviceRequests: t.state() }).deviceRequests!;
    expect(kept.requests[0]!.paired!.name!.length).toBe(64);
    expect(kept.requests[0]!.paired!.scopes).toEqual(READ);
  });
});

type Asking = { gw: { pending: Row[]; paired: Row[] } };
/** An origin longer than the 64 characters a sheet shows of it. */
const LONG_ORIGIN = `https://${"x".repeat(80)}.example/`;
const withHeld = (device: Row, scopes: string[]): Row => ({
  ...device,
  scopes,
  tokens: [{ role: "operator", scopes }],
});
const setHeld = (t: Asking, scopes: string[]) => {
  t.gw.paired[0] = withHeld(t.gw.paired[0]!, scopes);
};
