// Connect a phone (F-506, docs/design/setup.md §12): the host's own dialog comes first, names the
// gateway and what holding the code means, and the gateway is asked for a code only on its yes,
// only while the page that asked is still there, and only on the connection the screen was read on.
// The desktop's three commands answer kinds only, and the web host refuses them.

import {
  ADMIN_SCOPES,
  ClawtrateClient,
  createBridgeSession,
  INTERACTIVE_SCOPES,
  PHONE_CODE_HOLDING,
  randomId,
  toBase64,
  utf8Bytes,
  createStore,
  initialState,
  type PhoneCodeAnswer,
  type PhoneStamp,
} from "@clawtrate/core";
import type { AddressInfo } from "node:net";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { FAST, identifiedGateway, URL_A } from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  GatewayError,
  memoryStorage,
  testHost,
  tokenKey,
  until,
} from "../../../packages/core/test/fake-gateway.ts";
import type { HostRuntime } from "../src/host/runtime.ts";
import { answerPhoneCommand, type PhoneCommand } from "../src/main/phone-commands.ts";
import { SetupController, type Confirmation } from "../src/setup/controller.ts";
import { ACCESS_COOKIE, NO_PHONE_CODES_HERE, startWebHost } from "../src/web-host/server.ts";

const STAMP: PhoneStamp = { gatewayId: "gateway-test", target: 1, hello: 3 };

function controller(answer: boolean | null) {
  const timeline: string[] = [];
  const asked: Confirmation[] = [];
  const client = {
    state: {
      connection: {
        gatewayUrl: "wss://gateway.example:443",
        status: "connected",
        hello: 3,
      },
    },
    setSetup: () => {},
    store: { subscribe: () => () => {} },
    makePhoneCode: async (stamp: PhoneStamp): Promise<PhoneCodeAnswer> => {
      timeline.push(`code for ${stamp.gatewayId}`);
      return { kind: "loopback" };
    },
  } as unknown as ClawtrateClient;
  const setup = new SetupController({
    client,
    open: () => Promise.reject(new Error("no look here")),
    stopPrograms: () => {},
    confirm:
      answer === null
        ? null
        : async (confirmation) => {
            timeline.push("dialog");
            asked.push(confirmation);
            return answer;
          },
  });
  return { setup, timeline, asked };
}

describe("F-506: the host's dialog before a code is made", () => {
  it("asks first, naming the gateway and what holding the code means, then asks the gateway", async () => {
    const { setup, timeline, asked } = controller(true);
    expect(await setup.phoneCode(STAMP)).toEqual({ kind: "loopback" });
    expect(timeline).toEqual(["dialog", "code for gateway-test"]);
    expect(asked).toEqual([
      {
        message: "Make a code to connect a phone to gateway.example?",
        detail: PHONE_CODE_HOLDING,
        confirm: "Make Code",
      },
    ]);
  });

  it("No asks nothing of the gateway", async () => {
    const { setup, timeline } = controller(false);
    expect(await setup.phoneCode(STAMP)).toEqual({ kind: "cancelled" });
    expect(timeline).toEqual(["dialog"]);
  });

  it("a host without a dialog of its own makes no code, and says so as a kind", async () => {
    const { setup, timeline } = controller(null);
    expect(await setup.phoneCode(STAMP)).toEqual({ kind: "failed" });
    expect(timeline).toEqual([]);
  });

  it("a page already gone asks no dialog and no code", async () => {
    const { setup, timeline } = controller(true);
    expect(await setup.phoneCode(STAMP, () => false)).toEqual({ kind: "gone" });
    expect(timeline).toEqual([]);
  });

  it("a stamp of another hello than the live one asks no dialog and no code", async () => {
    const { setup, timeline } = controller(true);
    expect(await setup.phoneCode({ ...STAMP, hello: 2 })).toEqual({ kind: "ended" });
    expect(timeline).toEqual([]);
  });
});

const base64url = (bytes: Uint8Array) =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A gateway's answer of random made-up values in the shape the phone's parser takes. */
function madeUpAnswer() {
  const expiresAtMs = Date.now() + 600_000;
  const bootstrapToken = base64url(utf8Bytes(randomId().replace(/-/g, "")));
  const url = "wss://gateway.example";
  return {
    setupId: "setup-1",
    setupCode: base64url(utf8Bytes(JSON.stringify({ url, bootstrapToken, expiresAtMs }))),
    access: "limited",
    expiresAtMs,
    gatewayUrl: url,
    urlSource: "gateway.publicOrigin",
  };
}

/** The real client on a made-up gateway, the real controller and the real bridge session. */
async function hosted(confirm: (confirmation: Confirmation) => Promise<boolean>) {
  const gateway = identifiedGateway();
  const storage = memoryStorage({
    connection: JSON.stringify({ url: URL_A, token: null }),
    [tokenKey(URL_A)]: JSON.stringify({
      token: "device-token",
      grantedScopes: ADMIN_SCOPES,
      heldScopes: INTERACTIVE_SCOPES,
      adminHeld: true,
    }),
  });
  const logs: string[] = [];
  const client = new ClawtrateClient(
    { ...testHost(gateway, storage), log: (_level: string, line: string) => void logs.push(line) },
    FAST,
  );
  await client.start();
  await until(() => client.state.connection.canAdmin);
  const setup = new SetupController({
    client,
    open: () => Promise.reject(new Error("no look here")),
    stopPrograms: () => {},
    confirm,
  });
  const session = createBridgeSession(client, { setup });
  const stamp = (): PhoneStamp => ({
    gatewayId: client.state.connection.gatewayId,
    target: client.state.connection.target,
    hello: client.state.connection.hello,
  });
  const done = () => {
    session.dispose();
    client.stop();
  };
  return { gateway, client, setup, session, stamp, done, logs };
}

describe("F-506: Make a code through the real bridge and the real controller", () => {
  it("the dialog is asked, and on yes a code comes back", async () => {
    const asked: string[] = [];
    const { gateway, session, stamp, done } = await hosted(async (confirmation) => {
      asked.push(confirmation.message);
      return true;
    });
    const given = madeUpAnswer();
    gateway.handlers["device.pair.setupCode"] = () => given;
    const answer = await session.apply({ type: "makePhoneCode", stamp: stamp() });
    expect(asked).toEqual(["Make a code to connect a phone to 127.0.0.1:19001?"]);
    expect(answer.kind).toBe("made");
    expect(answer.kind === "made" && answer.code.text === given.setupCode).toBe(true);
    done();
  });

  it("a reconnect while the dialog is open ends it with nothing made", async () => {
    const yes = deferred<boolean>();
    const { gateway, client, session, stamp, done } = await hosted(() => yes.promise);
    gateway.handlers["device.pair.setupCode"] = () => madeUpAnswer();
    const opened = stamp();
    const answer = session.apply({ type: "makePhoneCode", stamp: opened });
    gateway.dropAll();
    await until(
      () => client.state.connection.canAdmin && client.state.connection.hello !== opened.hello,
    );
    yes.resolve(true);
    expect(await answer).toEqual({ kind: "ended" });
    expect(gateway.calls("device.pair.setupCode")).toEqual([]);
    done();
  });
});

describe("F-506: a page that leaves after the dialog's yes", () => {
  it("gets nothing, and the gateway is asked for nothing", async () => {
    let here = true;
    const { gateway, setup, stamp, done } = await hosted(async () => {
      // The page goes while the dialog is open: the yes still comes.
      here = false;
      return true;
    });
    gateway.handlers["device.pair.setupCode"] = () => madeUpAnswer();
    expect(await setup.phoneCode(stamp(), () => here)).toEqual({ kind: "gone" });
    expect(gateway.calls("device.pair.setupCode")).toEqual([]);
    done();
  });
});

/** A marker made-up refusals carry: it must reach no answer, rejection or log line. */
const MARKER = "marker-of-the-gateway-words";

describe("F-506: the desktop's three commands, as the IPC handler answers them", () => {
  it("made-up refusals of all three come back as kinds, never as a rejection or a log line", async () => {
    const { gateway, client, setup, stamp, done, logs } = await hosted(async () => true);
    for (const method of [
      "device.pair.setupCode",
      "device.pair.setupStatus",
      "device.pair.remove",
      "device.pair.list",
    ])
      gateway.handlers[method] = () => {
        throw new GatewayError({ code: "INVALID_REQUEST", message: `echoed: ${MARKER}` });
      };
    // A stand-in for the framework: what it would log is what reaches the console.
    const printed: string[] = [];
    const spies = (["error", "warn", "log", "info"] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation((...args) => void printed.push(args.join(" "))),
    );
    const commands: PhoneCommand[] = [
      { type: "makePhoneCode", stamp: stamp() },
      { type: "readPhoneCodeUse", setupId: "setup-1", stamp: stamp() },
      { type: "removePhoneCodeDevice", setupId: "setup-1", deviceId: "dev-1", stamp: stamp() },
    ];
    const settled = await Promise.allSettled(
      commands.map((command) => answerPhoneCommand(command, { client, setup }, () => true)),
    );
    for (const spy of spies) spy.mockRestore();
    expect(settled.map((each) => each.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    const answers = settled.map((each) => (each.status === "fulfilled" ? each.value : null));
    expect(answers.map((each) => each?.kind)).toEqual(["refused", "failed", "failed"]);
    expect(JSON.stringify(answers).includes(MARKER)).toBe(false);
    expect([...printed, ...logs].join("\n").includes(MARKER)).toBe(false);
    done();
  });

  it("a page that isn't the app's own gets a kind, and nothing is asked", async () => {
    const { gateway, client, setup, stamp, done } = await hosted(async () => true);
    const answer = await answerPhoneCommand(
      { type: "readPhoneCodeUse", setupId: "setup-1", stamp: stamp() },
      { client, setup },
      () => false,
    );
    expect(answer).toEqual({ kind: "elsewhere" });
    expect(gateway.calls("device.pair.setupStatus")).toEqual([]);
    done();
  });

  it("whatever throws inside comes back as failed, with none of its words", async () => {
    const host = {
      client: {
        readPhoneCodeUse: () => Promise.reject(new Error(MARKER)),
        removePhoneCodeDevice: () => Promise.reject(new Error(MARKER)),
      },
      setup: { phoneCode: () => Promise.reject(new Error(MARKER)) },
    };
    for (const command of [
      { type: "makePhoneCode", stamp: STAMP },
      { type: "readPhoneCodeUse", setupId: "s", stamp: STAMP },
      { type: "removePhoneCodeDevice", setupId: "s", deviceId: "d", stamp: STAMP },
    ] as const)
      expect(await answerPhoneCommand(command, host, () => true)).toEqual({ kind: "failed" });
  });
});

describe("F-506: the web host refuses all three", () => {
  it("in a browser, no code is made, followed or used to remove a device", async () => {
    const asked: string[] = [];
    const staticDir = tempDir("clawtrate-static-");
    writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>Clawtrate</title>");
    const store = createStore(initialState);
    const runtime: HostRuntime = {
      client: {
        store,
        get state() {
          return store.get();
        },
        withdraw: () => {},
        readPhoneCodeUse: async () => (asked.push("read"), { kind: "failed" }),
        removePhoneCodeDevice: async () => (asked.push("remove"), { kind: "failed" }),
      } as unknown as ClawtrateClient,
      info: { kind: "web", version: "test", devGateway: null },
      // Even a policy that offers codes is refused here.
      policy: {
        setup: {
          look: async () => {},
          cancel: () => {},
          connect: async () => {},
          start: async () => {},
          install: async () => {},
          reset: () => {},
          phoneCode: async () => (asked.push("make"), { kind: "cancelled" }),
        },
      },
    };
    const token = "test-access-token";
    const host = startWebHost({
      runtime,
      staticDir,
      host: "127.0.0.1",
      port: 0,
      accessToken: token,
    });
    await new Promise((resolve) => host.server.once("listening", resolve));
    const base = `http://127.0.0.1:${(host.server.address() as AddressInfo).port}`;
    const socket = new WebSocket(`${base.replace("http", "ws")}/bridge`, {
      headers: { cookie: `${ACCESS_COOKIE}=${token}`, origin: base },
    });
    const results = new Map<string, { ok: boolean; error?: string }>();
    socket.on("message", (data) => {
      const message = JSON.parse(String(data)) as { type: string; id?: string; ok?: boolean };
      if (message.type === "result" && message.id)
        results.set(message.id, message as { ok: boolean; error?: string });
    });
    await new Promise((resolve) => socket.once("open", resolve));
    const commands = [
      { type: "makePhoneCode", stamp: STAMP },
      { type: "readPhoneCodeUse", setupId: "s", stamp: STAMP },
      { type: "removePhoneCodeDevice", setupId: "s", deviceId: "d", stamp: STAMP },
    ];
    commands.forEach((command, index) =>
      socket.send(JSON.stringify({ type: "command", id: `c${index}`, command })),
    );
    await until(() => results.size === commands.length);
    for (const [, result] of results)
      expect(result).toEqual({
        type: "result",
        id: expect.any(String),
        ok: false,
        error: NO_PHONE_CODES_HERE,
      });
    expect(asked).toEqual([]);
    socket.close();
    host.close();
  });
});
