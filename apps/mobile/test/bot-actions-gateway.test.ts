// A pin on Home through a gateway's client (F-014): core's gateway client keeps the person's
// arrangement in the gateway's `users.prefs`. On the engine the arrangement is this phone's own,
// as bot-actions.test.ts checks.

import {
  CONNECTION_CHANGED_AFTER_SEND,
  gatewayStamp,
  INTERACTIVE_SCOPES,
  READ_SCOPES,
} from "@clawtrate/core";
import { expect, it } from "vitest";
import { FAST, openTask } from "../../../packages/core/test/client-harness.ts";
import { until } from "../../../packages/core/test/fake-gateway.ts";

it("F-014: a sent pin with a lost answer is unconfirmed on the same connection", async () => {
  const { client, gateway } = await openTask({ client: { ...FAST, requestTimeoutMs: 120 } });
  gateway.handlers["users.prefs.get"] = () => ({ status: "ok", entries: {} });
  gateway.handlers["users.prefs.set"] = () => new Promise(() => {});
  try {
    await until(() => client.state.connection.gatewayId !== null);
    const stamp = gatewayStamp(client.state.connection);
    await expect(
      client.changeSidebar({ op: "pin", botId: "pip", pinned: true }, null, { stamp }),
    ).rejects.toThrow(CONNECTION_CHANGED_AFTER_SEND);
    expect(gateway.calls("users.prefs.set")).toHaveLength(1);
    expect(gatewayStamp(client.state.connection)).toEqual(stamp);
  } finally {
    client.stop();
  }
});

it("F-014: a pin is shown when getting write access first reconnects to the same gateway", async () => {
  const { client, gateway } = await openTask({ held: READ_SCOPES });
  gateway.handlers["users.prefs.get"] = () => ({ status: "ok", entries: {} });
  gateway.handlers["users.prefs.set"] = () => ({ status: "ok" });
  gateway.handlers["device.scopes.requestUpgrade"] = () => ({
    requestId: "pin-upgrade",
    status: "pending",
  });
  gateway.handlers["device.scopes.waitUpgrade"] = () => ({
    requestId: "pin-upgrade",
    status: "approved",
    deviceToken: "token-W",
    scopes: [...INTERACTIVE_SCOPES],
  });
  try {
    await until(() => client.state.connection.gatewayId !== null);
    const stamp = gatewayStamp(client.state.connection);
    await client.changeSidebar({ op: "pin", botId: "pip", pinned: true }, null, { stamp });
    expect(gateway.connects).toHaveLength(2);
    expect(client.state.sidebar?.prefs?.pins).toEqual(["pip"]);
  } finally {
    client.stop();
  }
});
