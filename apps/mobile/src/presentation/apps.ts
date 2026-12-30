// The apps kept on the engine (`packages/core/src/apps.ts`), as the iPhone lists them and says them.

import {
  AVATAR_COLORS,
  type AppChange,
  type AppIcon,
  type AppSummary,
  type AppTint,
  type ClawtrateState,
} from "@clawtrate/core";
import type { SymbolViewProps } from "expo-symbols";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { listDay, rowTime } from "../../../../packages/ui/src/format.ts";

export const APP_SYMBOLS: Record<AppIcon, Extract<SymbolViewProps["name"], string>> = {
  dumbbell: "dumbbell.fill",
  book: "book.fill",
  wallet: "wallet.bifold.fill",
  cart: "cart.fill",
  calendar: "calendar",
  checklist: "checklist",
  chart: "chart.bar.fill",
  heart: "heart.fill",
  drop: "drop.fill",
  flame: "flame.fill",
  leaf: "leaf.fill",
  plane: "airplane",
  house: "house.fill",
  car: "car.fill",
  paw: "pawprint.fill",
  music: "music.note",
  film: "film.fill",
  camera: "camera.fill",
  fork: "fork.knife",
  cup: "cup.and.saucer.fill",
  pill: "pill.fill",
  moon: "moon.fill",
  sun: "sun.max.fill",
  star: "star.fill",
  bolt: "bolt.fill",
  clock: "clock.fill",
  people: "person.2.fill",
  gift: "gift.fill",
  brush: "paintbrush.fill",
  code: "chevron.left.forwardslash.chevron.right",
  globe: "globe",
  box: "shippingbox.fill",
};

/** An app's tile: its colour, and the desktop's deep shade of it for the symbol (`tile.css`). */
export function appTile(tint: AppTint) {
  const fill = AVATAR_COLORS[tint];
  const deep = (at: number) => Math.round(parseInt(fill.slice(at, at + 2), 16) * 0.22);
  return { fill, symbol: `rgb(${deep(1)}, ${deep(3)}, ${deep(5)})` };
}

export const APPS_WORDS = {
  title: "Apps",
  newApp: "New app",
  emptyTitle: "No apps yet",
  empty: "Ask a bot for something you'd use every day, like a workout log or a reading list.",
  pick: "Pick an app",
  none: "Your apps open here",
  back: "Back to Apps",
  pin: "Pin",
  unpin: "Unpin",
  rename: "Rename",
  delete: "Delete",
  undo: "Undo",
  cancel: "Cancel",
  save: "Save",
  newDesign: "New design ready",
  switchDesign: "Switch design",
  switchQuestion: "Switch to the new design?",
  switchWarning: "Switching will discard your unsaved changes.",
  keepEditing: "Keep editing",
  tryingDesign: "This preview uses a copy. Changes won’t be saved.",
  preview: "Preview",
  endPreview: "Back to yours",
  use: "Use it",
  discard: "Discard",
  loading: "Loading…",
  openInApps: "Open in Apps",
  saveToApps: "Save to Apps",
  saveAsApp: "Save as app",
  changedHere: (name: string) => `Changed “${name}” in place.`,
  show: "Show app",
  removed: "Removed",
  tryAgain: "Try again",
  notConnected: "Not connected",
  savesWhenOnline: "Saves when you’re back online",
  unsaved: (count: number, waiting: boolean) =>
    `${count} ${count === 1 ? "entry" : "entries"} ${waiting ? "waiting" : "not saved"}`,
  notLoaded: "The app didn’t load.",
  closed: "This app isn’t available any more.",
  versionFailed: "The new version didn’t load. You’re using the previous version.",
  notRead: "The entries didn’t load",
  notYet: "This app hasn’t started yet.",
  stopped: "This app stopped working.",
  newHint: (bot: string) =>
    `Say what you want it to do. ${bot} makes it in this chat, and you can try it there.`,
  botDeleted: "The bot that made this app was deleted.",
  edit: "Edit with bot",
  editWith: (bot: string) => `Edit with ${bot}`,
  more: "More",
  designs: "Designs",
  activity: "What changed",
  recentlyDeleted: "Recently deleted",
  noChanges: "No recent changes",
  earlier: "Show earlier changes",
  earlierFailed: "Couldn’t load earlier changes.",
  noDeleted: "No recently deleted apps",
  expires: (day: string) => `Goes for good on ${day}`,
  restore: "Restore",
  purge: "Delete for good",
  purgeTitle: (name: string) => `Delete “${name}” for good?`,
  purgeBody: (count: number) =>
    `The app and its ${count.toLocaleString()} ${count === 1 ? "entry" : "entries"} will be lost. This can’t be undone.`,
  current: "Current",
  design: (n: number) => (n === 1 ? "Original design" : `Design ${n}`),
  noDesigns: "No other designs yet",
  useDesign: "Use this design",
  nowCurrent: "This design is now in use. You’re still previewing a copy.",
  previewCopy: "Previewing a copy. Using this design keeps all your entries.",
  who: "Who can use it",
  whoWhy: "A bot set to Off can't see what you keep in this app.",
  done: "Done",
  own: "Reads and changes",
  levels: { none: "Off", read: "Can read", change: "Can change" },
  deleted: (name: string) => `Deleted ${name}`,
  deleteTitle: (name: string) => `Delete ${name}?`,
  deleteBody: (entries: number) =>
    entries === 0
      ? "It is kept for 30 days, then goes for good."
      : `It and its ${entries.toLocaleString("en-US")} ${entries === 1 ? "entry" : "entries"} are kept for 30 days, then go for good.`,
  couldNot: (what: string, name: string, why: string) => `Couldn't ${what} ${name}. ${why}`,
} as const;

/** The apps a person kept: the pinned first, in the order they were pinned, then the last changed. */
export function keptApps({ apps = [] }: Pick<ClawtrateState, "apps">): AppSummary[] {
  return apps
    .filter((app) => app.saved)
    .sort((a, b) =>
      a.pinnedAt !== null && b.pinnedAt !== null
        ? a.pinnedAt - b.pinnedAt
        : Number(b.pinnedAt !== null) - Number(a.pinnedAt !== null) || b.updatedAt - a.updatedAt,
    );
}

/** What this phone may do with its apps now: `use` pins and writes, `manage` the rest. */
export function appRights({ connection }: Pick<ClawtrateState, "connection">) {
  const writable = connection.status === "connected" && !connection.onlyReads;
  return {
    use: writable && canOperate(connection),
    manage: writable && connection.canManage,
  };
}

/** An app's grey line in a list: its bot, then a design that waits, or when it last changed. */
export function appLine(
  app: AppSummary,
  bots: ClawtrateState["bots"],
  now: number,
  redact: (text: string) => string,
): string {
  const bot = bots.find((each) => each.id === app.botId);
  const last = app.proposed !== null ? APPS_WORDS.newDesign : rowTime(app.updatedAt, now);
  return [bot && redact(bot.name), last].filter(Boolean).join(" · ");
}

export function activityDays(changes: AppChange[]) {
  const days = new Map<string, AppChange[]>();
  for (const change of changes) {
    const day = listDay(change.at);
    const group = days.get(day);
    if (group) group.push(change);
    else days.set(day, [change]);
  }
  return days;
}
