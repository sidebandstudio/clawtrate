// The chats a message's own words link. Only a link beside the words lets a bot read a chat:
// the engine never looks for one in them. The Mac turns a lone pasted link into a chip.
// For links in the words, both apps offer to link the chat and leave the words as they are.
import {
  parseThreadLink,
  parseThreadLinkMarkdown,
  UNTITLED_THREAD,
  type LinkedThread,
  type ThreadLink,
} from "@clawtrate/core";
import { useEffect, useState } from "react";

/** A chat's link in a text: as Copy link writes it, or its address alone. */
const LINK =
  /\[[^[\]\\\r\n]*\]\(clawtrate:\/\/thread\/[^()\s]+\)|clawtrate:\/\/thread\/[^\s()[\]<>"'`]+/g;
const read = (text: string): ThreadLink | null =>
  parseThreadLinkMarkdown(text)?.link ?? parseThreadLink(text);

/** The chat a pasted text links when it is that link and nothing else; null for any other text. */
export const onlyLink = (text: string): ThreadLink | null => read(text.trim());

/**
 * The chats that `text` links, each once, in order. An address at a sentence's end isn't followed by
 * its full stop, unless it is of a listed chat whose key ends in one.
 */
export function linksIn(text: string, isListed: (link: ThreadLink) => boolean): ThreadLink[] {
  if (!text.includes("clawtrate://thread/")) return [];
  const found = new Map<string, ThreadLink>();
  for (const [each] of text.matchAll(LINK)) {
    const whole = read(each);
    const link = whole && isListed(whole) ? whole : read(each.replace(/[.,;:!?]+$/, ""));
    if (link) found.set(`${link.gateway} ${link.key}`, link);
  }
  return [...found.values()];
}

/**
 * Those of `links` on another computer than `engine`'s. An engine's id is a UUID, made once with its
 * record; an old gateway's identity doesn't say which computer it was on.
 */
export const linksAway = (links: readonly ThreadLink[], engine: string | null): ThreadLink[] =>
  engine === null ? [] : links.filter(({ gateway }) => gateway !== engine && gateway.includes("-"));

/** Why nothing is offered for those. */
export const awayLine = (bot: string, away: readonly ThreadLink[]): string =>
  away.length === 1
    ? `That chat is on another computer, so ${bot} can't read it.`
    : `Those chats are on ${new Set(away.map(({ gateway }) => gateway)).size === 1 ? "another computer" : "other computers"}, so ${bot} can't read them.`;

export const LINK_OFFER = {
  /** `titles`: of the chats offered. */
  line: (bot: string, titles: readonly string[]) =>
    titles.length === 1
      ? `Link “${titles[0]}” for ${bot} to read?`
      : `Link these ${titles.length} chats for ${bot} to read?`,
  link: (count: number) => (count === 1 ? "Link chat" : "Link chats"),
  added: (listed: readonly LinkedThread[]) =>
    `${listed.map(({ title }) => title || UNTITLED_THREAD).join(", ")} added`,
} as const;

/** The chats whose offer was dismissed, by draft, while this window is open. */
const dismissed = new Map<string, ReadonlySet<string>>();
const NONE: ReadonlySet<string> = new Set();
export const dismissedLinks = (draft: string): ReadonlySet<string> => dismissed.get(draft) ?? NONE;
export const dismissLinks = (draft: string, keys: readonly string[]): void =>
  void dismissed.set(draft, new Set([...dismissedLinks(draft), ...keys]));
/** The words of `draft` link only `keys` now: one taken out of them is offered again once it is back. */
export function keepDismissed(draft: string, keys: readonly string[]): void {
  const were = dismissed.get(draft);
  if (!were) return;
  const still = [...were].filter((key) => keys.includes(key));
  if (still.length === 0) dismissed.delete(draft);
  else if (still.length < were.size) dismissed.set(draft, new Set(still));
}

export function usePastedLinks({
  text,
  available = true,
  draftKey,
  gateway,
  taskKey,
  taskKeys,
  listedTask,
  turning,
  bot,
}: {
  text: string;
  /** Whether chats can be offered now. The words are followed either way. */
  available?: boolean;
  draftKey: string;
  gateway: string | null;
  taskKey: string | null;
  taskKeys: readonly string[];
  listedTask: (key: string) => { title: string } | undefined;
  turning?: string | null;
  bot: string;
}) {
  const linkable = ({ gateway: on, key }: ThreadLink) =>
    on === gateway && key !== taskKey && listedTask(key) !== undefined;
  const all = available ? linksIn(text, linkable) : [];
  const away = linksAway(all, gateway);
  const keys = all.filter(linkable).map(({ key }) => key);
  const offered = keys.filter(
    (key) => key !== turning && !taskKeys.includes(key) && !dismissedLinks(draftKey).has(key),
  );
  // By the words alone: a chat can be missing from the list for a while, as in a reconnect.
  const wordsLink = linksIn(text, ({ key }) => dismissedLinks(draftKey).has(key))
    .map(({ key }) => key)
    .join("\n");
  useEffect(() => keepDismissed(draftKey, wordsLink.split("\n")), [draftKey, wordsLink]);
  const [, setDismissals] = useState(0);
  const dismissOffer = () => {
    dismissLinks(draftKey, offered);
    setDismissals((count) => count + 1);
  };
  const titles = offered.map((key) => listedTask(key)?.title || UNTITLED_THREAD);
  return {
    linkable,
    offered,
    dismissOffer,
    offer: titles.length ? LINK_OFFER.line(bot, titles) : null,
    elsewhere: away.length ? awayLine(bot, away) : null,
  };
}
