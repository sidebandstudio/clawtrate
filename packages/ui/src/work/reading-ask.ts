// The file open in the reading view (a handed-over file in the whole window), as the chat's composer
// floating over it asks about it: its conversation, the page on screen as a chip the person can
// remove, and how a send takes the file with it. The reader sets it while the view shows and clears
// it as it goes; the composer of that conversation alone reads it.

import type { AttachmentInfo } from "@clawtrate/core";
import { useSyncExternalStore } from "react";

export type ReadingAsk = {
  /** The conversation the file belongs to, on the gateway it was read on. */
  gatewayId: string | null;
  taskKey: string;
  /** The page on screen, from 1, for a kind with pages; null for one without. */
  page: number | null;
  /** The page's chip, until the person removes it. */
  chip: boolean;
  /** Hands the file to the host as the composer hands a chosen file: its attachment. */
  attach: () => Promise<AttachmentInfo>;
  /** After the message went: the view gives way to the file beside its conversation. */
  onSent: () => void;
  /** Where the conversation's own composer floats, over the view (its conversation is inert). */
  slot: HTMLElement | null;
};

let current: ReadingAsk | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** The reader's file and page, while the reading view shows; null clears it. */
export function setReadingAsk(next: ReadingAsk | null): void {
  current = next;
  changed();
}

/** The ask as it stands now, outside React. */
export const currentReadingAsk = (): ReadingAsk | null => current;

/** The page's chip removed: the message goes without the page. */
export function dropReadingChip(): void {
  if (!current) return;
  current = { ...current, chip: false };
  changed();
}

/** The reading view's ask for this conversation, or null. */
export function useReadingAsk(gatewayId: string | null, taskKey: string): ReadingAsk | null {
  const ask = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
    () => null,
  );
  return ask && ask.taskKey === taskKey && ask.gatewayId === gatewayId ? ask : null;
}

/** The page's chip's words: "Page 3". */
export const pageChip = (page: number): string => `Page ${page}`;

/** The composer's placeholder over a file: "Ask Otto about this file". */
export const askAboutFile = (bot: string): string => `Ask ${bot} about this file`;
