import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { BotHome, ConnectionState } from "@clawtrate/core";
import { LINK_WORDS, type ChatDelivery } from "./chat-links.ts";
import { homeInside } from "./computer-title.ts";
import { homeLabel } from "./format.ts";
import { IDENTITY_WAIT_MS } from "./stamp.ts";

/** The window's machines, as the sidebar has them; `botHomes` is undefined while there is one. */
type Machines = {
  botHomes: readonly BotHome[] | undefined;
  connection: Pick<ConnectionState, "status" | "gatewayId">;
  /** The machine on screen has read its bots and tasks. */
  read: boolean;
};

/**
 * Whether a chat link should wait before the sidebar looks up its target (F-248), for a machine
 * besides the one on screen that may still be connecting: a cold launch gives a link before the
 * other computers' engines have said their ids or listed their bots. It waits while the machine
 * whose engine id it carries isn't connected or its bots aren't read, or, with none carrying it,
 * while a machine whose id isn't known yet may turn out to be that one. A machine whose session
 * ended answers no link, so it's never waited for, and a connected machine whose id the link
 * carries is never held up by another that is still connecting. `useChatLinkWait` bounds the wait.
 */
export function chatLinkWaits(delivery: ChatDelivery, botHomes: readonly BotHome[] | undefined) {
  if (delivery.status === "invalid" || !botHomes) return false;
  const home = botHomes.find((each) => each.gatewayId === delivery.link.gateway);
  if (home)
    return (
      !home.ended &&
      (!home.connected || !!home.connecting || (!home.current && home.bots.length === 0))
    );
  return botHomes.some((each) => !each.gatewayId && !each.ended);
}

/**
 * What a chat link still waits for: the machine's name, or null while it isn't known which one the
 * link is for. Undefined when it waits for nothing. Only a link for the machine on screen, or for
 * one not listed, waits for that machine's own bots and tasks.
 */
export function chatLinkWaitsFor(
  delivery: ChatDelivery,
  { botHomes, connection, read }: Machines,
): string | null | undefined {
  if (delivery.status === "invalid") return undefined;
  const home = botHomes?.find((each) => each.gatewayId === delivery.link.gateway);
  if (!chatLinkWaits(delivery, botHomes) && (read || (home && (!home.current || home.ended))))
    return undefined;
  if (home) return homeInside(home);
  return !botHomes && connection.gatewayId === delivery.link.gateway ? LINK_WORDS.here : null;
}

/**
 * Why a link that waits no longer still can't be looked up, where the lists the sidebar has can't
 * tell: a machine that isn't connected or hasn't listed its bots is never said to lack the chat.
 */
export function chatLinkUnready(
  delivery: ChatDelivery,
  { botHomes, connection, read }: Machines,
): string | null {
  if (delivery.status === "invalid") return null;
  const { gateway } = delivery.link;
  const home = botHomes?.find((each) => each.gatewayId === gateway);
  if (home) {
    // `chatLinkTarget` says that it isn't connected.
    if (!home.connected) return null;
    const listed = home.current ? read : home.bots.length > 0;
    return listed ? null : LINK_WORDS.unread(homeLabel(home));
  }
  if (botHomes)
    return botHomes.some((each) => !each.gatewayId && !each.ended) ? LINK_WORDS.unknown : null;
  if (connection.gatewayId && connection.gatewayId !== gateway) return null;
  if (connection.status !== "connected")
    return connection.gatewayId ? LINK_WORDS.offline("This computer") : LINK_WORDS.unknown;
  return read ? null : LINK_WORDS.unread("This computer");
}

/**
 * Why a notification the person chose opened nothing: the computer `homeId` isn't connected, or
 * hasn't listed its chats. Null once it has, or once it isn't one of the window's any more.
 */
export function noticeUnready(
  homeId: string,
  { botHomes, connection, read }: Machines,
): string | null {
  const home = botHomes?.find((each) => each.id === homeId);
  if (botHomes && !home) return null;
  const label = home ? homeLabel(home) : "This computer";
  if (home ? !home.connected : connection.status !== "connected") return LINK_WORDS.offline(label);
  return (!home || home.current ? read : home.tasksRead) ? null : LINK_WORDS.unread(label);
}

/** A press the page itself never sees, such as on a system notification, that took the person somewhere. */
const CHOSE = "clawtrate-chose";
/** What a person does in the window, typing by voice or an input method and assistive presses too. */
export const ACTS = ["pointerdown", "keydown", "click", "input", "drop", CHOSE] as const;
/** Held to come to the window, these do nothing in it (as for a link to what waits). */
const MODIFIERS = new Set(["Alt", "Control", "Meta", "Shift"]);

/** Counts as something the person did while a chat link waits (`useChatLinkWait`). */
export const choseElsewhere = () => void window.dispatchEvent(new Event(CHOSE));

/**
 * A bot's page has the keyboard. What the person presses and types in it stays in its own frame,
 * so having it is taken as using the window. A page that takes the keyboard by itself is too.
 */
const inFrame = () => document.activeElement?.tagName === "IFRAME";

const sameLink = (a: ChatDelivery, b: ChatDelivery) =>
  a.status === "valid" && b.status === "valid" && JSON.stringify(a.link) === JSON.stringify(b.link);

/**
 * Holds a chat link while it `waits`, for no longer than a press waits for a machine, then calls
 * `open` once, which opens it or says why not (`waited`: it didn't come just now). If the person
 * did anything in the window meanwhile, a link that `leads` somewhere is offered instead: nothing
 * moves until they press Open. The same link again goes on with the wait under way; another starts
 * its own.
 */
export function useChatLinkWait(
  link: ChatDelivery | null,
  waits: boolean,
  leads: (link: ChatDelivery) => boolean,
  open: (link: ChatDelivery, waited: boolean) => void,
): "waiting" | "offered" | null {
  // `first`: the link that began this wait, whose time and touches count for its repeats.
  const [held, setHeld] = useState<{ link: ChatDelivery; first: number } | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [offered, setOffered] = useState<number | null>(null);
  const wait = useRef<{ first: number; acted: boolean } | null>(null);
  let now = held;
  if (link?.id !== held?.link.id) {
    const again =
      link && held && waits && over !== held.first && offered !== held.link.id
        ? sameLink(link, held.link)
        : false;
    now = link && { link, first: again ? held!.first : link.id };
    setHeld(now);
  }
  const first = now?.first ?? null;
  const isOffered = !!link && offered === link.id;
  const waiting = !!link && !isOffered && waits && over !== first;
  useEffect(() => {
    if (!waiting || first === null) return;
    const mine = wait.current?.first === first ? wait.current : { first, acted: false };
    wait.current = mine;
    if (inFrame()) mine.acted = true;
    const act = (event: Event) => {
      if (event.type === "keydown" && MODIFIERS.has((event as KeyboardEvent).key)) return;
      mine.acted = true;
    };
    // The window loses the keyboard to a frame in it, or to another app, which isn't using it.
    const left = () => {
      if (inFrame()) mine.acted = true;
    };
    for (const type of ACTS) window.addEventListener(type, act, true);
    window.addEventListener("blur", left, true);
    const timer = setTimeout(() => setOver(first), IDENTITY_WAIT_MS);
    return () => {
      for (const type of ACTS) window.removeEventListener(type, act, true);
      window.removeEventListener("blur", left, true);
      clearTimeout(timer);
    };
  }, [waiting, first]);
  const settle = useEffectEvent((link: ChatDelivery) => {
    const waited = wait.current?.first === first ? wait.current : null;
    if (waited && (waited.acted || inFrame()) && leads(link)) setOffered(link.id);
    else open(link, !!waited);
  });
  useEffect(() => {
    if (link && !waiting && !isOffered) settle(link);
  }, [link, waiting, isOffered]);
  return isOffered ? "offered" : waiting ? "waiting" : null;
}
