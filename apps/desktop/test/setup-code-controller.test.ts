// F-508: a pasted setup code in the desktop's host (SetupController, docs/design/setup.md §13):
// read and checked in the host, never answered with its token; what the code itself says is what is
// shown and used; a code marked for full access is refused; one attempt per code in one run of the
// app, across screens; the device asks only for the four as the app's own client; a pairing that
// waits shows as waiting, one the gateway grants at once ends connected with nothing said of an
// approval; a Cancel past the point of no return (the grant being saved) is answered as connected,
// with both records kept; the code held is gone after Connect, Cancel, a new read or its own expiry; every answer
// is a value with a kind and none of the gateway's words; and the three commands are the app's own
// page's alone, checked as each socket opens. The gateway is the core tests' fake. Every made-up
// code is compared as a boolean, never as a matcher's argument.
import {
  ClawtrateClient,
  INTERACTIVE_SCOPES,
  randomId,
  toBase64,
  utf8Bytes,
  type SetupCodeUse,
} from "@clawtrate/core";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { answerSetupCodeCommand, type SetupCodeCommand } from "../src/main/setup-code-commands.ts";
import { SetupController } from "../src/setup/controller.ts";
import {
  deferred,
  FakeGateway,
  helloOk,
  memoryStorage,
  testHost,
  tokenKey,
  until,
} from "../../../packages/core/test/fake-gateway.ts";

const ADDRESS = "wss://gateway.example";
/** A marker standing for the gateway's words: it must reach no answer, state or log. */
const MARKER = "marker-of-the-gateway-words";
const base64url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A plainly made-up code, as the desktop's QR carries one: the code and its ceiling. */
function madeUp(fields: object = {}, access: string | null = "limited") {
  const token = base64url(utf8Bytes(randomId().replace(/-/g, "")));
  const setupCode = base64url(
    utf8Bytes(
      JSON.stringify({
        url: ADDRESS,
        bootstrapToken: token,
        expiresAtMs: Date.now() + 60_000,
        ...fields,
      }),
    ),
  );
  const value = access === null ? setupCode : JSON.stringify({ setupCode, access });
  return { token, setupCode, value };
}

/** Whether `value`, as text, holds anything of the code `made`. */
const holds = (value: unknown, made: { token: string; setupCode: string }) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.includes(made.token) || text.includes(made.setupCode);
};

const refusal = (code: string, details: object = {}) => ({
  ok: false as const,
  error: { code: "INVALID_REQUEST", message: `echoed: ${MARKER}`, details: { code, ...details } },
});

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The id of each controller's last ready read, which a Connect names (`track`). */
const reads = new WeakMap<SetupController, string>();
const last = (setup: SetupController) => reads.get(setup) ?? "no-read";
/** Keep the id of every ready read `setup` answers, wherever it is asked from. */
function track(setup: SetupController): SetupController {
  const readCode = setup.readCode.bind(setup);
  setup.readCode = async (text, caller) => {
    const read = await readCode(text, caller);
    if (read.kind === "ready") reads.set(setup, read.readId);
    return read;
  };
  return setup;
}

function harness(storage = memoryStorage()) {
  const gateway = new FakeGateway();
  const host = testHost(gateway, storage);
  const client = new ClawtrateClient(
    { ...host, secureCredentials: async () => true },
    { reconnect: { initialMs: 15, maxMs: 30 }, readAgainMs: 5 },
  );
  onTestFinished(() => client.stop());
  const phases: Array<SetupCodeUse["phase"] | null> = [];
  const logs: string[] = [];
  const sockets: string[] = [];
  const setup = track(
    new SetupController({
      client,
      open: () => Promise.reject(new Error("no look here")),
      stopPrograms: () => {},
      confirm: null,
      codeSocket: (url) => (sockets.push(url), gateway.createWebSocket(url)),
      log: (line) => void logs.push(line),
    }),
  );
  client.store.subscribe((state) => {
    const phase = state.setup?.code?.phase ?? null;
    if (phases.at(-1) !== phase) phases.push(phase);
  });
  return { gateway, client, setup, storage, phases, logs, sockets };
}

describe("F-508: reading a pasted code in the host", () => {
  it("answers where it leads and when it expires, as the code itself says them, never its token", async () => {
    const { setup, client, logs } = harness();
    const expiresAtMs = Date.now() + 45_000;
    const made = madeUp({ url: "wss://studio.tailnet.example", expiresAtMs });
    const read = await setup.readCode(made.value);
    expect(read).toEqual({
      kind: "ready",
      host: "studio.tailnet.example",
      expiresAtMs,
      readId: expect.any(String),
    });
    expect(holds(read, made)).toBe(false);
    expect(holds(setup.current, made)).toBe(false);
    expect(holds(client.state, made)).toBe(false);
    expect(holds(logs.join("\n"), made)).toBe(false);
  });

  it("names why a code can't be used, before anything is sent", async () => {
    const { setup, gateway, sockets } = harness();
    expect(await setup.readCode("not a code")).toEqual({ kind: "invalid" });
    expect(await setup.readCode(madeUp({ url: "ws://gateway.example" }).value)).toEqual({
      kind: "cleartext",
    });
    expect(await setup.readCode(madeUp({ url: "wss://localhost" }).value)).toEqual({
      kind: "unsafe-address",
    });
    expect(await setup.readCode(madeUp({ expiresAtMs: Date.now() - 1 }).value)).toEqual({
      kind: "expired",
    });
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "no-code" });
    expect(gateway.connects).toHaveLength(0);
    expect(sockets).toEqual([]);
  });

  it("a code marked for full access is refused; a limited one and one that doesn't say are taken", async () => {
    const { setup, sockets } = harness();
    expect(await setup.readCode(madeUp({}, "full").value)).toEqual({ kind: "full-access" });
    expect(await setup.readCode(madeUp({ access: "full" }, null).value)).toEqual({
      kind: "full-access",
    });
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "no-code" });
    expect(sockets).toEqual([]);
    expect((await setup.readCode(madeUp({}, "limited").value)).kind).toBe("ready");
    expect((await setup.readCode(madeUp({}, null).value)).kind).toBe("ready");
  });

  it("a host without a code socket takes no codes, and says so as a kind", async () => {
    const gateway = new FakeGateway();
    const client = new ClawtrateClient(testHost(gateway, memoryStorage()));
    onTestFinished(() => client.stop());
    const setup = new SetupController({
      client,
      open: () => Promise.reject(new Error("no look here")),
      stopPrograms: () => {},
      confirm: null,
    });
    expect(await setup.readCode(madeUp().value)).toEqual({ kind: "failed" });
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "failed" });
  });
});

describe("F-508: the code is held for one Connect, in memory only", () => {
  it("after Connect, Cancel, another read or its own expiry, no code is held", async () => {
    const { setup, gateway, sockets } = harness();
    gateway.connectReply = () => refusal("AUTH_BOOTSTRAP_TOKEN_INVALID");
    // Connect spends it.
    await setup.readCode(madeUp().value);
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "ended" });
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "no-code" });
    // Cancel drops it.
    await setup.readCode(madeUp().value);
    expect(await setup.cancelCode()).toEqual({ kind: "cancelled" });
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "no-code" });
    // Another read drops it, whatever that read finds.
    await setup.readCode(madeUp().value);
    await setup.readCode("not a code");
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "no-code" });
    // Its own expiry drops it, though nothing was pressed.
    await setup.readCode(madeUp({ expiresAtMs: Date.now() + 60 }).value);
    await sleep(120);
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "no-code" });
    expect(sockets).toHaveLength(1);
  });

  it("nothing of the code is written to storage, nor kept in any state, answer or log", async () => {
    const { setup, gateway, client, storage, logs } = harness();
    let approved = false;
    gateway.connectReply = () =>
      approved
        ? { ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token") }
        : refusal("PAIRING_REQUIRED", { requestId: "request-example" });
    const made = madeUp();
    const answers: unknown[] = [await setup.readCode(made.value)];
    const connecting = setup.connectCode(last(setup));
    await until(() => setup.current.code?.phase === "waiting");
    const seen = [JSON.stringify(client.state), JSON.stringify(setup.current)];
    approved = true;
    await client.retryNow();
    answers.push(await connecting);
    seen.push(JSON.stringify(client.state), ...storage.data.values(), ...storage.data.keys());
    expect(holds([...seen, ...answers.map((each) => JSON.stringify(each))].join("\n"), made)).toBe(
      false,
    );
    expect(holds(logs.join("\n"), made)).toBe(false);
  });
});

describe("F-508: connecting with a pasted code", () => {
  it("waits for the gateway's owner, then connects; nothing is said of the code afterwards", async () => {
    const { setup, gateway, client, phases } = harness();
    let approved = false;
    gateway.connectReply = () =>
      approved
        ? { ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token") }
        : refusal("PAIRING_REQUIRED", { requestId: "request-example" });
    await setup.readCode(madeUp().value);
    const connecting = setup.connectCode(last(setup));
    await until(() => setup.current.code?.phase === "waiting");
    expect(setup.current.code).toEqual({
      phase: "waiting",
      host: "gateway.example",
      failure: null,
    });
    approved = true;
    await client.retryNow();
    expect(await connecting).toEqual({ kind: "connected" });
    expect(client.state.connection.status).toBe("connected");
    expect(setup.current.code).toBeNull();
    expect(phases).toEqual(["connecting", "waiting", null]);
  });

  it("asks only for the four, as the app's own operator client, never OpenClaw's phone or a node", async () => {
    const { setup, gateway } = harness();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token"),
    });
    await setup.readCode(madeUp().value);
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "connected" });
    expect(gateway.connects.length).toBeGreaterThan(0);
    for (const each of gateway.connects) {
      const params = each as {
        role: string;
        scopes: string[];
        client: { id: string; mode: string };
      };
      expect(params.role).toBe("operator");
      expect([...params.scopes].sort()).toEqual([...INTERACTIVE_SCOPES].sort());
      expect(params.scopes).not.toContain("operator.talk.secrets");
      expect(params.client.id).toBe("gateway-client");
      expect(params.client.mode).not.toBe("node");
    }
  });

  it("a pairing the gateway grants at once ends connected, with no waiting screen", async () => {
    const { setup, gateway, client, phases } = harness();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token"),
    });
    await setup.readCode(madeUp().value);
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "connected" });
    expect(client.state.connection.status).toBe("connected");
    expect(phases).toEqual(["connecting", null]);
  });

  it("one attempt per code in this run: read again on another screen, it isn't sent again", async () => {
    const { setup, gateway } = harness();
    gateway.connectReply = () => refusal("AUTH_BOOTSTRAP_TOKEN_INVALID");
    const { value } = madeUp();
    await setup.readCode(value);
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "ended" });
    expect(setup.current.code).toEqual({
      phase: "failed",
      host: "gateway.example",
      failure: "code-refused",
    });
    expect(gateway.connects).toHaveLength(1);
    // Back to the first screen, and the same code pasted again.
    setup.reset();
    await setup.readCode(value);
    await setup.connectCode(last(setup));
    expect(setup.current.code?.failure).toBe("used-here");
    expect(gateway.connects).toHaveLength(1);
  });

  it.each(["cancelled while it waits", "dropped before the gateway answered"])(
    "a code whose request was %s goes again only to its address, and connects once approved",
    async (ending) => {
      const { setup, gateway, client } = harness();
      let approved = false;
      gateway.connectReply = () => {
        // The gateway took the code and filed the request, and its answer never arrived.
        if (ending.startsWith("dropped") && gateway.connects.length === 1)
          gateway.sockets.at(-1)!.close(1006, "lost");
        return approved
          ? { ok: true, payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token") }
          : refusal("PAIRING_REQUIRED", { requestId: "request-example" });
      };
      const { token, value } = madeUp();
      await setup.readCode(value);
      const first = setup.connectCode(last(setup));
      if (ending.startsWith("cancelled")) {
        await until(() => setup.current.code?.phase === "waiting");
        expect(await setup.cancelCode()).toEqual({ kind: "cancelled" });
        expect(await first).toEqual({ kind: "cancelled" });
      } else {
        expect(await first).toEqual({ kind: "ended" });
        expect(setup.current.code?.failure).toBe("unreachable");
      }
      // The same code made to lead elsewhere: refused here, with nothing sent.
      const opened = gateway.sockets.length;
      await setup.readCode(madeUp({ bootstrapToken: token, url: "wss://other.example" }).value);
      expect(await setup.connectCode(last(setup))).toEqual({ kind: "ended" });
      expect(setup.current.code).toEqual({
        phase: "failed",
        host: "other.example",
        failure: "other-address",
      });
      expect(gateway.sockets).toHaveLength(opened);
      approved = ending.startsWith("cancelled");
      await setup.readCode(value);
      const again = setup.connectCode(last(setup));
      if (!approved) {
        await until(() => setup.current.code?.phase === "waiting");
        approved = true;
        await client.retryNow();
      }
      expect(await again).toEqual({ kind: "connected" });
      expect(client.state.connection.status).toBe("connected");
      const sent = gateway.connects.map(
        (params) => (params as { auth?: { bootstrapToken?: string } }).auth?.bootstrapToken,
      );
      expect(sent.every((each) => each === token)).toBe(true);
    },
  );

  it("a Cancel that arrives after the attempt has paired is answered as connected; after another read, as cancelled", async () => {
    const { setup, gateway, storage } = harness();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token"),
    });
    await setup.readCode(madeUp().value);
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "connected" });
    expect(await setup.cancelCode()).toEqual({ kind: "connected" });
    expect(storage.data.has(tokenKey(ADDRESS))).toBe(true);
    await setup.readCode(madeUp({ url: "wss://other.example" }).value);
    expect(await setup.cancelCode()).toEqual({ kind: "cancelled" });
  });

  it("a Cancel past the point of no return keeps both records and is answered as connected, never cancelled", async () => {
    const storage = memoryStorage();
    const writing = deferred<void>();
    const held = deferred<void>();
    const set = storage.set;
    let wrote = 0;
    storage.set = async (key, value) => {
      wrote += 1;
      // The first write waits until the Cancel has been asked.
      if (wrote === 1) {
        writing.resolve();
        await held.promise;
      }
      await set(key, value);
    };
    const { setup, gateway, client } = harness(storage);
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token"),
    });
    await setup.readCode(madeUp().value);
    const connecting = setup.connectCode(last(setup));
    await writing.promise;
    const cancelled = setup.cancelCode();
    held.resolve();
    expect(await cancelled).toEqual({ kind: "connected" });
    expect(await connecting).toEqual({ kind: "connected" });
    expect(storage.data.has(tokenKey(ADDRESS))).toBe(true);
    expect(JSON.parse(storage.data.get("connection")!).url).toBe(ADDRESS);
    expect(["connected", "connecting"].includes(client.state.connection.status)).toBe(true);
    expect(client.state.connection.gatewayUrl).toBe(ADDRESS);
  });
});

describe("F-508: only kinds cross from the host, none of the gateway's words", () => {
  it("a refusal carrying the gateway's words ends as a kind, in no answer, state or log", async () => {
    const { setup, gateway, logs } = harness();
    gateway.connectReply = () => refusal("AUTH_BOOTSTRAP_TOKEN_INVALID");
    const printed: string[] = [];
    const spies = (["error", "warn", "log", "info"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args.join(" "))),
    );
    // Each made as it is sent: Connect names the read before it.
    const commands: Array<() => SetupCodeCommand> = [
      () => ({ type: "setupReadCode", text: madeUp().value }),
      () => ({ type: "setupConnectCode", readId: last(setup) }),
      () => ({ type: "setupCancelCode" }),
    ];
    const settled = [];
    for (const make of commands) {
      const command = make();
      settled.push(
        await answerSetupCodeCommand(command, setup, () => true).then(
          (value) => ({ ok: true, value }),
          () => ({ ok: false, value: null }),
        ),
      );
    }
    for (const spy of spies) spy.mockRestore();
    expect(settled.map((each) => each.ok)).toEqual([true, true, true]);
    expect(settled.map((each) => each.value?.kind)).toEqual(["ready", "ended", "cancelled"]);
    expect(JSON.stringify(settled).includes(MARKER)).toBe(false);
    expect(JSON.stringify(setup.current).includes(MARKER)).toBe(false);
    expect([...printed, ...logs].join("\n").includes(MARKER)).toBe(false);
  });

  it("whatever throws inside comes back as failed, with none of its words", async () => {
    const throwing = {
      readCode: () => Promise.reject(new Error(MARKER)),
      connectCode: () => Promise.reject(new Error(MARKER)),
      cancelCode: () => Promise.reject(new Error(MARKER)),
    };
    for (const command of [
      { type: "setupReadCode", text: "x" },
      { type: "setupConnectCode", readId: "read-1" },
      { type: "setupCancelCode" },
    ] as SetupCodeCommand[])
      expect(await answerSetupCodeCommand(command, throwing, () => true)).toEqual({
        kind: "failed",
      });
  });

  it("a socket factory that throws the engine's words ends the connect as a kind", async () => {
    const gateway = new FakeGateway();
    const client = new ClawtrateClient(
      { ...testHost(gateway, memoryStorage()), secureCredentials: async () => true },
      { reconnect: { initialMs: 15, maxMs: 30 }, readAgainMs: 5 },
    );
    onTestFinished(() => client.stop());
    const setup = new SetupController({
      client,
      open: () => Promise.reject(new Error("no look here")),
      stopPrograms: () => {},
      confirm: null,
      codeSocket: () => {
        throw new Error(MARKER);
      },
    });
    track(setup);
    await setup.readCode(madeUp().value);
    const answer = await setup.connectCode(last(setup));
    expect(["ended", "failed"].includes(answer.kind)).toBe(true);
    expect(JSON.stringify([answer, setup.current]).includes(MARKER)).toBe(false);
  });
});

describe("F-508: only the app's own page, and only while it is still that page", () => {
  it("a page that isn't the app's own gets a kind, and nothing is read or sent", async () => {
    const { setup, sockets } = harness();
    const made = madeUp();
    expect(
      await answerSetupCodeCommand({ type: "setupReadCode", text: made.value }, setup, () => false),
    ).toEqual({ kind: "elsewhere" });
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "no-code" });
    await setup.readCode(made.value);
    expect(
      await answerSetupCodeCommand(
        { type: "setupConnectCode", readId: last(setup) },
        setup,
        () => false,
      ),
    ).toEqual({
      kind: "elsewhere",
    });
    expect(sockets).toEqual([]);
  });

  /** A page that stops being the app's own at its `leaveAt`-th check. */
  const leaving = (leaveAt: number) => {
    let checks = 0;
    return () => ++checks < leaveAt;
  };

  for (const [when, leaveAt] of [
    ["once Connect has arrived, before the code is claimed", 3],
    ["at the moment the socket would open", 4],
  ] as const)
    it(`a page that leaves ${when} gets gone, no socket opens and nothing is kept`, async () => {
      const { setup, gateway, sockets, storage } = harness();
      const { value } = madeUp();
      await setup.readCode(value);
      // Checks: the command's arrival, Connect's own, the claim, then the socket.
      const answer = await answerSetupCodeCommand(
        { type: "setupConnectCode", readId: last(setup) },
        setup,
        leaving(leaveAt),
      );
      expect(answer).toEqual({ kind: "gone" });
      expect(sockets).toEqual([]);
      expect(gateway.connects).toHaveLength(0);
      expect(setup.current.code).toBeNull();
      expect(storage.data.size).toBe(0);
      if (leaveAt === 3) {
        // Not claimed: pasted again by a page that stays, it is sent.
        gateway.connectReply = () => refusal("AUTH_BOOTSTRAP_TOKEN_INVALID");
        await setup.readCode(value);
        expect(await setup.connectCode(last(setup))).toEqual({ kind: "ended" });
        expect(setup.current.code?.failure).toBe("code-refused");
        expect(sockets).toHaveLength(1);
      }
    });

  it("a page that leaves while the request waits: the next socket isn't opened and nothing is kept", async () => {
    const { setup, gateway, client, sockets, storage } = harness();
    gateway.connectReply = () => refusal("PAIRING_REQUIRED", { requestId: "request-example" });
    let here = true;
    await setup.readCode(madeUp().value);
    const connecting = answerSetupCodeCommand(
      { type: "setupConnectCode", readId: last(setup) },
      setup,
      () => here,
    );
    await until(() => setup.current.code?.phase === "waiting");
    const opened = sockets.length;
    here = false;
    await client.retryNow();
    expect(await connecting).toEqual({ kind: "gone" });
    expect(sockets.length).toBe(opened);
    expect(setup.current.code).toBeNull();
    expect(storage.data.has(tokenKey(ADDRESS))).toBe(false);
    expect(storage.data.has("connection")).toBe(false);
  });

  it("a page that leaves before the answer goes back gets gone, and the read's code is dropped at once", async () => {
    const { setup, sockets } = harness();
    // Checks: the arrival, the read's own, then the one before the answer.
    const leaves = leaving(3);
    expect(
      await answerSetupCodeCommand({ type: "setupReadCode", text: madeUp().value }, setup, leaves),
    ).toEqual({ kind: "gone" });
    // The host read it (its id is known here), and holds it no longer.
    expect(last(setup) === "no-read").toBe(false);
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "no-code" });
    expect(sockets).toEqual([]);
  });
});

describe("F-508: the code goes only to the one address the screen named", () => {
  it("a code naming a.example then b.example shows a.example and dials only it", async () => {
    const { setup, sockets, gateway } = harness();
    // The first doesn't answer: the code still goes nowhere else.
    gateway.refuseConnections = true;
    const read = await setup.readCode(
      madeUp({ url: "wss://a.example", urls: ["wss://a.example", "wss://b.example"] }).value,
    );
    expect(read.kind === "ready" && read.host).toBe("a.example");
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "ended" });
    expect(setup.current.code?.host).toBe("a.example");
    expect(setup.current.code?.failure).toBe("unreachable");
    expect(sockets.length).toBeGreaterThan(0);
    expect(sockets.every((url) => url === "wss://a.example")).toBe(true);
  });

  it("the line names the port when it isn't 443, and that address is the one dialled", async () => {
    const { setup, sockets, gateway } = harness();
    gateway.connectReply = () => refusal("AUTH_BOOTSTRAP_TOKEN_INVALID");
    const read = await setup.readCode(madeUp({ url: "wss://gateway.example:8443" }).value);
    expect(read.kind === "ready" && read.host).toBe("gateway.example:8443");
    expect(await setup.connectCode(last(setup))).toEqual({ kind: "ended" });
    expect(setup.current.code?.host).toBe("gateway.example:8443");
    expect(sockets).toEqual(["wss://gateway.example:8443"]);
    // The default port isn't named.
    const plain = await setup.readCode(madeUp({ url: "wss://gateway.example:443" }).value);
    expect(plain.kind === "ready" && plain.host).toBe("gateway.example");
  });
});

describe("F-508: Connect uses the code the person was shown, or nothing", () => {
  it("a Connect naming an earlier read, after a newer one, sends nothing", async () => {
    const { setup, sockets } = harness();
    await setup.readCode(madeUp().value);
    const first = last(setup);
    await setup.readCode(madeUp({ url: "wss://other.example" }).value);
    expect(last(setup) === first).toBe(false);
    expect(await setup.connectCode(first)).toEqual({ kind: "no-code" });
    expect(sockets).toEqual([]);
    // The newer read's code is still held for its own Connect.
    expect(setup.current.code ?? null).toBeNull();
  });

  it("paste A, A's read answers, paste B and Connect before B's read answers: nothing is sent", async () => {
    const { setup, sockets } = harness();
    await setup.readCode(madeUp().value);
    const shown = last(setup);
    // B's read is under way when Connect, naming A's read, arrives.
    const reading = setup.readCode(madeUp({ url: "wss://other.example" }).value);
    expect(await setup.connectCode(shown)).toEqual({ kind: "no-code" });
    await reading;
    expect(sockets).toEqual([]);
  });
});

describe("F-508: the page is checked as the code leaves and before anything is stored", () => {
  it("a page that leaves once the socket is open: no frame carries the code, nothing is kept", async () => {
    const { setup, gateway, sockets, storage } = harness();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token"),
    });
    await setup.readCode(madeUp().value);
    // The app's own page until the socket opens.
    const answer = await answerSetupCodeCommand(
      { type: "setupConnectCode", readId: last(setup) },
      setup,
      () => sockets.length === 0,
    );
    expect(answer).toEqual({ kind: "gone" });
    expect(sockets).toHaveLength(1);
    expect(gateway.connects).toHaveLength(0);
    expect(storage.data.has(tokenKey(ADDRESS))).toBe(false);
    expect(storage.data.has("connection")).toBe(false);
  });

  it("a page that leaves once the pairing is being written: both records are kept, and the connection is an ordinary one", async () => {
    const storage = memoryStorage();
    let here = true;
    const set = storage.set;
    storage.set = async (key, value) => {
      await set(key, value);
      // The page goes after the device token's write, before the gateway's.
      if (key === tokenKey(ADDRESS)) here = false;
    };
    const { setup, gateway, client } = harness(storage);
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token"),
    });
    await setup.readCode(madeUp().value);
    const answer = await answerSetupCodeCommand(
      { type: "setupConnectCode", readId: last(setup) },
      setup,
      () => here,
    );
    // The page that asked has gone, so its answer says so; the pairing is saved as any is.
    expect(answer).toEqual({ kind: "gone" });
    expect(storage.data.has(tokenKey(ADDRESS))).toBe(true);
    expect(JSON.parse(storage.data.get("connection")!).url).toBe(ADDRESS);
    await until(() => client.state.connection.status === "connected");
  });
});
