// An access request's answer (`device.scopes.requestUpgrade`, `device.scopes.waitUpgrade`) is
// the gateway's text: a gateway that repeats this device's token in it never puts the token into
// `connection.upgrade`, the state every viewer gets and shows (#1247).
import { describe, expect, it } from "vitest";
import { ClawtrateClient } from "../src/client.ts";
import type { ClawtrateHost } from "../src/host.ts";
import { READ_SCOPES } from "../src/scopes.ts";
import { FAST, KEY, URL_A, openTask } from "./client-harness.ts";
import {
  FakeGateway,
  GatewayError,
  deferred,
  memoryStorage,
  testHost,
  tokenKey,
  until,
} from "./fake-gateway.ts";

/** A made-up device token, as the other scrub tests use. */
const SECRET = 'make-believe-"device"-credential';
/** The request id a gateway that echoes the token answers with. */
const ECHOED_ID = `up-${SECRET}`;

/** This device's saved pairing, read access only, with the made-up token. */
const readPairing = () =>
  memoryStorage({
    connection: JSON.stringify({ url: URL_A, token: null }),
    [tokenKey(URL_A)]: JSON.stringify({
      token: SECRET,
      grantedScopes: READ_SCOPES,
      heldScopes: READ_SCOPES,
    }),
  });

async function readClient(host: Partial<ClawtrateHost> = {}) {
  const gateway = new FakeGateway();
  const storage = readPairing();
  const client = new ClawtrateClient({ ...testHost(gateway, storage), ...host }, FAST);
  await client.start();
  await until(() => client.state.connection.status === "connected");
  return { gateway, client };
}

/** Every text a viewer gets of the access request, as one string. */
const shown = (client: ClawtrateClient) =>
  Object.values(client.state.connection.upgrade).flat().join("\n");

describe("an access request's answer that repeats the device token", () => {
  it("keeps the token out of the pending request's id, approve command and note", async () => {
    const { gateway, client } = await readClient({
      approvalInstructions: (_url, requestId) => ({
        command: `openclaw devices approve ${requestId}`,
        note: `Approve request ${requestId} there.`,
      }),
    });
    try {
      gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: ECHOED_ID });
      gateway.handlers["device.scopes.waitUpgrade"] = () => deferred<unknown>().promise;
      await client.requestAccess();
      await until(() => client.state.connection.upgrade.status === "pending");
      expect(shown(client)).not.toContain(SECRET);
      expect(client.state.connection.upgrade).toMatchObject({
        requestId: "up-[credential]",
        approveCommand: "openclaw devices approve up-[credential]",
        approveNote: "Approve request up-[credential] there.",
      });
    } finally {
      client.stop();
    }
  });

  it("keeps the token out of a refused request, which still says it was refused", async () => {
    const { gateway, client } = await readClient();
    try {
      gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: ECHOED_ID });
      gateway.handlers["device.scopes.waitUpgrade"] = () => ({
        status: "rejected",
        requestId: ECHOED_ID,
      });
      await client.requestAccess();
      await until(() => client.state.connection.upgrade.status === "rejected");
      expect(shown(client)).not.toContain(SECRET);
      expect(client.state.connection.upgrade).toMatchObject({
        requestId: "up-[credential]",
        approveCommand: "openclaw devices approve up-[credential]",
        error: "The gateway's owner did not approve sending and answering from this device.",
      });
    } finally {
      client.stop();
    }
  });

  it("keeps the token out of an expired request, which still says it expired", async () => {
    const { gateway, client } = await readClient();
    try {
      gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: ECHOED_ID });
      gateway.handlers["device.scopes.waitUpgrade"] = () => ({
        status: "expired",
        requestId: ECHOED_ID,
      });
      await client.requestAccess();
      await until(() => client.state.connection.upgrade.status === "expired");
      expect(shown(client)).not.toContain(SECRET);
      expect(client.state.connection.upgrade).toMatchObject({
        requestId: "up-[credential]",
        approveCommand: "openclaw devices approve up-[credential]",
        error: "The request to send and answer from this device expired before it was approved.",
      });
    } finally {
      client.stop();
    }
  });

  it("keeps the token out of a failed request's words, which still say what failed", async () => {
    const { gateway, client } = await readClient();
    try {
      gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: ECHOED_ID });
      gateway.handlers["device.scopes.waitUpgrade"] = () => {
        throw new GatewayError({
          code: "UNAVAILABLE",
          message: `token ${SECRET} is not allowed here`,
        });
      };
      await client.requestAccess();
      await until(() => client.state.connection.upgrade.status === "error");
      expect(shown(client)).not.toContain(SECRET);
      expect(client.state.connection.upgrade.error).toBe(
        "Access could not be requested: token [credential] is not allowed here",
      );
    } finally {
      client.stop();
    }
  });

  it("keeps the token out of a message that waited for the access, which still says why it wasn't sent", async () => {
    const { client, gateway, transcript } = await openTask({
      storage: readPairing(),
      held: READ_SCOPES,
    });
    try {
      gateway.handlers["device.scopes.requestUpgrade"] = () => {
        throw new GatewayError({
          code: "UNAVAILABLE",
          message: `token ${SECRET} is not allowed here`,
        });
      };
      client.sendMessage(KEY, "Read the notes.");
      await until(() => transcript().outbox[0]?.status === "failed");
      expect(transcript().outbox[0]?.error).toBe(
        "Access could not be requested: token [credential] is not allowed here",
      );
    } finally {
      client.stop();
    }
  });
});
