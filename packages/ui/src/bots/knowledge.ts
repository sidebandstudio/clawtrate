import {
  MAX_BOT_FILE_GIVEN_NAME,
  type BotReferences,
  type BridgeCommand,
  type GatewayStamp,
  type MemoryScope,
  type ReferenceOrigin,
} from "@clawtrate/core";
import { safeFileName } from "@clawtrate/engine/safe-file-name";
import { splitSkill } from "@clawtrate/engine/skill-file";
import {
  CLEAR_CHANGES,
  fileGoneTitle,
  MEMORY_NOT_REMOVED,
  notRemovedLine,
  REPLACE_DRAFT,
  STEPS_NOT_REMOVED,
  NO_TEXT,
  TOO_LONG_TO_REMEMBER,
  type ReferenceUse,
} from "./knowledge-words.ts";

/** The longest plain name the page gives a file or steps. */
export const NAME_MAX = 120;

/** Only letters, digits, dots, dashes and underscores, without accents, from a letter or digit. */
const plainPart = (part: string) =>
  part
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/-+/g, "-");

/**
 * A plain name from a person's own: what an engine takes as a skill's, and an older one as a file's
 * in `references/`. An empty stem takes the fallback's and keeps its own extension.
 */
export function plainName(name: string, fallback: string): string {
  const extension = /\.[A-Za-z0-9]{1,16}$/.exec(name)?.[0] ?? "";
  const own = plainPart(name.slice(0, name.length - extension.length));
  if (own === "" && extension === "") return fallback;
  const base = own === "" ? fallback.replace(/\.[^.]*$/, "") : own;
  return `${base.slice(0, NAME_MAX - extension.length)}${extension}`;
}

/**
 * The name a given file gets from a person's own: that name made safe to save, where the engine takes
 * one in any language (`ConnectionState.givenNames`), else a plain one.
 */
export function givenName(name: string, fallback: string, anyLanguage: boolean): string {
  const own = name.trim();
  if (!anyLanguage || /^(\.[A-Za-z0-9]{1,16})?$/.test(own)) return plainName(own, fallback);
  // An engine on Windows refuses "~" before a digit.
  return safeFileName(own.normalize("NFC"), MAX_BOT_FILE_GIVEN_NAME)
    .replace(/[. ]+$/, "")
    .replace(/~(?=\d)/g, "-")
    .normalize("NFC");
}

/** A skill's name from a file's: its name without its extension, lower case. */
export const stepsNameOf = (name: string | null) =>
  plainName((name ?? "").replace(/\.[^.]*$/, "").toLowerCase(), "steps");

/** A skill's "when to use it": its file's own description, else the text's first line, cut to fit. */
export function whenOf(text: string): string {
  const { description, body } = splitSkill(text);
  return (
    description.slice(0, STEPS_WHEN_MAX) ||
    (body.split("\n").find((line) => line.trim() !== "") ?? "").trim().slice(0, 120)
  );
}

/** The name a file given from pasted text starts with. */
export const PASTED_NAME = "notes.txt";

/** What a person is giving the bot, as typed so far, kept until it is given. */
export type Draft = {
  use: ReferenceUse;
  text: string;
  /** The file picked, by the name it is given (`givenName`); null for text pasted. */
  file: string | null;
  /** The person changed the picked file's text: only here is it as they have it. */
  corrected: boolean;
  /** The name the bot's file gets. */
  fileName: string;
  scope: Extract<MemoryScope, "bot" | "personal">;
  /** Null until the person types their own. */
  stepsName: string | null;
  stepsWhen: string | null;
};
export const blank: Draft = {
  use: "file",
  text: "",
  file: null,
  corrected: false,
  fileName: PASTED_NAME,
  scope: "bot",
  stepsName: null,
  stepsWhen: null,
};
export const typed = (draft: Draft) =>
  draft.text !== "" ||
  draft.file !== null ||
  draft.fileName !== PASTED_NAME ||
  draft.stepsName !== null ||
  draft.stepsWhen !== null;

export type PickedText = { name: string; text: string };

export function fileReplacement(from: Draft, picked: PickedText | null, anyLanguage: boolean) {
  const file = picked && givenName(picked.name, PASTED_NAME, anyLanguage);
  const to = {
    ...from,
    file,
    text: picked?.text ?? "",
    corrected: false,
    fileName: file ?? PASTED_NAME,
    ...(picked && { stepsName: null, stepsWhen: null }),
  };
  const typedText = (from.file === null || from.corrected) && from.text !== "";
  const named = from.fileName !== (from.file ?? PASTED_NAME);
  const steps = picked !== null && (from.stepsName !== null || from.stepsWhen !== null);
  const question = typedText || named || steps ? (picked ? REPLACE_DRAFT : CLEAR_CHANGES) : null;
  return { from, to, question };
}

export const STEPS_WHEN_MAX = 1024;

export function notText(words: string) {
  for (const char of words) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 && code !== 9 && code !== 10 && code !== 13) return true;
  }
  return false;
}

export function giveProblem({ text, use }: Draft) {
  if (text.trim() === "") return NO_TEXT;
  // Counted as it is saved: with the first line's indent, without the blank lines before it.
  if (use === "memory" && [...text.trimEnd().replace(/^\s*\n/, "")].length > 2000)
    return TOO_LONG_TO_REMEMBER;
  return null;
}

export function giveReference(
  draft: Draft,
  botId: string,
  usesProfile: boolean,
  stamp: GatewayStamp,
  anyLanguage: boolean,
) {
  const { use, text, fileName, scope, stepsName, stepsWhen } = draft;
  // Picked before an update or on another engine, perhaps: named as this one takes it.
  const file = draft.file && givenName(draft.file, PASTED_NAME, anyLanguage);
  const from: ReferenceOrigin = file === null ? { kind: "passage" } : { kind: "file", name: file };
  if (use === "file")
    return {
      type: "addBotReference",
      botId,
      name: givenName(fileName, file ?? PASTED_NAME, anyLanguage),
      text,
      stamp,
    } satisfies BridgeCommand;
  if (use === "memory")
    return {
      type: "addMemoryItem",
      botId,
      scope: usesProfile ? scope : "bot",
      text,
      from,
      stamp,
    } satisfies BridgeCommand;
  return {
    type: "addBotSkill",
    botId,
    name: stepsName ?? stepsNameOf(file),
    description: stepsWhen ?? whenOf(text),
    text,
    from,
    stamp,
  } satisfies BridgeCommand;
}

export type ListedFile = BotReferences["files"][number];
/** A Remove card keeps the file, memory or steps as it was listed when the card opened. */
export type Confirm =
  | { kind: "file"; name: string; addedAt: number; missing: boolean }
  | {
      kind: "memory";
      row: string;
      id: string;
      revision: string | undefined;
      entryId: string | undefined;
      from: ReferenceOrigin;
    }
  | { kind: "steps"; name: string; hash: string; made?: string };

/** Whether the row still holds the file opened for viewing or removal. */
export const sameFile = (
  now: ListedFile | undefined,
  then: { name: string; addedAt: number; missing?: boolean },
) =>
  now?.name === then.name &&
  now.addedAt === then.addedAt &&
  (now.missing === true) === (then.missing === true);

/** Whether what a Remove card was opened for is listed as it was then. */
export const listedStill = (list: BotReferences, then: Confirm) =>
  then.kind === "file"
    ? sameFile(
        list.files.find((each) => each.name === then.name),
        then,
      )
    : then.kind === "steps"
      ? list.steps.some(
          (each) => each.name === then.name && each.hash === then.hash && each.made === then.made,
        )
      : list.memory.some((each) => each.id === then.id && each.revision === then.revision);

export function removeReference(what: Confirm, botId: string, stamp: GatewayStamp) {
  if (what.kind === "file")
    return {
      type: "removeBotReference",
      botId,
      name: what.name,
      listed: { addedAt: what.addedAt, missing: what.missing },
      stamp,
    } satisfies BridgeCommand;
  if (what.kind === "steps")
    return {
      type: "removeBotSkill",
      botId,
      name: what.name,
      hash: what.hash,
      ...(what.made !== undefined && { made: what.made }),
      stamp,
    } satisfies BridgeCommand;
  const { id, revision, entryId } = what;
  return (
    revision === undefined
      ? { type: "changeMemoryItem", botId, id, text: null, stamp }
      : {
          type: "removeMemoryItem",
          botId,
          id,
          revision,
          ...(entryId === undefined ? {} : { entryId }),
          stamp,
        }
  ) satisfies BridgeCommand;
}

export function knowledgeItems(read: BotReferences | null, usesProfile: boolean) {
  const files = read?.files ?? [];
  // About you only while the bot uses the profile.
  const memory = (read?.memory ?? []).filter((each) => usesProfile || each.scope !== "personal");
  // Two that read the same share an id, not a revision (#6390).
  const memoryRow = ({ id, revision }: (typeof memory)[number]) =>
    `memory:${memory.filter((other) => other.id === id).length > 1 ? revision : id}`;
  const steps = read?.steps ?? [];
  // A file listed as missing is gone or changed: the bot doesn't have it.
  const present = new Set(files.filter((each) => !each.missing).map((each) => each.name));
  // What this bot remembers from a file of its own: an About you item names a file, which may have
  // been another bot's.
  const rememberedFrom = (fileShown: string) =>
    memory.filter(
      (each) =>
        each.scope !== "personal" && each.from.kind === "file" && each.from.name === fileShown,
    ).length;
  return { files, memory, memoryRow, steps, present, rememberedFrom };
}

export const rowOf = (what: Confirm) =>
  what.kind === "memory" ? what.row : `${what.kind}:${what.name}`;

/** Why the Remove card of `row` closed by itself, for a file from how it is listed now. */
export function notRemovedWords(row: string, read: BotReferences | null, name: string) {
  if (row.startsWith("memory:")) return MEMORY_NOT_REMOVED;
  if (row.startsWith("steps:")) return STEPS_NOT_REMOVED;
  const shown = row.slice("file:".length);
  const now = read?.files.find((each) => each.name === shown);
  return now === undefined
    ? fileGoneTitle(shown, name)
    : notRemovedLine(shown, name, now.missing === true);
}
