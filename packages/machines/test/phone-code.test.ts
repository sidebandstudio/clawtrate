// phoneCode against a made-up transport: each state by its own cause, the one command it runs, and
// that the code is in the one field of `made` and nowhere else.
import { describe, expect, it } from "vitest";
import { makeEngineKey, phoneCode } from "../src/connect.ts";
import type { Answer, PhoneCodeResult } from "../src/transport.ts";
import { fakeTransport, stopped } from "./fake.ts";
import {
  CODE,
  ENGINE_ID,
  ENGINE_KEY,
  EXPIRES,
  PHONE_HOST,
  PHONE_PAIR,
  tailnetName,
} from "./fixtures.ts";

const json = (value: unknown, more: Partial<Answer> = {}): Partial<Answer> => ({
  stdout: `${JSON.stringify(value)}\n`,
  ...more,
});
const made = (host: unknown, more: Record<string, unknown> = {}) =>
  json({ code: CODE, host, expiresAt: EXPIRES, ...more });
const refused = (word: string) => json({ refused: word }, { code: 1 });

/** The box answers `pair --json` with `pair`, and nothing else is there to run. */
const box = (pair: Partial<Answer>) => fakeTransport({ run: { [PHONE_PAIR]: pair } });

/** What the transport was given: every call's arguments. */
const given = (transport: ReturnType<typeof fakeTransport>) =>
  transport.calls.map((call) => JSON.stringify(call.args));

/** Everything of a result a person or a log could see, but its `code` field. */
const allBut = (result: PhoneCodeResult) =>
  JSON.stringify(result, (key, value: unknown) => (key === "code" ? undefined : value));

describe("phoneCode", () => {
  it("makes a code for the box's Tailscale address with its one command", async () => {
    const transport = box(made(PHONE_HOST, { extra: "ignored" }));
    expect(await phoneCode(transport, "studio")).toEqual({
      state: "made",
      code: CODE,
      expiresAt: EXPIRES,
      phone: { host: PHONE_HOST, port: 443 },
    });
    const runs = transport.calls.map((call) => [call.method, call.args[0], call.args[1]]);
    expect(runs).toEqual([["run", "studio", PHONE_PAIR]]);
    expect(PHONE_PAIR).toContain("pair --tailscale --json");
    expect(PHONE_PAIR).not.toContain("--host");
    expect(PHONE_PAIR).not.toContain("--here");
  });

  it("passes on the code's id when the engine gives one, and makes the code without it from an older engine", async () => {
    const codeId = "3f2b8c1e-5d4a-4e6f-9a7b-0c1d2e3f4a5b";
    expect(await phoneCode(box(made(PHONE_HOST, { codeId })), "studio")).toEqual({
      state: "made",
      code: CODE,
      expiresAt: EXPIRES,
      phone: { host: PHONE_HOST, port: 443 },
      codeId,
    });
    const older = await phoneCode(box(made(PHONE_HOST)), "studio");
    expect(older).toMatchObject({ state: "made", code: CODE });
    expect(older).not.toHaveProperty("codeId");
    // One that is not an id the engine makes is not passed on as one.
    for (const bad of [CODE, "", "3F2B8C1E-5D4A-4E6F-9A7B-0C1D2E3F4A5B", 42, null]) {
      expect(await phoneCode(box(made(PHONE_HOST, { codeId: bad })), "studio")).toEqual({
        state: "phone-code-failed",
        at: "pair",
      });
    }
  });

  it("#4551: passes on the engine's key with the code, and says when the engine has none to show", async () => {
    const key = "madeupKEY".padEnd(42, "q") + "A";
    expect(await phoneCode(box(made(PHONE_HOST, { key })), "studio")).toMatchObject({
      state: "made",
      key,
    });
    expect(await phoneCode(box(made(PHONE_HOST)), "studio")).not.toHaveProperty("key");
    for (const bad of ["", "short", `${key}A`, 42, null])
      expect(await phoneCode(box(made(PHONE_HOST, { key: bad })), "studio")).toEqual({
        state: "phone-code-failed",
        at: "pair",
      });
    expect(await phoneCode(box(refused("key-gone")), "studio")).toEqual({
      state: "no-key",
      why: "gone",
    });
    expect(await phoneCode(box(refused("key-unreadable")), "studio")).toEqual({
      state: "no-key",
      why: "unreadable",
    });
  });

  it("#3617: passes on that the phone will wait to be marked, and says where none can be", async () => {
    const waits = await phoneCode(box(made(PHONE_HOST, { waitsForMark: true })), "studio");
    expect(waits).toMatchObject({ state: "made", waitsForMark: true });
    // An older engine says nothing, and nothing else is taken for a yes.
    for (const more of [{}, { waitsForMark: false }, { waitsForMark: "yes" }])
      expect(await phoneCode(box(made(PHONE_HOST, more)), "studio")).not.toHaveProperty(
        "waitsForMark",
      );
    for (const why of ["unconfirmable", "not-administrator"] as const)
      expect(await phoneCode(box(refused(`mark-${why}`)), "studio")).toEqual({
        state: "no-mark",
        why,
      });
  });

  it("asks for the Tailscale entry's host, never one kept from an earlier pair --host", async () => {
    // The made-up engine keeps a host from an earlier `pair --host`: plain `pair --json` would
    // answer it; `pair --tailscale --json` answers the tunnel's.
    const plain = PHONE_PAIR.replace(" --tailscale", "");
    const transport = fakeTransport({
      run: { [PHONE_PAIR]: made(PHONE_HOST), [plain]: made("proxy.example.com") },
    });
    expect(await phoneCode(transport, "studio")).toMatchObject({
      state: "made",
      phone: { host: PHONE_HOST, port: 443 },
    });
    expect(transport.calls.map((call) => call.args[1])).toEqual([PHONE_PAIR]);
  });

  it("reads the port the tunnel writes after the host", async () => {
    for (const port of [8443, 10_000]) {
      expect(await phoneCode(box(made(`${PHONE_HOST}:${port}`)), "studio")).toMatchObject({
        state: "made",
        phone: { host: PHONE_HOST, port },
      });
    }
  });

  it("says no-phone when the engine has no address a phone can reach", async () => {
    for (const pair of [refused("tunnel"), refused("no-address"), made(null)]) {
      expect(await phoneCode(box(pair), "studio")).toEqual({ state: "no-phone" });
    }
  });

  it("says not-installed with no program, and not-running when no engine answers", async () => {
    expect(await phoneCode(box({ code: 127, stderr: "sh: not found" }), "studio")).toEqual({
      state: "not-installed",
    });
    expect(await phoneCode(box(refused("no-engine")), "studio")).toEqual({
      state: "not-running",
    });
  });

  it("fails at pair on a host that is not a Tailscale name, or a port the tunnel does not use", async () => {
    for (const host of [
      "localhost",
      ["192", "0", "2", "1"].join("."),
      "router.home.example",
      tailnetName("Box", "tail1234"),
      tailnetName("a", "b", "c"),
      `${PHONE_HOST}:22`,
      `${PHONE_HOST}:443x`,
      `${PHONE_HOST}:`,
      `${PHONE_HOST}:0443`,
      `localhost:443`,
      "",
      42,
    ]) {
      expect(await phoneCode(box(made(host)), "studio"), String(host)).toEqual({
        state: "phone-code-failed",
        at: "pair",
      });
    }
  });

  it("fails at pair on a bad code or time, a refusal not mapped, or no answer it can read", async () => {
    for (const pair of [
      json({ code: "abc", host: PHONE_HOST, expiresAt: EXPIRES }),
      json({ code: CODE, host: PHONE_HOST, expiresAt: "soon" }),
      json({ host: PHONE_HOST, expiresAt: EXPIRES }),
      json({ code: CODE, host: PHONE_HOST }),
      refused("busy"),
      refused("slow"),
      refused("settings"),
      refused("failed"),
      json({ refused: "no-address" }),
      { ...made(PHONE_HOST), code: 1 },
      { code: 1, stdout: "" },
      { code: 0, stdout: "not json\n" },
      made(PHONE_HOST, { pad: "x".repeat(5000) }),
    ]) {
      expect(await phoneCode(box(pair), "studio"), JSON.stringify(pair)).toEqual({
        state: "phone-code-failed",
        at: "pair",
      });
    }
  });

  it("fails at status when there is no whole answer", async () => {
    for (const pair of [
      { code: 255, stderr: "ssh: connect to host box port 22: Connection refused" },
      { code: null, timedOut: true },
      { ...made(PHONE_HOST), code: null, cut: true },
    ]) {
      expect(await phoneCode(box(pair), "studio")).toEqual({
        state: "phone-code-failed",
        at: "status",
      });
    }
  });

  it("runs nothing for a name that is not one", async () => {
    const transport = box(made(PHONE_HOST));
    expect(await phoneCode(transport, "studio; reboot")).toEqual({ state: "bad-name" });
    expect(transport.calls).toEqual([]);
  });

  it("rejects with the signal's reason on an abort, and returns no code", async () => {
    const before = box(made(PHONE_HOST));
    await expect(
      phoneCode(before, "studio", { signal: stopped(new Error("stop")) }),
    ).rejects.toThrow("stop");
    expect(before.calls).toEqual([]);

    // Aborted while the command ran, and the box answered a good code anyway.
    const stop = new AbortController();
    const during = box(made(PHONE_HOST));
    const run = during.run.bind(during);
    during.run = async (name, command, options) => {
      const answered = await run(name, command, options);
      stop.abort(new Error("stopped during"));
      return answered;
    };
    await expect(phoneCode(during, "studio", { signal: stop.signal })).rejects.toThrow(
      "stopped during",
    );
  });

  it("gives the time limit and the signal to the transport", async () => {
    const stop = new AbortController();
    const transport = box(made(PHONE_HOST));
    await phoneCode(transport, "studio", { signal: stop.signal });
    expect(transport.calls[0]?.args[2]).toEqual({ timeoutMs: 180_000, signal: stop.signal });
  });

  it("puts the code in the one field of made, and in no other field of any state", async () => {
    const loud = (pair: Partial<Answer>): Partial<Answer> => ({
      stderr: `the code is ${CODE}`,
      ...pair,
    });
    const states = new Set<string>();
    const seen: string[] = [];
    for (const pair of [
      made(PHONE_HOST),
      made(null),
      json({ refused: "no-address", code: CODE }, { code: 1 }),
      json({ refused: "tunnel", code: CODE }, { code: 1 }),
      json({ refused: "no-engine", code: CODE }, { code: 1 }),
      { code: 127, stdout: CODE },
      made("localhost"),
      json({ code: CODE, host: PHONE_HOST, expiresAt: "soon" }),
      { ...made(PHONE_HOST), code: 255 },
    ]) {
      const transport = box(loud(pair));
      const result = await phoneCode(transport, "studio");
      states.add(result.state);
      if (result.state === "made") expect(result.code).toBe(CODE);
      seen.push(allBut(result), ...given(transport));
    }
    const bad = await phoneCode(box(made(PHONE_HOST)), "studio; reboot");
    states.add(bad.state);
    seen.push(allBut(bad));
    const stop = new AbortController();
    const during = box(loud(made(PHONE_HOST)));
    const run = during.run.bind(during);
    during.run = async (name, command, options) => {
      const answered = await run(name, command, options);
      stop.abort(new Error("stopped"));
      return answered;
    };
    try {
      await phoneCode(during, "studio", { signal: stop.signal });
    } catch (error) {
      seen.push(String(error), JSON.stringify(error));
    }
    seen.push(...given(during));
    expect([...states].sort()).toEqual([
      "bad-name",
      "made",
      "no-phone",
      "not-installed",
      "not-running",
      "phone-code-failed",
    ]);
    for (const text of seen) expect(text).not.toContain(CODE);
  });
});

describe("makeEngineKey", () => {
  it("#7445: asks the engine for a new key with its one command, and says yes only to a whole answer that ended well", async () => {
    const asks = async (answer: Partial<Answer>) => {
      const transport = fakeTransport({ run: { [ENGINE_KEY]: answer } });
      const made = await makeEngineKey(transport, "studio", ENGINE_ID);
      expect(transport.calls.map((call) => [call.method, ...call.args.slice(0, 2)])).toEqual([
        ["run", "studio", ENGINE_KEY],
      ]);
      return made;
    };
    expect(await asks({})).toBe(true);
    expect(await asks({ code: 1, stderr: "The engine can't move the old key." })).toBe(false);
    expect(await asks({ code: 255 })).toBe(false);
    expect(await asks({ code: 127 })).toBe(false);
    expect(await asks({ code: null, timedOut: true })).toBe(false);
    const none = fakeTransport({});
    expect(await makeEngineKey(none, "-oProxyCommand=x", ENGINE_ID)).toBe(false);
    expect(await makeEngineKey(none, "studio", "unknown")).toBe(false);
    expect(none.calls).toEqual([]);
  });
});
