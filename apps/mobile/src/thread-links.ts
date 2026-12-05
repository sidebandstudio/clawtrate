import type { Bot, Task, ThreadLink } from "@clawtrate/core";
import { createContext } from "react";

export type ThreadLinks = {
  gatewayId: string | null;
  tasks: readonly Task[];
  bots: readonly Bot[];
  open: (link: ThreadLink) => void;
};

export const ThreadLinksContext = createContext<ThreadLinks | null>(null);
