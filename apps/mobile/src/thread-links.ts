import type { Bot, Task, ThreadLink } from "@clawtrate/core";
import { createContext } from "react";

export type ThreadLinks = {
  gatewayId: string | null;
  /** The engine's task list has been read: until then `tasks` is empty and places no link. */
  read: boolean;
  tasks: readonly Task[];
  bots: readonly Bot[];
  open: (link: ThreadLink) => void;
};

export const ThreadLinksContext = createContext<ThreadLinks | null>(null);
