// F-508: a pasted setup code in the desktop's host (SetupController, docs/design/setup.md §13):
// read and checked in the host, never answered with its token; one attempt per code in one run of
// the app, across screens; a pairing that waits shows as waiting, one the gateway grants at once
// ends connected with nothing said of an approval; and a Cancel between the two storage writes
// (the device token, the chosen gateway) leaves neither. The gateway is the core tests' fake.
import {
  ClawtrateClient,
  INTERACTIVE_SCOPES,
  randomId,
  toBase64,
  utf8Bytes,
  type SetupCodeUse,
} from "@clawtrate/core";
import { describe, expect, it, onTestFinished } from "vitest";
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
const base64url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A plainly made-up code, as the desktop's QR carries one: the code and its ceiling. */
function madeUp(fields: object = {}) {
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
  return { token, setupCode, value: JSON.stringify({ setupCode, access: "limited" }) };
}

const refusal = (code: string, details: object = {}) => ({
  ok: false as const,
  error: { code: "INVALID_REQUEST", message: "gateway text", details: { code, ...details } },
});

function harness(storage = memoryStorage()) {
  const gateway = new FakeGateway();
  const host = testHost(gateway, storage);
  const client = new ClawtrateClient(
    { ...host, secureCredentials: async () => true },
    { reconnect: { initialMs: 15, maxMs: 30 }, readAgainMs: 5 },
  );
  onTestFinished(() => client.stop());
  const phases: Array<SetupCodeUse["phase"] | null> = [];
  const setup = new SetupController({
    client,
    open: () => Promise.reject(new Error("no look here")),
    stopPrograms: () => {},
    confirm: null,
    codeSocket: gateway.createWebSocket,
  });
  client.store.subscribe((state) => {
    const phase = state.setup?.code?.phase ?? null;
    if (phases.at(-1) !== phase) phases.push(phase);
  });
  return { gateway, client, setup, storage, phases };
}

describe("F-508: reading a pasted code in the host", () => {
  it("answers where it leads and when it expires, never its token", async () => {
    const { setup } = harness();
    const { token, setupCode, value } = madeUp();
    const read = await setup.readCode(value);
    expect(read).toMatchObject({ kind: "ready", host: "gateway.example" });
    expect(JSON.stringify(read)).not.toContain(token);
    expect(JSON.stringify(read)).not.toContain(setupCode);
    expect(JSON.stringify(setup.current)).not.toContain(token);
  });

  it("names why a code can't be used, before anything is sent", async () => {
    const { setup, gateway } = harness();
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
    await expect(setup.connectCode()).rejects.toThrow("Paste a setup code first.");
    expect(gateway.connects).toHaveLength(0);
  });

  it("a host without a code socket takes no codes", async () => {
    const gateway = new FakeGateway();
    const client = new ClawtrateClient(testHost(gateway, memoryStorage()));
    onTestFinished(() => client.stop());
    const setup = new SetupController({
      client,
      open: () => Promise.reject(new Error("no look here")),
      stopPrograms: () => {},
      confirm: null,
    });
    await expect(setup.readCode(madeUp().value)).rejects.toThrow("doesn't take setup codes");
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
    const connecting = setup.connectCode();
    await until(() => setup.current.code?.phase === "waiting");
    expect(setup.current.code).toEqual({
      phase: "waiting",
      host: "gateway.example",
      failure: null,
    });
    approved = true;
    await client.retryNow();
    await connecting;
    expect(client.state.connection.status).toBe("connected");
    expect(setup.current.code).toBeNull();
    expect(phases).toEqual(["connecting", "waiting", null]);
  });

  it("a pairing the gateway grants at once ends connected, with no waiting screen", async () => {
    const { setup, gateway, client, phases } = harness();
    gateway.connectReply = () => ({
      ok: true,
      payload: helloOk([...INTERACTIVE_SCOPES], "paired-device-token"),
    });
    await setup.readCode(madeUp().value);
    await setup.connectCode();
    expect(client.state.connection.status).toBe("connected");
    expect(phases).toEqual(["connecting", null]);
  });

  it("one attempt per code in this run: read again on another screen, it isn't sent again", async () => {
    const { setup, gateway } = harness();
    gateway.connectReply = () => refusal("AUTH_BOOTSTRAP_TOKEN_INVALID");
    const { value } = madeUp();
    await setup.readCode(value);
    await setup.connectCode();
    expect(setup.current.code).toEqual({
      phase: "failed",
      host: "gateway.example",
      failure: "code-refused",
    });
    expect(gateway.connects).toHaveLength(1);
    // Back to the first screen, and the same code pasted again.
    setup.reset();
    await setup.readCode(value);
    await setup.connectCode();
    expect(setup.current.code?.failure).toBe("used-here");
    expect(gateway.connects).toHaveLength(1);
  });

  it("a Cancel between the two storage writes leaves neither the device token nor the gateway", async () => {
    const storage = memoryStorage();
    const writing = deferred<void>();
    const held = deferred<void>();
    const set = storage.set;
    let wrote = 0;
    storage.set = async (key, value) => {
      wrote += 1;
      // The second write waits until the Cancel has been asked.
      if (wrote === 2) {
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
    const connecting = setup.connectCode();
    await writing.promise;
    const cancelled = setup.cancelCode();
    held.resolve();
    await cancelled;
    await connecting;
    await until(() => client.state.connection.status !== "connecting");
    expect(storage.data.has(tokenKey(ADDRESS))).toBe(false);
    expect(storage.data.has("connection")).toBe(false);
    expect(setup.current.code).toBeNull();
  });
});
