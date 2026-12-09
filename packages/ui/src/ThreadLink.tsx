// A thread's link (`thread-link.ts`), drawn as the thread: its bot's face and its title now, in a
// message and in the composer alike. In a message it opens the thread on a press as its row in the
// list does. A link to a thread the list doesn't hold on this gateway keeps the title it was
// written with and says why it opens nothing.

import { createContext, useContext } from "react";
import {
  THREAD_LINK_WORDS,
  threadChip,
  type Bot,
  type SentThreadLink,
  type Task,
  type ThreadChip,
  type ThreadLink,
} from "@clawtrate/core";
import { Avatar } from "./Avatar.tsx";
import { LinkIcon } from "./icons.tsx";
import { THREAD_STATE_WORDS } from "./thread-links.ts";

/**
 * What a link needs from the shell: the gateway its list was read from, that list, a row's press,
 * and each bot by its id, for its face.
 */
export type ThreadLinks = {
  gatewayId: string | null;
  tasks: readonly Pick<Task, "key" | "botId" | "title" | "updatedAt">[];
  open: (botId: string, key: string) => void;
  bot: (botId: string) => Bot | null;
  /** Connected to the engine, whose person's message says which threads it links. */
  engine?: boolean;
};

export const ThreadLinksContext = createContext<ThreadLinks | null>(null);

/**
 * A chip for a thread that can't be opened: its title, which gives way first and is whole in the
 * tooltip and to a screen reader, then what has become of it.
 */
export function ThreadStateFace({
  title,
  state,
}: {
  title: string;
  state: keyof typeof THREAD_STATE_WORDS;
}) {
  return (
    <>
      <b title={title}>{title}</b>
      <span className="thread-link-state">{THREAD_STATE_WORDS[state]}</span>
    </>
  );
}

/** Inside a person's message: the threads it linked with its chips (`TranscriptItem.links`). */
export const SentLinksContext = createContext<readonly SentThreadLink[] | null>(null);

/** A link's chip as the list holds it now; with no shell, as the link was written. */
export function useThreadChip(link: ThreadLink, title: string): ThreadChip {
  const links = useContext(ThreadLinksContext);
  return threadChip(link, title, links?.gatewayId ?? null, links?.tasks ?? []);
}

/** What a chip shows: the bot's face and the thread's title, or the title and why it can't open. */
export function ThreadChipFace({ chip }: { chip: ThreadChip }) {
  const links = useContext(ThreadLinksContext);
  if (chip.state !== "open")
    return (
      <>
        <b>{chip.title}</b>
        <span>{THREAD_LINK_WORDS[chip.state]}</span>
      </>
    );
  const bot = links?.bot(chip.botId) ?? null;
  return (
    <>
      {bot ? <Avatar bot={bot} className="thread-link-face" /> : <LinkIcon />}
      <b>{chip.title}</b>
    </>
  );
}

/**
 * A thread link in a message, as a chip; outside a conversation, where nothing opens a thread, its
 * title only. On the engine, a person's message draws a chip only for a thread it linked with one,
 * named and stated as the engine served it, opening it when the list holds it; a link that is
 * only in its words is its title.
 */
export function ThreadLinkChip({ link, title }: { link: ThreadLink; title: string }) {
  const links = useContext(ThreadLinksContext);
  const sentLinks = useContext(SentLinksContext);
  const chip = useThreadChip(link, title);
  if (!links) return <>{title}</>;
  if (links.engine && sentLinks !== null) {
    const sent =
      link.gateway === links.gatewayId
        ? sentLinks.find((each) => each.key === link.key)
        : undefined;
    if (sent === undefined) return <>{title}</>;
    if (sent.state !== "open")
      return (
        <span className="thread-link" data-state={sent.state}>
          <ThreadStateFace title={sent.title} state={sent.state} />
        </span>
      );
    if (chip.state !== "open")
      return (
        <span className="thread-link">
          <LinkIcon />
          <b>{sent.title}</b>
        </span>
      );
    return (
      <button
        type="button"
        className="thread-link"
        onClick={() => links.open(chip.botId, chip.key)}
      >
        <ThreadChipFace chip={{ ...chip, title: sent.title }} />
      </button>
    );
  }
  if (chip.state === "open")
    return (
      <button
        type="button"
        className="thread-link"
        onClick={() => links.open(chip.botId, chip.key)}
      >
        <ThreadChipFace chip={chip} />
      </button>
    );
  return (
    <span className="thread-link" data-state={chip.state}>
      <ThreadChipFace chip={chip} />
    </span>
  );
}
