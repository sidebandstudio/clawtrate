// Connect a phone (F-506, docs/design/setup.md §12): the host's own dialog comes first, names the
// gateway and what holding the code means, and the gateway is asked for a code only on its yes,
// only while the page that asked is still there, and only on the connection the screen was read on.

import {
  ADMIN_SCOPES,
  ClawtrateClient,
  createBridgeSession,
  INTERACTIVE_SCOPES,
  PHONE_CODE_HOLDING,
  randomId,
  toBase64,
  utf8Bytes,
  type PhoneCodeAnswer,
  type ReadStamp,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { FAST, identifiedGateway, URL_A } from "../../../packages/core/test/client-harness.ts";
import {
  deferred,
  memoryStorage,
  testHost,
  tokenKey,
  until,
} from "../../../packages/core/test/fake-gateway.ts";
import {
  PHONE_CODE_CALLER_GONE,
  SetupController,
  type Confirmation,
} from "../src/setup/controller.ts";

const STAMP: ReadStamp = { gatewayId: "gateway-test", target: 1, connectedAt: 42 };

function controller(answer: boolean | null) {
  const timeline: string[] = [];
  const asked: Confirmation[] = [];
  const client = {
    state: {
      connection: {
        gatewayUrl: "wss://gateway.example:443",
        status: "connected",
        connectedAt: 42,
      },
    },
    setSetup: () => {},
    store: { subscribe: () => () => {} },
    makePhoneCode: async (stamp: ReadStamp): Promise<PhoneCodeAnswer> => {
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

  it("a host without a dialog of its own makes no code", async () => {
    const { setup, timeline } = controller(null);
    await expect(setup.phoneCode(STAMP)).rejects.toThrow("no dialog");
    expect(timeline).toEqual([]);
  });

  it("a page that has gone by the dialog's yes gets nothing, and nothing is asked", async () => {
    const { setup, timeline } = controller(true);
    let here = true;
    const asking = setup.phoneCode(STAMP, () => here);
    here = false;
    await expect(asking).rejects.toThrow(PHONE_CODE_CALLER_GONE);
    expect(timeline).toEqual(["dialog"]);
  });

  it("a stamp of another hello than the live one asks no dialog and no code", async () => {
    const { setup, timeline } = controller(true);
    expect(await setup.phoneCode({ ...STAMP, connectedAt: 41 })).toEqual({ kind: "ended" });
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
  const client = new ClawtrateClient(testHost(gateway, storage), FAST);
  await client.start();
  await until(() => client.state.connection.canAdmin);
  const setup = new SetupController({
    client,
    open: () => Promise.reject(new Error("no look here")),
    stopPrograms: () => {},
    confirm,
  });
  const session = createBridgeSession(client, { setup });
  const stamp = (): ReadStamp => ({
    gatewayId: client.state.connection.gatewayId,
    target: client.state.connection.target,
    connectedAt: client.state.connection.connectedAt,
  });
  const done = () => {
    session.dispose();
    client.stop();
  };
  return { gateway, client, session, stamp, done };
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
      () =>
        client.state.connection.canAdmin &&
        client.state.connection.connectedAt !== opened.connectedAt,
    );
    yes.resolve(true);
    expect(await answer).toEqual({ kind: "ended" });
    expect(gateway.calls("device.pair.setupCode")).toEqual([]);
    done();
  });
});
