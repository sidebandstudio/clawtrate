import { deliverChatLink, type Bot, type BotHome } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { chatLinkUnready, chatLinkWaits, chatLinkWaitsFor } from "../src/chat-link-ready.ts";
import { chatLinkTarget, LINK_WORDS, type ChatDelivery } from "../src/chat-links.ts";

const HERE = "11111111-1111-4111-8111-111111111111";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const OTHER = "44444444-4444-4444-8444-444444444444";

const otto = { id: "otto", name: "Otto" } as Bot;
const here = (change: Partial<BotHome> = {}): BotHome => ({
  id: "here",
  name: "This PC",
  current: true,
  connected: true,
  gatewayId: HERE,
  bots: [otto],
  tasksByBot: { otto: [] },
  ...change,
});
/** Another computer, connected with its bots read unless `change` says otherwise. */
const studio = (change: Partial<BotHome> = {}): BotHome => ({
  id: "studio",
  name: "Studio",
  kind: "code",
  current: false,
  connected: true,
  gatewayId: STUDIO,
  bots: [otto],
  tasksByBot: { otto: [] },
  ...change,
});
/** As the host lists a computer whose engine hasn't said its id since the app started. */
const coldStudio = studio({ connected: false, gatewayId: null, bots: [], tasksByBot: {} });

const delivery = (raw: string) => deliverChatLink(1, raw) as ChatDelivery;
const linkTo = (gateway: string) =>
  delivery(`clawtrate://chat?bot=otto&gateway=${gateway}&text=Hi`);

describe("When a chat link waits for a machine", () => {
  it("#103: a link waits while a machine whose engine id isn't known yet may be the one it names", () => {
    expect(chatLinkWaits(linkTo(STUDIO), [here(), coldStudio])).toBe(true);
    expect(
      chatLinkWaits(linkTo(OTHER), [here(), coldStudio]),
      "an id no listed machine carries may still be that one's",
    ).toBe(true);
    expect(chatLinkWaits(linkTo(STUDIO), [here(), studio()]), "connected and read").toBe(false);
    expect(chatLinkWaits(linkTo(OTHER), [here(), studio()]), "every id known").toBe(false);
  });

  it("#103: a link waits while its own machine is connecting or reading its bots", () => {
    expect(
      chatLinkWaits(linkTo(STUDIO), [here(), studio({ connected: false })]),
      "the view kept from last time, its engine not connected yet",
    ).toBe(true);
    expect(
      chatLinkWaits(linkTo(STUDIO), [here(), studio({ connected: false, connecting: true })]),
    ).toBe(true);
    expect(
      chatLinkWaits(linkTo(STUDIO), [here(), studio({ bots: [], tasksByBot: {} })]),
      "connected, its bots not listed yet",
    ).toBe(true);
    expect(
      chatLinkWaits(linkTo(HERE), [here({ bots: [] }), studio()]),
      "the machine on screen waits on its own reads, not here",
    ).toBe(false);
  });

  it("#103: a connected machine a link names never waits for another that is still connecting", () => {
    expect(
      chatLinkWaits(linkTo(STUDIO), [here({ connected: false, gatewayId: null }), studio()]),
    ).toBe(false);
    expect(
      chatLinkWaits(linkTo(HERE), [
        here(),
        coldStudio,
        studio({ id: "lab", gatewayId: OTHER, connected: false }),
      ]),
    ).toBe(false);
  });

  it("#103: a link doesn't wait for a machine whose session ended, nor when it can't open anyway", () => {
    expect(chatLinkWaits(linkTo(STUDIO), [here(), studio({ connected: false, ended: true })])).toBe(
      false,
    );
    expect(
      chatLinkWaits(linkTo(STUDIO), [here(), { ...coldStudio, ended: true }]),
      "an ended machine can't turn out to be it",
    ).toBe(false);
    expect(chatLinkWaits(linkTo(STUDIO), [here()]), "a machine removed").toBe(false);
    expect(chatLinkWaits(linkTo(STUDIO), undefined), "one machine: the screen's own wait").toBe(
      false,
    );
    expect(
      chatLinkWaits(delivery(`clawtrate://chat?bot=otto&gateway=${STUDIO}&send=1`), [
        here(),
        coldStudio,
      ]),
      "invalid",
    ).toBe(false);
  });

  const online = { status: "connected", gatewayId: HERE } as const;
  const offline = { status: "reconnecting", gatewayId: HERE } as const;

  it("#103: a link names the machine it waits for, and only one for the machine on screen waits on its lists", () => {
    const at = (botHomes: BotHome[] | undefined, read: boolean, connection = online) => ({
      botHomes,
      connection,
      read,
    });
    const kept = studio({ connected: false });
    expect(chatLinkWaitsFor(linkTo(STUDIO), at([here(), kept], true))).toBe("Studio");
    expect(
      chatLinkWaitsFor(linkTo(STUDIO), at([here(), coldStudio], true)),
      "it may be Studio, or not",
    ).toBeNull();
    expect(chatLinkWaitsFor(linkTo(HERE), at([here(), studio()], false))).toBe("this PC");
    expect(
      chatLinkWaitsFor(linkTo(STUDIO), at([here({ connected: false }), studio()], false)),
      "Studio is there, whatever the one on screen does",
    ).toBeUndefined();
    expect(chatLinkWaitsFor(linkTo(HERE), at([here(), coldStudio], true))).toBeUndefined();
    expect(chatLinkWaitsFor(linkTo(HERE), at(undefined, false))).toBe(LINK_WORDS.here);
    expect(chatLinkWaitsFor(linkTo(HERE), at(undefined, true))).toBeUndefined();
    expect(
      chatLinkWaitsFor(delivery("clawtrate://chat?bot=otto&send=1"), at(undefined, false)),
      "invalid, whatever connects",
    ).toBeUndefined();
  });

  it("#103: a link that can't be looked up yet is never said to be for a missing bot or an unpaired machine", () => {
    const why = (
      gateway: string,
      botHomes: BotHome[] | undefined,
      read = true,
      connection: { status: "connected" | "reconnecting"; gatewayId: string | null } = online,
    ) => chatLinkUnready(linkTo(gateway), { botHomes, connection, read });
    expect(why(STUDIO, [here(), coldStudio])).toBe(LINK_WORDS.unknown);
    expect(why(STUDIO, [here(), studio({ bots: [] })])).toBe(LINK_WORDS.unread("Studio"));
    expect(why(HERE, [here(), studio()], false)).toBe(LINK_WORDS.unread("This PC"));
    // One machine, with no list of them.
    expect(why(HERE, undefined, false, offline)).toBe(LINK_WORDS.offline("This computer"));
    expect(why(HERE, undefined, false)).toBe(LINK_WORDS.unread("This computer"));
    expect(why(HERE, undefined, false, { status: "reconnecting", gatewayId: null })).toBe(
      LINK_WORDS.unknown,
    );
    // The lists tell the rest.
    expect(why(STUDIO, undefined, false, offline), "another engine's").toBeNull();
    expect(why(STUDIO, [here(), studio()])).toBeNull();
    expect(why(STUDIO, [here(), studio({ connected: false })])).toBeNull();
    expect(why(OTHER, [here(), studio()])).toBeNull();
    expect(why(HERE, undefined)).toBeNull();
  });

  it("#5163: a line that begins with this computer gives it a capital, and one with it inside gives it none", () => {
    const mac = here({ kind: "here", name: "this Mac" });
    const unread = { botHomes: [mac, studio()], connection: online, read: false };
    expect(chatLinkUnready(linkTo(HERE), unread)).toBe(LINK_WORDS.unread("This Mac"));
    const target = (home: BotHome) =>
      chatLinkTarget(
        linkTo(HERE),
        [home, studio()],
        HERE,
        () => [],
        () => [],
      );
    expect(target({ ...mac, connected: false })).toEqual({
      refusal: LINK_WORDS.offline("This Mac"),
    });
    expect(target(mac)).toEqual({ refusal: LINK_WORDS.noBot("this Mac") });
    // Beside this Mac's background engine, both sides are this Mac inside a sentence.
    for (const name of ["This Mac", "This Mac, while Clawtrate is open"]) {
      expect(target({ ...mac, name })).toEqual({ refusal: LINK_WORDS.noBot("this Mac") });
      expect(chatLinkWaitsFor(linkTo(HERE), { ...unread, botHomes: [{ ...mac, name }] })).toBe(
        "this Mac",
      );
    }
    // A name the person gave stays as it is, on the background engine too.
    const given = { ...mac, name: "this old Mac" };
    expect(target(given)).toEqual({ refusal: LINK_WORDS.noBot("this old Mac") });
    expect(target({ ...given, connected: false })).toEqual({
      refusal: LINK_WORDS.offline("this old Mac"),
    });
    expect(chatLinkUnready(linkTo(HERE), { ...unread, botHomes: [given] })).toBe(
      LINK_WORDS.unread("this old Mac"),
    );
    const called = { ...studio({ gatewayId: HERE }), name: "This Mac", called: "This Mac" };
    expect(target(called)).toEqual({ refusal: LINK_WORDS.noBot("This Mac") });
  });
});
