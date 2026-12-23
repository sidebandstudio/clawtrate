// Slack and Discord as the client keeps them, and the person's steps in linking a bot (#4187): on
// an engine of the test's own, with a stand-in of the channel service. No account is real.
import type { BridgeCommand, ServicePage } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { chatService, DIRECT } from "../../engine/test/chat-service-stand-in.ts";
import { NotAvailable } from "../src/index.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const stampOf = ({ client }: Peer) => {
  const { gatewayId, hello, target } = client.state.connection;
  return { gatewayId, hello, target };
};

async function linking() {
  const service = await chatService();
  const e = await engine([], {
    chat: { origin: service.origin },
    agent: { capabilities: { answersOnly: true } },
  });
  const opened: ServicePage[] = [];
  const me = await peer(e.address, { policy: { openService: (page) => void opened.push(page) } });
  const ada = await bot(me, "Ada");
  const bea = await bot(me, "Bea");
  for (const id of [ada, bea]) await until(me.client, () => me.client.bot(id)?.status === "ready");
  const links = () => me.client.state.serviceLinks!;
  const start = async () => {
    await me.apply({ type: "startServiceLink", service: "slack", stamp: stampOf(me) });
    return opened.at(-1)!;
  };
  return { service, e, me, ada, bea, opened, links, start };
}

describe("#4187: linking a bot to Slack or Discord", () => {
  it("#4187: is not there on an engine that offers neither, and nothing is sent for it", async () => {
    const e = await engine([]);
    const me = await peer(e.address);
    await connected(me.client);
    expect(me.client.state.serviceLinks).toBeUndefined();
    const stamp = stampOf(me);
    const commands: BridgeCommand[] = [
      { type: "startServiceLink", service: "slack", stamp },
      { type: "cancelServiceLink", stamp },
      {
        type: "confirmServiceLink",
        request: "r",
        placeId: "D1",
        botId: "b",
        replaces: null,
        reviewed: 1,
        stamp,
      },
      { type: "changeServiceLinkBot", linkId: "l", botId: "b", reviewed: 1, stamp },
      { type: "setServiceLinkUse", linkId: "l", on: true, reviewed: 1, stamp },
      { type: "setServiceLinkRead", linkId: "l", on: true, reviewed: 1, stamp },
      { type: "readServiceChannels", linkId: "l", stamp },
      { type: "changeServiceLinkPlace", linkId: "l", placeId: "C2", reviewed: 1, stamp },
      { type: "retryServiceLinks", stamp },
      { type: "unlinkService", linkId: "l", reviewed: 1, stamp },
    ];
    for (const command of commands)
      await expect(me.apply(command), command.type).rejects.toBeInstanceOf(NotAvailable);
    const calls = me.sockets
      .flatMap(({ sent }) => sent)
      .filter(({ kind }) => /^serviceLinks/.test(String(kind)));
    expect(calls).toEqual([]);
  });

  it("#4187: goes from the browser to a linked bot, which can be changed and unlinked", async () => {
    const { ada, bea, links, me, service, start } = await linking();
    expect(links()).toMatchObject({ offered: ["slack"], links: [], linking: null });
    const { finish, request, url } = await start();
    expect(url).toBe(`${service.origin}/link/${request}`);
    await until(me.client, () => links().linking?.step === "browser");
    await finish("good");
    const confirm = await until(me.client, () => {
      const { linking: at } = links();
      return at?.step === "confirm" && at;
    });
    expect(confirm).toMatchObject({ request, placeId: DIRECT.placeId, direct: true });
    const confirming = (reviewed: number) =>
      me.apply({
        type: "confirmServiceLink",
        request,
        placeId: DIRECT.placeId,
        botId: ada,
        replaces: null,
        reviewed,
        stamp: stampOf(me),
      });
    await expect(confirming(links().reviewed - 1)).rejects.toThrow("has changed");
    await confirming(links().reviewed);
    const link = await until(me.client, () => links().links[0]);
    expect(link).toMatchObject({ botId: ada, by: null, trouble: null, workspace: "Harbour" });

    // Drawn before the link was as it is now.
    const change = { linkId: link.id, botId: bea, stamp: stampOf(me) };
    await expect(
      me.apply({ type: "changeServiceLinkBot", ...change, reviewed: 0 }),
    ).rejects.toThrow("has changed");
    await me.apply({ type: "changeServiceLinkBot", ...change, reviewed: links().reviewed });
    await until(me.client, () => links().links[0]?.botId === bea);
    await me.apply({
      type: "unlinkService",
      linkId: link.id,
      reviewed: links().reviewed,
      stamp: stampOf(me),
    });
    await until(me.client, () => links().links.length === 0);
    expect(service.links.size).toBe(0);
  });

  it("#4187: starts nothing where the host can't open a browser, and leaves with the connection", async () => {
    const { e, me } = await linking();
    const other = await peer(e.address);
    await until(other.client, (state) => state.serviceLinks !== undefined);
    await expect(
      other.apply({ type: "startServiceLink", service: "slack", stamp: stampOf(other) }),
    ).rejects.toBeInstanceOf(NotAvailable);
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    expect(me.client.state.serviceLinks).toBeUndefined();
  });
});
