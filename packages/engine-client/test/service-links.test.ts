// Slack and Discord as the client keeps them, and the person's steps in linking a bot (#4187): on
// an engine of the test's own, with a stand-in of the channel service. No account is real.
import type { BridgeCommand, ServicePage } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  CHANNEL,
  chatService,
  DIRECT,
  discord,
  DISCORD_CHANNEL,
  DISCORD_DIRECT,
} from "../../engine/test/chat-service-stand-in.ts";
import { NotAvailable } from "../src/index.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

const stampOf = ({ client }: Peer) => {
  const { gatewayId, hello, target } = client.state.connection;
  return { gatewayId, hello, target };
};

type Change = (frame: Record<string, unknown>) => void;
/**
 * `rewrite` changes what the client sends, `reshape` what it is sent (`peer`). `both`: the engine
 * offers Discord too.
 */
async function linking({
  both = false,
  ...changes
}: { rewrite?: Change; reshape?: Change; both?: boolean } = {}) {
  const service = await chatService();
  const e = await engine([], {
    chat: { origin: service.origin, work: true, ...(both && { discordKey: discord().key }) },
    agent: { capabilities: { answersOnly: true } },
  });
  const opened: ServicePage[] = [];
  const me = await peer(e.address, {
    policy: { openService: (page) => void opened.push(page) },
    ...changes,
  });
  const ada = await bot(me, "Ada");
  const bea = await bot(me, "Bea");
  for (const id of [ada, bea]) await until(me.client, () => me.client.bot(id)?.status === "ready");
  const links = () => me.client.state.serviceLinks!;
  const start = async (of: "slack" | "discord" = "slack") => {
    await me.apply({ type: "startServiceLink", service: of, stamp: stampOf(me) });
    return opened.at(-1)!;
  };
  const at = (step: string) => until(me.client, () => links().linking?.step === step);
  /** Links the bot to the place asked about, and gives that link. `replaces`: the one there. */
  const confirm = async (placeId: string, botId: string, replaces: string | null = null) => {
    const asked = await until(me.client, () => {
      const { linking: now } = links();
      return now?.step === "confirm" && now;
    });
    expect(asked.placeId).toBe(placeId);
    const { reviewed } = links();
    const { request } = asked;
    const stamp = stampOf(me);
    await me.apply({
      type: "confirmServiceLink",
      request,
      placeId,
      botId,
      replaces,
      reviewed,
      stamp,
    });
    return until(me.client, () => links().links.find((each) => each.placeId === placeId));
  };
  /** The person's own conversation linked to Ada, and Link a channel pressed there. */
  const channel = async (of: "slack" | "discord" = "slack") => {
    const { finish } = await start(of);
    await finish("good");
    const direct = of === "slack" ? DIRECT : DISCORD_DIRECT;
    const { id: linkId } = await confirm(direct.placeId, ada);
    return () => me.apply({ type: "linkServiceChannel", linkId, stamp: stampOf(me) });
  };
  return { service, e, me, ada, bea, opened, links, start, at, confirm, channel };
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
      { type: "linkServiceChannel", linkId: "l", stamp },
      { type: "cancelServiceLink", linkingId: "l", stamp },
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
      { type: "readServiceWaits", key: "t", stamp },
      { type: "decideServiceWait", seq: 1, decision: "post", digest: "d", stamp },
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
    const { engine: asked, finish, request, service: of, url } = await start();
    expect(url).toBe(`${service.origin}/link/${request}`);
    // Where the question that follows stands.
    expect([of, asked]).toEqual(["slack", me.client.state.connection.gatewayId]);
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

    // What the bot may use there, on and off again.
    expect(link.use).toBe("off");
    for (const on of [true, false]) {
      const set = { linkId: link.id, on, stamp: stampOf(me) };
      await expect(
        me.apply({ type: "setServiceLinkUse", ...set, reviewed: links().reviewed - 1 }),
      ).rejects.toThrow("has changed");
      await me.apply({ type: "setServiceLinkUse", ...set, reviewed: links().reviewed });
      await until(me.client, () => links().links[0]?.use === (on ? "on" : "off"));
    }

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

  it("#4187: the engine says what a person may change of a link, and one that says nothing offers none", async () => {
    let silent = false;
    const { ada, bea, channel, confirm, links, me, service } = await linking({
      reshape: ({ serviceLinks }) => {
        const said = serviceLinks as { links: { offers?: unknown }[] } | undefined;
        if (silent) for (const each of said?.links ?? []) delete each.offers;
      },
    });
    const linkChannel = await channel();
    const made = await until(me.client, () => {
      const { linking: now } = links();
      return now?.step === "linked" && now;
    });
    expect(made.appId).toBe("A0CLAWTRATE");
    expect(links().links).toMatchObject([{ botId: ada, offers: ["use"] }]);
    silent = true;
    await linkChannel();
    await until(me.client, () => links().linking?.step === "command");
    service.mention(`${service.signedIn.at(-1)}.r2`, CHANNEL);
    await confirm(CHANNEL.placeId, bea);
    expect(links().links.map(({ offers }) => offers)).toEqual([undefined, undefined]);
  });

  it("#7817: with more than 32 bots that can't be linked, every one of them is said", async () => {
    const cannotLink = Array.from({ length: 33 }, (_, at) => ({ botId: `bot-${at}`, why: "kiro" }));
    const { links } = await linking({
      reshape: ({ serviceLinks }) => {
        if (serviceLinks) Object.assign(serviceLinks, { cannotLink });
      },
    });
    expect(links().cannotLink).toEqual(cannotLink);
  });

  it("#6414: a linked channel goes to another bot, and stays the same link", async () => {
    const { ada, bea, channel, confirm, links, me, service } = await linking();
    const linkChannel = await channel();
    const chosen = async (request: string) => {
      await linkChannel();
      await until(me.client, () => links().linking?.step === "command");
      service.mention(`${service.signedIn.at(-1)}.${request}`, CHANNEL);
    };
    await chosen("r2");
    const { id } = await confirm(CHANNEL.placeId, ada);
    await chosen("r3");
    await confirm(CHANNEL.placeId, bea, id);
    await until(me.client, () =>
      links().links.some((each) => each.id === id && each.botId === bea),
    );
    expect(links().links).toHaveLength(2);
  });

  it("#6414: what another computer has is asked about once more, and linked after the yes", async () => {
    const { ada, at, links, me, service, start } = await linking();
    const { placeId } = DIRECT;
    service.elsewhere.add(placeId);
    const { finish, request } = await start();
    await finish("good");
    await at("confirm");
    const confirming = (more: { instead?: true } = {}) =>
      me.apply({
        ...{ type: "confirmServiceLink", request, placeId, botId: ada, replaces: null },
        ...{ reviewed: links().reviewed, stamp: stampOf(me), ...more },
      });
    expect(links().linking).not.toHaveProperty("elsewhere");
    await confirming();
    await until(me.client, () => {
      const { linking: now } = links();
      return now?.step === "confirm" && now.elsewhere;
    });
    expect(links().links).toEqual([]);
    await confirming({ instead: true });
    const link = await until(me.client, () => links().links[0]);
    expect(link).toMatchObject({ placeId, botId: ada, trouble: null });
  });

  it("#4187: a page says whether its linking still waits for the browser, went on, or is over", async () => {
    const { at, links, me, start } = await linking();
    const first = await start();
    await at("browser");
    expect(first.stands()).toBe("waiting");
    await me.apply({
      type: "cancelServiceLink",
      linkingId: links().linkingId!,
      stamp: stampOf(me),
    });
    await until(me.client, () => links().linking === null);
    expect(first.stands()).toBe("over");

    const second = await start();
    await at("browser");
    await second.finish("good");
    await at("confirm");
    expect(second.stands()).toBe("on");
    expect(links().linkingId).toEqual(expect.any(String));
    // The question is the second's alone.
    expect(first.stands()).toBe("over");
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    expect(second.stands()).toBe("waiting");
  });

  it("#4187: Read channel goes on over Slack's page and off at once, and says why it stayed off", async () => {
    const { ada, channel, confirm, links, me, opened, service } = await linking();
    service.canRead = true;
    service.placeName = "general";
    const linkChannel = await channel();
    await linkChannel();
    await until(me.client, () => links().linking?.step === "command");
    service.mention(`${service.signedIn.at(-1)}.r2`, CHANNEL);
    const { id: linkId } = await confirm(CHANNEL.placeId, ada);
    const link = () => links().links.find(({ id }) => id === linkId)!;
    await until(me.client, () => link().read === "off");
    expect(link().offers).toEqual(["read"]);

    const pages = opened.length;
    const set = (on: boolean, back = 0) =>
      me.apply({
        type: "setServiceLinkRead",
        linkId,
        on,
        reviewed: links().reviewed - back,
        stamp: stampOf(me),
      });
    await expect(set(true, 1)).rejects.toThrow("has changed");
    expect(opened).toHaveLength(pages);

    await set(true);
    const first = opened.at(-1)!;
    expect(first.url).toBe(`${service.origin}/link/${first.request}`);
    await until(me.client, () => link().read === "asking");
    expect(first.stands()).toBe("waiting");
    await set(false);
    await until(me.client, () => link().read === "off");
    expect(first.stands()).toBe("over");

    await set(true);
    await until(me.client, () => link().read === "asking");
    await expect(opened.at(-1)!.finish("bad")).rejects.toThrow("still off");
    await until(me.client, () => link().readEnded === "refused");

    await set(true);
    const last = opened.at(-1)!;
    await until(me.client, () => link().read === "asking");
    await last.finish("good");
    await until(me.client, () => link().read === "on");
    expect(link()).not.toHaveProperty("readEnded");
    expect(link().place).toBe("#general");
    expect(last.stands()).toBe("on");
    // Nothing is opened for one that is on already.
    const now = opened.length;
    await set(true);
    expect(opened).toHaveLength(now);
    await set(false);
    await until(me.client, () => link().read === "off");
    expect(service.reading.size).toBe(0);
  });

  it("#4187: a page is over once its linking was refused or the other service is being linked", async () => {
    const { at, links, me, opened, start } = await linking({ both: true });
    const refused = await start();
    await at("browser");
    await expect(refused.finish("bad")).rejects.toThrow();
    await at("ended");
    expect(refused.stands()).toBe("over");

    const slack = await start();
    await at("browser");
    expect(slack.stands()).toBe("waiting");
    await me.apply({ type: "startServiceLink", service: "discord", stamp: stampOf(me) });
    await until(me.client, () => links().linking?.service === "discord");
    expect(slack.stands()).toBe("over");
    expect(opened.at(-1)!.stands()).toBe("waiting");
  });

  it("#4187: a page is over once the app shows another engine, which gets nothing of it", async () => {
    const { at, me, start } = await linking();
    const { stands } = await start();
    await at("browser");
    const other = await engine([]);
    const { gatewayId } = me.client.state.connection;
    await me.client.connect({ url: other.address });
    await until(
      me.client,
      ({ connection }) => connection.status === "connected" && connection.gatewayId !== gatewayId,
    );
    expect(me.client.state.serviceLinks).toBeUndefined();
    expect(stands()).toBe("over");
  });

  it("#9534: a device that isn't marked as the owner's is told what it could link, until it is marked", async () => {
    const { e, me } = await linking({ both: true });
    expect(me.client.state.connection).not.toHaveProperty("servicesOnceMarked");
    const { code } = (await me.client.call("device.code.create", {})) as { code: string };
    const device = await peer(e.address, {
      pair: { code, name: "Laptop" },
      // A newer engine may offer one this app doesn't know.
      reshape: (frame) =>
        Array.isArray(frame.servicesOnceMarked) && frame.servicesOnceMarked.push("letters"),
    });
    await connected(device.client);
    await until(device.client, ({ connection }) => connection.servicesOnceMarked !== undefined);
    expect(device.client.state.connection.servicesOnceMarked).toEqual(["slack", "discord"]);
    expect(device.client.state.serviceLinks).toBeUndefined();
    const [{ id: deviceId }] = (await me.client.read("devices.list", {})) as [{ id: string }];
    const asked = (await device.client.call("device.owner.ask", {})) as { code: string };
    await me.client.call("device.owner.set", { deviceId, ownerDevice: true, code: asked.code });
    await until(device.client, ({ serviceLinks }) => serviceLinks !== undefined);
    expect(device.client.state.connection).not.toHaveProperty("servicesOnceMarked");
  });

  it("#4187: a service a newer engine offers and this app doesn't know is left out, and the others work", async () => {
    let step: object | null = { step: "browser", service: "teams" };
    const { ada, confirm, links, start } = await linking({
      reshape: ({ serviceLinks }) => {
        if (!serviceLinks) return;
        const said = serviceLinks as { offered: string[]; links: object[]; linking: unknown };
        said.offered.unshift("teams");
        said.links.unshift({ id: "link-teams", service: "teams", botId: "ada", by: null });
        if (step) said.linking = step;
      },
    });
    expect(links()).toMatchObject({ offered: ["slack"], links: [], linking: null });
    step = null;
    const { finish } = await start();
    await finish("good");
    await confirm(DIRECT.placeId, ada);
    expect(links().links.map(({ service }) => service)).toEqual(["slack"]);
  });

  it("#4187: a channel is linked by mentioning the app there, with no page opened", async () => {
    const { at, bea, channel, confirm, opened, service } = await linking();
    const linkChannel = await channel();
    await linkChannel();
    await at("command");
    // The one page is the direct conversation's.
    expect(opened).toHaveLength(1);
    service.mention(`${service.signedIn.at(-1)}.r2`, CHANNEL);
    expect(await confirm(CHANNEL.placeId, bea)).toMatchObject({ botId: bea, direct: false });
    expect(service.links.size).toBe(2);
  });

  it("#4187: where the channel service can't link one that way, Slack's page opens, and the mention follows it", async () => {
    const { at, bea, channel, confirm, opened, service } = await linking();
    const linkChannel = await channel();
    service.calling = (call) => (call.kind === "channel" ? { refused: "refused" } : undefined);
    await linkChannel();
    await at("browser");
    expect(opened).toHaveLength(2);
    const { finish, request, stands, url } = opened[1]!;
    expect(url).toBe(`${service.origin}/link/${request}`);
    expect(stands()).toBe("waiting");
    await finish("good");
    await at("command");
    service.mention(request, CHANNEL);
    expect(await confirm(CHANNEL.placeId, bea)).toMatchObject({ botId: bea, direct: false });
  });

  it("#4187: on an engine that doesn't have that call yet, a channel is linked over Slack's page too", async () => {
    // Under a name no engine has, it is answered as an engine without it answers.
    const { at, bea, channel, confirm, opened, service } = await linking({
      rewrite: (frame) => {
        if (frame.kind === "serviceLinks.channel") frame.kind = "serviceLinks.notYet";
      },
    });
    const linkChannel = await channel();
    await linkChannel();
    await at("browser");
    expect(opened).toHaveLength(2);
    const { finish, request, service: of } = opened[1]!;
    expect(of).toBe("slack");
    await finish("good");
    await at("command");
    service.mention(request, CHANNEL);
    expect(await confirm(CHANNEL.placeId, bea)).toMatchObject({ botId: bea, direct: false });
  });

  it("#5898: the confirmation carries the signed-in Discord name only when the service gives one", async () => {
    const { start, at, links, service, confirm, ada, me } = await linking({ both: true });
    const { finish } = await start("discord");
    await finish("good");
    await at("confirm");
    expect(links().linking).toMatchObject({ person: service.discordAccount.person });
    const { id: linkId } = await confirm(DISCORD_DIRECT.placeId, ada);
    await me.apply({ type: "linkServiceChannel", linkId, stamp: stampOf(me) });
    await at("command");
    service.mention(`${service.signedIn.at(-1)}.r2`, DISCORD_CHANNEL);
    await at("confirm");
    expect(links().linking).not.toHaveProperty("person");
  });

  it("#5460: a channel in Discord is linked by the command there, with no page opened", async () => {
    const { at, bea, channel, confirm, links, me, opened, service } = await linking({ both: true });
    const linkChannel = await channel("discord");
    await linkChannel();
    await at("command");
    expect(links().linking).toMatchObject({ service: "discord" });
    expect(opened).toHaveLength(1);
    service.mention(`${service.signedIn.at(-1)}.r2`, DISCORD_CHANNEL);
    const made = await confirm(DISCORD_CHANNEL.placeId, bea);
    expect(made).toMatchObject({ botId: bea, direct: false });
    expect(service.links.size).toBe(2);
    const gone = { type: "linkServiceChannel", linkId: "gone", stamp: stampOf(me) } as const;
    await expect(me.apply(gone)).rejects.toThrow("has changed");
  });

  it.each(["the channel service can't link one that way", "the engine doesn't have that call yet"])(
    "#5460: Discord's page opens where %s, and the command follows it",
    async (why) => {
      const old = why.startsWith("the engine");
      const { at, bea, channel, confirm, opened, service } = await linking({
        both: true,
        rewrite: (frame) => {
          if (old && frame.kind === "serviceLinks.channel") frame.kind = "serviceLinks.notYet";
        },
      });
      const linkChannel = await channel("discord");
      if (!old)
        service.calling = (call) => (call.kind === "channel" ? { refused: "refused" } : undefined);
      await linkChannel();
      await at("browser");
      expect(opened).toHaveLength(2);
      const { finish, request, service: of, stands } = opened[1]!;
      expect([of, stands()]).toEqual(["discord", "waiting"]);
      await finish("good");
      await at("command");
      service.mention(request, DISCORD_CHANNEL);
      const made = await confirm(DISCORD_CHANNEL.placeId, bea);
      expect(made).toMatchObject({ botId: bea, direct: false });
    },
  );

  it("#5898: the first Discord link ends with an update reason and opens no browser until a compatible attempt", async () => {
    const { at, e, links, me, opened, service, start } = await linking({ both: true });
    service.protocol++;
    const attempt = start("discord");
    await until(me.client, () => links().outdated === true);
    e.clock.advance(11_000);
    await expect(attempt).rejects.toThrow("Nothing was linked.");
    await at("ended");
    expect(links().linking).toEqual({ step: "ended", service: "discord", why: "outdated" });
    expect(links()).not.toHaveProperty("outdated");
    expect(opened).toEqual([]);
    service.protocol--;
    await start("discord");
    await at("browser");
    expect(opened).toHaveLength(1);
  });

  it("#5859: says that the engine is too old for the channel service, until that takes it again", async () => {
    const { ada, confirm, e, links, me, service, start } = await linking();
    const { finish } = await start();
    await finish("good");
    await confirm(DIRECT.placeId, ada);
    expect(links()).not.toHaveProperty("outdated");
    service.protocol += 1;
    service.cut();
    await until(me.client, () => !links().reachable);
    e.clock.advance(2_000);
    await until(me.client, () => links().outdated === true);
    expect(links().reachable).toBe(false);
    service.protocol -= 1;
    await me.apply({ type: "retryServiceLinks", stamp: stampOf(me) });
    await until(me.client, () => links().reachable);
    expect(links()).not.toHaveProperty("outdated");
  });

  it("#4726: Delete bot… says a link ends for the bot that has it, and not for another", async () => {
    const { ada, bea, confirm, me, start } = await linking();
    const { finish } = await start();
    await finish("good");
    await confirm(DIRECT.placeId, ada);
    const ends = async (botId: string) => (await me.apply({ type: "readBotDelete", botId })).ends;
    expect(await ends(ada)).toEqual({ accounts: false, links: true });
    expect(await ends(bea)).toEqual({ accounts: false, links: false });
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
