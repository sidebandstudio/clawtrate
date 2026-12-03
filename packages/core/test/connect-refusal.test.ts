// The gateway's refusal of this device's greeting (#1738): what it said reaches the connection's
// state, and so the Connect screen, the pairing panel and Settings, only as Get help shows a
// gateway's words (`gatewayWords`): a credential this client holds, anything that looks like one,
// and home folders taken out. The screen's own sentences around it are Clawtrate's.

import { describe, expect, it } from "vitest";
import { ClawtrateClient } from "../src/client.ts";
import { READ_SCOPES } from "../src/scopes.ts";
import { FAST, grantingGateway, KEY as TASK, openTask, URL_A } from "./client-harness.ts";
import { GatewayError, testHost, until } from "./fake-gateway.ts";

// Every marker below is made up, and put together at run time, so the repository's own leak
// check never reads a literal that looks like a real one.
const HELD = ["typed", "gateway", "token", "4417"].join("-");
const MARKERS = [
  ["sk", "live", "9b1e4c2d7f3a6b8c"].join("-"),
  ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJwaXAifQ", "bWFya2VyLXRocmVl"].join("."),
  ["hunter", "two", "marker"].join("-"),
  ["quoted", "marker", "with", "spaces"].join(" "),
  ["", "Users", "markerperson"].join("/"),
  [["pip", "markerpass"].join(":"), "gw.example"].join("@"),
];
const [KEY, JWT, ASSIGNED, QUOTED, HOME, SIGNED_IN] = MARKERS as [
  string,
  string,
  string,
  string,
  string,
  string,
];
const FORGED = `refused: ${KEY}; Authorization: Bearer ${JWT}; token=${ASSIGNED}; password: "${QUOTED}"; see ${HOME}/notes and wss://${SIGNED_IN}/x; held ${HELD}`;

/** A client that typed `HELD` for this gateway, and the gateway refusing it with `reply`. */
async function refused(reply: { code: string; details: Record<string, unknown> }) {
  const gateway = grantingGateway();
  gateway.connectReply = () => ({
    ok: false,
    error: { code: "UNAUTHORIZED", message: FORGED, details: reply.details },
  });
  const client = new ClawtrateClient(testHost(gateway), FAST);
  await client.start();
  void client.connect({ url: URL_A, token: HELD }).catch(() => {});
  return { client, gateway };
}

describe("#1738: a refusal's words on the Connect screen", () => {
  it("#1738: no planted marker, nor the credential this client holds, reaches the connection's message or hint; the gateway's other words stay", async () => {
    const { client } = await refused({
      code: "AUTH_TOKEN_MISMATCH",
      details: { code: "AUTH_TOKEN_MISMATCH", remediationHint: `Try again. ${FORGED}` },
    });
    await until(() => client.state.connection.error?.code === "AUTH_TOKEN_MISMATCH");
    const shown = JSON.stringify(client.state.connection);
    for (const marker of [...MARKERS, HELD]) expect(shown, marker).not.toContain(marker);
    expect(client.state.connection.error!.message).toMatch(/^refused: /);
    expect(client.state.connection.error!.hint).toMatch(/^Try again\. /);
    client.stop();
  });

  it("#1738: a pairing wait's message, from the gateway's hint, is scrubbed the same way", async () => {
    const { client } = await refused({
      code: "PAIRING_REQUIRED",
      details: { code: "PAIRING_REQUIRED", requestId: "req-1", remediationHint: FORGED },
    });
    await until(() => client.state.connection.status === "pairing");
    const shown = JSON.stringify(client.state.connection);
    for (const marker of [...MARKERS, HELD]) expect(shown, marker).not.toContain(marker);
    expect(client.state.connection.pairing!.message).toMatch(/^refused: /);
    client.stop();
  });

  it("#1738: an access request the gateway refuses keeps its error only as Get help shows a gateway's words", async () => {
    const { client, gateway } = await openTask({ held: READ_SCOPES });
    gateway.handlers["device.scopes.requestUpgrade"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: FORGED });
    };
    await client.requestAccess("admin").catch(() => {});
    await until(() => client.state.connection.upgrade.status === "error");
    const shown = JSON.stringify(client.state.connection.upgrade);
    for (const marker of MARKERS) expect(shown, marker).not.toContain(marker);
    expect(client.state.connection.upgrade.error).toMatch(/refused: /);
    client.stop();
  });

  it("#1738: a message waiting for access that the gateway refuses fails without the gateway's credentials in its outbox", async () => {
    const { client, gateway, transcript } = await openTask({ held: READ_SCOPES });
    gateway.handlers["device.scopes.requestUpgrade"] = () => {
      throw new GatewayError({ code: "UNAVAILABLE", message: FORGED });
    };
    client.sendMessage(TASK, "hello");
    await until(() => transcript().outbox[0]?.status === "failed");
    const kept = JSON.stringify({
      outbox: transcript().outbox,
      upgrade: client.state.connection.upgrade,
    });
    for (const marker of MARKERS) expect(kept, marker).not.toContain(marker);
    client.stop();
  });
});
