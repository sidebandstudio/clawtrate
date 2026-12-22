// Linking a bot to Slack or Discord is offered by no engine yet: every command of it is refused as
// one the engine doesn't answer, and nothing reaches the engine or changes the state.
import type { BridgeCommand } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { createEngineClient, createEngineSession, NotAvailable } from "../src/index.ts";

describe("#4187: linking a bot to Slack or Discord, off for now", () => {
  it("#4187: refuses every link command as not offered, and sends nothing", async () => {
    let opened = 0;
    const client = createEngineClient({
      credential: "unused",
      open: () => {
        opened += 1;
        throw new Error("nothing is opened");
      },
    });
    const session = createEngineSession(client);
    const before = client.state;
    const stamp = { gatewayId: "engine", target: 1, hello: 2 };
    const commands: BridgeCommand[] = [
      { type: "startServiceLink", service: "slack", stamp },
      { type: "startServiceLink", service: "discord", stamp },
      { type: "cancelServiceLink", stamp },
      {
        type: "confirmServiceLink",
        request: "request-1",
        placeId: "D01",
        botId: "otto",
        replaces: null,
        reviewed: 1,
        stamp,
      },
      { type: "changeServiceLinkBot", linkId: "link-1", botId: "pip", reviewed: 1, stamp },
      { type: "setServiceLinkUse", linkId: "link-1", on: true, reviewed: 1, stamp },
      { type: "setServiceLinkRead", linkId: "link-1", on: true, reviewed: 1, stamp },
      { type: "readServiceChannels", linkId: "link-1", stamp },
      {
        type: "changeServiceLinkPlace",
        linkId: "link-1",
        placeId: "C01",
        reviewed: 1,
        stamp,
      },
      { type: "retryServiceLinks", stamp },
      { type: "unlinkService", linkId: "link-1", reviewed: 1, stamp },
    ];
    for (const command of commands)
      await expect(session.apply(command), command.type).rejects.toBeInstanceOf(NotAvailable);
    expect(opened).toBe(0);
    expect(client.state).toBe(before);
    expect(client.state.serviceLinks).toBeUndefined();
  });
});
