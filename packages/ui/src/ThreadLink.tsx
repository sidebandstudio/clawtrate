// A thread's link in a message (`thread-link.ts`), drawn as the thread: its title now, opening it
// on a press as its row in the list does. A link to a thread the list doesn't hold on this gateway
// keeps the title it was written with and says why it opens nothing.

import { createContext, useContext } from "react";
import { THREAD_LINK_WORDS, threadChip, type Task, type ThreadLink } from "@clawtrate/core";
import { LinkIcon } from "./icons.tsx";

/** What a link needs from the shell: the gateway its list was read from, that list, and a row's press. */
export type ThreadLinks = {
  gatewayId: string | null;
  tasks: readonly Pick<Task, "key" | "botId" | "title">[];
  open: (botId: string, key: string) => void;
};

export const ThreadLinksContext = createContext<ThreadLinks | null>(null);

/** A thread link as a chip; outside a conversation, where nothing opens a thread, its title only. */
export function ThreadLinkChip({ link, title }: { link: ThreadLink; title: string }) {
  const links = useContext(ThreadLinksContext);
  if (!links) return <>{title}</>;
  const chip = threadChip(link, title, links.gatewayId, links.tasks);
  if (chip.state === "open")
    return (
      <button
        type="button"
        className="thread-link"
        onClick={() => links.open(chip.botId, chip.key)}
      >
        <LinkIcon />
        <b>{chip.title}</b>
      </button>
    );
  return (
    <span className="thread-link" data-state={chip.state}>
      <b>{chip.title}</b>
      <span>{THREAD_LINK_WORDS[chip.state]}</span>
    </span>
  );
}
