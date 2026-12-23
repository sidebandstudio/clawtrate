// The notification of a question a bot on another computer brings up (`computerAsking`), shown while
// no window is in use to open it in. It says which computer asks, never what for. Choosing it brings
// the window, where the question opens.

import type { ComputerAsks } from "@clawtrate/core";
import type { ComputerAsking } from "../host/computer-asks.ts";
import type { DesktopNotifier } from "./notifications.ts";

export const askNotice = (from: string) => `A bot on ${from} wants to change your computers.`;

/**
 * Shows one for each question that may open by itself, and takes it away once that has gone. None
 * can be shown before `ready`, so a question that came earlier has its own then, if it still waits.
 */
export async function followAsks(
  asking: Pick<ComputerAsking, "follow" | "chosen" | "now">,
  notifications: Pick<DesktopNotifier, "showOwn" | "ready">,
  openWindow: () => void,
): Promise<void> {
  let up: { id: string; end: (() => void) | null } | undefined;
  const look = (asks: ComputerAsks | undefined) => {
    const ask = asks?.ask;
    if (up !== undefined && up.id === ask?.id) return;
    up?.end?.();
    up = undefined;
    if (ask === undefined) return;
    const chosen = () => {
      openWindow();
      asking.chosen(ask.id);
    };
    up = { id: ask.id, end: ask.quiet ? null : notifications.showOwn(askNotice(ask.from), chosen) };
  };
  await notifications.ready;
  look(asking.now);
  asking.follow(look);
}
