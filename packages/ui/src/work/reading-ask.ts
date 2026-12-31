// The file open in the reading view (a handed-over file in the whole window), as the chat's composer
// floating over it asks about it: its conversation, the page on screen as a chip the person can
// remove, and how a send takes the file with it. The reader sets it while the view shows and clears
// it as it goes; the composer of that conversation alone reads it.

import { trimTyped, type AttachmentInfo } from "@clawtrate/core";
import { useSyncExternalStore } from "react";

export type ReadingAsk = {
  /** The conversation the file belongs to, on the gateway it was read on. */
  gatewayId: string | null;
  taskKey: string;
  /** The page on screen, from 1, for a kind with pages; null for one without. */
  page: number | null;
  /** The page's chip, until the person removes it. */
  chip: boolean;
  /**
   * The file: which it is (its message, artifact and name), and what the composer checks a chosen
   * file against what a message may carry by.
   */
  file: { key: string; name: string; type: string; bytes: number };
  /** The person took this file off the message (#8608): it goes with none until it is opened again. */
  isOff?: boolean;
  /** Hands the file to the host as the composer hands a chosen file: its attachment. */
  attach: () => Promise<AttachmentInfo>;
  /**
   * After the message went: the view gives way to the file beside its conversation, or, where
   * nothing stands beside it, to the conversation alone.
   */
  onSent: () => void;
  /** Where the conversation's own composer floats, over the view (its conversation is inert). */
  slot: HTMLElement | null;
};

let current: ReadingAsk | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

/** The reader's file and page, while the reading view shows; null clears it. */
export function setReadingAsk(next: ReadingAsk | null): void {
  const isSame =
    current?.isOff === true &&
    next?.file.key === current.file.key &&
    next.taskKey === current.taskKey &&
    next.gatewayId === current.gatewayId;
  current = next && isSame ? { ...next, isOff: true } : next;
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

/** The file open there is off the message, or the person keeps it on it after all. */
export function setReadingOff(isOff: boolean): void {
  if (!current) return;
  current = { ...current, isOff };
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

const sentListeners = new Set<(taskKey: string) => void>();

/** A question about the file went to this conversation: it shows its latest message. */
export function readingSent(taskKey: string): void {
  sentListeners.forEach((listener) => listener(taskKey));
}

/** Called with the conversation's key each time a question about a file goes to it. */
export function onReadingSent(listener: (taskKey: string) => void): () => void {
  sentListeners.add(listener);
  return () => sentListeners.delete(listener);
}

/**
 * The message as it goes from the reading view: the page's line first, as its own paragraph. A
 * message that begins with a skill (or a command of a kind not known) keeps that first, alone on
 * its line, as quotes do, so the gateway still runs it; the page's line comes after it. One of the
 * gateway's own commands reads only its first line, so it goes without the page's line.
 */
export function pagedText(
  composed: string,
  page: string,
  lead: { line: string; kind: string } | null,
): string {
  if (!lead) return `${page}\n\n${composed}`;
  if (lead.kind === "command") return composed;
  const line = lead.line.trim();
  // Built with that line first; were it not, the page's line would go before the command.
  if (!composed.startsWith(line)) return composed;
  return [line, page, trimTyped(composed.slice(line.length + 1))].filter(Boolean).join("\n\n");
}

/** The page's chip's words: "Page 3". */
export const pageChip = (page: number): string => `Page ${page}`;

/** The composer's placeholder over a file: "Ask Otto about this file". */
export const askAboutFile = (bot: string): string => `Ask ${bot} about this file`;
