import type {
  AppActor,
  AppChange,
  AppCollection,
  AppFieldType,
  AppSessionState,
  AppValue,
  AppValues,
  PageValues,
  RemovedApp,
} from "@clawtrate/core";
import { clockTime, clockWithSeconds, listDay } from "../format.ts";

export const APPS_EMPTY = {
  title: "No apps yet",
  body: "An app you make with a bot is kept here, with everything you both put in it.",
};

export const APP_WORDS = {
  gone: { title: "This app isn't here", body: "It was deleted, or its bot was." },
  opening: "Opening…",
  proposed: "New design ready",
  preview: "Preview",
  use: "Use it",
  discard: "Discard",
  previewing: "Trying the new design on a copy. Nothing you do here is kept.",
  stopPreview: "Back to yours",
  botDeleted: "The bot that made this app was deleted.",
  edit: "Edit with bot",
  openChat: "Open its chat",
  rename: "Rename",
  access: "Who can use it",
  accessLine: "A bot set to Off can't see what you keep in this app.",
  /** Before it, on an engine with a team. */
  accessTeam: "Everyone on this team can open this app and change what's in it.",
  /** On an app's card in a chat, to a Member. */
  whoSaves: "A Manager or the owner can save this to Apps.",
  own: "Reads and changes",
  none: "Off",
  read: "Can read",
  change: "Can change",
} as const;

export const NEW_APP = {
  title: "New app",
  bot: "Bot",
  choose: "Choose a bot",
  unavailable: "That bot isn’t available. Choose another bot.",
  field: "What should it do?",
  hint: "Keep track of…",
  start: "Start",
  examples: [
    [
      "Workouts",
      "Log my workouts: the exercise, sets, reps and weight, with a chart of how each exercise is going.",
    ],
    [
      "Groceries",
      "Keep our grocery list by aisle, tick things off in the shop, and show what we buy most weeks.",
    ],
    [
      "Budget",
      "Track what I spend by category, and show what is left of this month's budget for each.",
    ],
  ],
} as const;

/** The first message of an app's task: what the person wrote, asked for as an app. */
export const newAppRequest = (what: string) => `Make me an app: ${what.trim()}`;

export const deleteTitle = (name: string) => `Delete “${name}”?`;
/** `entries`: null when their number couldn't be read. */
export const deleteBody = (entries: number | "page" | null) =>
  `${
    entries === "page"
      ? "What you set on this page goes"
      : entries === null
        ? "What you keep in it goes"
        : entries === 0
          ? "It holds no entries. It goes"
          : entries === 1
            ? "Its 1 entry goes"
            : `Its ${entries.toLocaleString("en-US")} entries go`
  } for good after 30 days.`;

export function purgeBody({ page, recordCount }: RemovedApp, pending: number | null) {
  // Older engines give a saved page a record count of zero, with no page flag.
  const saved = page
    ? "The page and everything saved on it"
    : recordCount === 0
      ? "The app and everything saved in it"
      : `The app and its ${recordCount.toLocaleString()} ${recordCount === 1 ? "entry" : "entries"}`;
  const waiting =
    pending === 0
      ? ""
      : pending === 1
        ? "1 unsaved change on this device will also be lost. "
        : `${pending ?? "Any"} unsaved changes on this device will also be lost. `;
  return `${saved} will be lost. ${waiting}This can’t be undone.`;
}

export const who = (actor: AppActor) =>
  actor.kind === "bot" ? actor.name : actor.you ? "You" : (actor.name ?? "Someone");
export const verb = { add: "Added", update: "Changed", remove: "Removed" };

export function activityValue(type: AppFieldType, value: AppValue, other?: AppValue): string {
  if (value === null || value === "") return "Empty";
  if (type === "yesno") return value ? "Yes" : "No";
  if (type === "date") return listDay(Date.parse(`${value}T12:00:00`));
  if (type === "time") {
    const at = Number(value);
    const day = listDay(at);
    const time = clockTime(at);
    const same = typeof other === "number" && time === clockTime(other) && day === listDay(other);
    return `${day}, ${same ? clockWithSeconds(at) : time}`;
  }
  return String(value);
}

export function entryFacts(fields: AppChange["fields"]): string {
  return fields
    .map(({ label, type, value }, i) => {
      const text = activityValue(type, value);
      if (type === "number" && /^reps$/i.test(label) && fields[i - 1]?.type === "number")
        return ` × ${text}`;
      const unit = type === "number" && label.match(/ in (\S+)$/i)?.[1];
      const fact = unit ? `${text} ${unit}` : `${label} ${text}`;
      return (i ? " · " : "") + fact;
    })
    .join("");
}

function pageReview(saved: PageValues, next: PageValues) {
  const now = new Map(saved);
  const mine = new Map(next);
  const lines = [];
  for (const key of new Set([...now.keys(), ...mine.keys()])) {
    if (now.get(key) === mine.get(key)) continue;
    lines.push(`${key} · ${now.get(key) ?? "Not set"} → ${mine.get(key) ?? "Remove"}`);
  }
  if (lines.length) lines.unshift("Try again replaces the saved values shown here with yours.");
  return lines;
}

/** Identify the record here even when a filter hides it in the app itself. */
export function reviewLines(
  collections: AppCollection[],
  { page, items }: Pick<NonNullable<AppSessionState["review"]>, "page" | "items">,
): string[] {
  if (page) return pageReview(page.before, page.values);
  return items.map(({ op, now }) => {
    const key = op.op === "add" ? op.collection : now?.collection;
    const collection = collections.find((each) => each.key === key);
    const label = collection?.label ?? key ?? "Entry";
    const title =
      op.op === "add" ? `Add to ${label}` : op.op === "remove" ? `Delete from ${label}` : label;
    const values: AppValues =
      op.op === "add" ? op.values : (now?.values ?? (op.op === "update" ? op.was : {}));
    const set: AppValues = op.op === "update" ? op.set : {};
    const fields = Object.keys({ ...values, ...set }).map((name) => {
      const field = collection?.fields.find((each) => each.key === name);
      const format = (value: AppValue, other: AppValue) => {
        // A refused value may itself have the wrong type.
        const type = field?.type ?? "text";
        if (type === "date" && value && !Number.isFinite(Date.parse(`${value}T12:00:00`)))
          return String(value);
        if (type === "time" && value && !Number.isFinite(new Date(Number(value)).getTime()))
          return String(value);
        if (type === "yesno" && value !== null && typeof value !== "boolean") return String(value);
        return activityValue(type, value, other);
      };
      const was = values[name] ?? null;
      const next = set[name] ?? null;
      const value = format(was, next);
      const change = Object.hasOwn(set, name) ? ` → ${format(next, was)}` : "";
      return `${field?.label ?? name} ${value}${change}`;
    });
    return [title, ...fields].join(" · ");
  });
}
