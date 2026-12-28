// A thread's link (`thread-link.ts`), drawn as the thread: its bot's face and its title now, in a
// message and in the composer alike. In a message it opens the thread on a press as its row in the
// list does. A link to a thread the list doesn't hold on this gateway keeps the title it was
// written with and says why it opens nothing.

import { createContext, useContext, useEffect, useRef } from "react";
import {
  THREAD_LINK_WORDS,
  threadChip,
  type Bot,
  type GatewayStamp,
  type SentThreadLink,
  type Task,
  type ThreadChip,
  type ThreadLink,
} from "@clawtrate/core";
import { Avatar } from "./Avatar.tsx";
import { useBridgeIfAny } from "./bridge.tsx";
import type { Notice } from "./Composer.tsx";
import { CloseIcon, LinkIcon } from "./icons.tsx";
import { THREAD_STATE_WORDS } from "./thread-links.ts";

/**
 * What a link needs from the shell: the gateway its list was read from, that list, a row's press,
 * and each bot by its id, for its face.
 */
export type ThreadLinks = {
  gatewayId: string | null;
  tasks: readonly Pick<Task, "key" | "botId" | "title" | "updatedAt" | "startedByBot">[];
  /**
   * `from`: the message box whose own draft the link is in, to look at the task from there. The way
   * back then names the draft's chat (#6479), and Back returns to the place in its words (#6488).
   */
  open: (botId: string, key: string, from?: HTMLTextAreaElement | null) => void;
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

/**
 * Inside a person's message: the threads it linked with its chips (`TranscriptItem.links`), and
 * the message and its task, which an Unlink names.
 */
export const SentLinksContext = createContext<{
  links: readonly SentThreadLink[];
  messageId: string | null;
  taskKey: string;
} | null>(null);

/**
 * What a sent chip may do, from the conversation: Unlink, for a viewer that can write, held to
 * where the screen was drawn; a refusal goes to the task's notices, as a take-back's does.
 */
export const SentLinkActionsContext = createContext<{
  canOperate: boolean;
  stamp: GatewayStamp;
  notice: (notice: Omit<Notice, "id">) => void;
} | null>(null);

/** Only these say a thread the message still reaches: one gone or unlinked has nothing to end. */
const UNLINKABLE = new Set<SentThreadLink["state"]>(["open", "archived"]);

/** The chip an Unlink was pressed on, which takes focus once it says it is no longer linked. */
let unlinked: string | null = null;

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
        <span>
          {chip.state === "elsewhere" && links?.engine === true
            ? THREAD_LINK_WORDS.computer
            : THREAD_LINK_WORDS[chip.state]}
        </span>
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
  const actions = useContext(SentLinkActionsContext);
  const bridge = useBridgeIfAny();
  const chip = useThreadChip(link, title);
  const own = useRef<HTMLSpanElement>(null);
  const sent =
    links?.engine && sentLinks !== null && link.gateway === links.gatewayId
      ? sentLinks.links.find((each) => each.key === link.key)
      : undefined;
  const which = sentLinks ? `${sentLinks.messageId}:${link.key}` : null;
  // Its ✕ went with the Unlink: focus stays on the chip, which now says so.
  useEffect(() => {
    if (sent?.state !== "unlinked" || which !== unlinked) return;
    unlinked = null;
    own.current?.focus();
  }, [sent?.state, which]);
  if (!links) return <>{title}</>;
  if (links.engine && sentLinks !== null) {
    if (sent === undefined) return <>{title}</>;
    const { messageId, taskKey } = sentLinks;
    const unlink = () => {
      if (!bridge || !actions || messageId === null) return;
      unlinked = which;
      bridge
        .invoke({
          type: "unlinkThread",
          key: taskKey,
          messageId,
          taskId: link.key,
          stamp: actions.stamp,
        })
        .catch((error: unknown) => {
          if (unlinked === which) unlinked = null;
          actions.notice({
            title: "Couldn't unlink this thread.",
            reason: error instanceof Error ? error.message : String(error),
          });
        });
    };
    // Unlink is the chip's own ✕ at its end, the composer chip's part: a button of its own.
    const remove =
      bridge && actions?.canOperate && messageId !== null && UNLINKABLE.has(sent.state) ? (
        <button
          type="button"
          className="chip-remove"
          aria-label={`Unlink ${sent.title}`}
          onClick={unlink}
        >
          <CloseIcon />
        </button>
      ) : null;
    if (sent.state !== "open")
      return (
        <span className="thread-link" data-state={sent.state} ref={own} tabIndex={-1}>
          <ThreadStateFace title={sent.title} state={sent.state} />
          {remove}
        </span>
      );
    if (chip.state !== "open")
      return (
        <span className="thread-link">
          <LinkIcon />
          <b>{sent.title}</b>
          {remove}
        </span>
      );
    const face = <ThreadChipFace chip={{ ...chip, title: sent.title }} />;
    const open = () => links.open(chip.botId, chip.key);
    if (remove === null)
      return (
        <button type="button" className="thread-link" onClick={open}>
          {face}
        </button>
      );
    // The chip still opens its thread: that press and the ✕ are two buttons inside the one chip,
    // never one inside the other.
    return (
      <span className="thread-link">
        <button type="button" className="thread-link-open" onClick={open}>
          {face}
        </button>
        {remove}
      </span>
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
