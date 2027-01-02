// Unsent drafts (F-073): one per task on each gateway, by the gateway's own identity, kept while
// the app runs and, in core's store (the Keychain on iPhone), across launches. Until the gateway
// has named itself, a draft lives in memory for that connection only, and goes to the gateway
// once the connection names it; never by its address, which another gateway can answer at.
// While a connection says who its gateway is again (each reconnect), the draft shown is still
// that of the gateway it last confirmed in this launch (`place`): the same one back, nothing
// moves; another, its own draft shows, and the first keeps what was typed meanwhile.
// Words handed to core leave the draft and stay kept, in the same change, until the gateway
// accepts them, they are cancelled, or the task's history read from the gateway they were written
// for no longer has them waiting (`hold`): if iOS ends the app first, they come back to their
// field on the next launch in the order they were sent, never sent by themselves, marked as
// maybe sent already (`returned`). The files in a draft's box, and those of its sends the engine
// doesn't have yet, are kept with it by reference (`files`; the copies are `attached.ts`'s), and
// come back to its box. Files the engine has are no longer kept here, and those a full iPhone
// couldn't keep never were: words held with them keep how many went, and come back saying so
// (`lostFiles`), also for a message that was files alone, until a message is sent from it or its
// field is emptied (also before the kept drafts were read); a send refused, or held when iOS ended
// the app, brings the line back, and the line moves with the words to another bot's New task and
// back. Removing a gateway forgets its drafts, and a send still out then brings nothing back.
// A "/" choice or a team recipient chosen with "@" is the draft's chip (`chip`), kept with its words under the
// same key, across launches too, and only for a gateway that has named itself; a choice changes
// both in one store change. Words and chip are one draft: past `MAX_DRAFTS`, the oldest draft
// gives way, both of them. Words handed to core are held with their chip, sent as its text in
// front (`bodyOf`); a send refused, or held when iOS ended the app, comes back first in the field
// with its own chip, in the same store change that stops holding it, and a chip chosen meanwhile
// becomes its text after them (`returnedDraft`), so the send pressed first goes as it was.
// Linked tasks live alongside the words as ordered keys. A send holds only the keys it included,
// and brings those keys back with its words if it is refused or interrupted.
// The reply each send was pressed with is kept with it in memory only, while it is held, so Edit
// puts back exactly what Send was pressed with (`pressed`). What Edit, or Stop and settle, takes out
// of a chat on the engine is kept, across launches too, until its words are in the box or it stays
// in the chat (`keepEdit`, #5884).
// The kept drafts are one stored item, written again after each change, one write at a time, so
// a later draft is never overwritten by an earlier one. It keeps them in the order they changed,
// words and chips alike, and a launch reads them back in it before `MAX_DRAFTS` applies.

import { decodeAvatarChoice, encodeAvatarChoice, type AvatarChoice } from "@clawtrate/core";
import type {
  ClawtrateState,
  ConnectionState,
  KeyValueStore,
  MenuRow,
  QuestionCard,
  ReplyQuote,
  Routine,
  RoutineFields,
} from "@clawtrate/core";
import { MAX_QUOTES, randomId, sha256Hex, utf8Bytes } from "@clawtrate/core";
import { knownZone, type Draft as Form } from "../../../packages/ui/src/routines/draft.ts";
import { createQuestionDrafts, type CardWords, type QuestionDrafts } from "./question-drafts.ts";
import { COMPOSER_WORDS } from "./presentation/composer.ts";
import type { NewBotDraft } from "./presentation/new-bot.ts";
import type { ReplyTarget } from "./presentation/message-actions.ts";
import {
  draftOf,
  typedDraft,
  type Drafts as Choices,
} from "../../../packages/ui/src/cards/question-draft.ts";
import { sentText } from "../../../packages/ui/src/menu-rows.ts";
import {
  dropQuotes,
  onQuotes,
  placedQuotes,
  putBackQuotes,
  quotePlaces,
  quotesAt,
  type DraftQuote,
  type PlacedQuotes,
} from "../../../packages/ui/src/quotes.ts";

/** The stored item that holds every draft, oldest first. */
export const DRAFTS_KEY = "drafts";
/** Drafts kept at most: past this, the oldest gives way. */
export const MAX_DRAFTS = 50;
const NO_TASKS: readonly string[] = [];
const CHOOSE_BOT: MenuRow = { kind: "bot", name: "Choose a bot", insert: "@", description: null };

/** The words a message sends: its chip's text in front (`sentText`). */
export const bodyOf = (chip: MenuRow | null, words: string) =>
  sentText(chip && chip.kind !== "bot" ? [chip] : [], words);

/** The words as typed, for the field, with a chip that it can't hold in front. */
const withChip = (chip: MenuRow | null, words: string) =>
  chip && !(chip.kind === "bot" && !chip.botId) ? sentText([chip], words) : words;

/**
 * A draft once sends that didn't go come back to it, oldest first: the first one's words go first,
 * with its own chip; the others, then what the field holds now, follow as words, each chip as its
 * text in front of its words. Different recipients require a choice before Send works.
 */
export function returnedDraft(
  now: { text: string; chip: MenuRow | null; app?: string | null },
  back: ReadonlyArray<{ words: string; chip: MenuRow | null; app?: string | null }>,
) {
  const [first, ...rest] = back;
  const later = [...rest, { words: now.text, chip: now.chip }];
  const all = [first!, ...later];
  // A recipient without an id keeps Send locked until the person chooses, even after a restart.
  if (
    all.some(({ chip }) => chip?.kind === "bot" && !chip.botId) ||
    later.some(({ words, chip }) => (words.trim() || chip) && chip?.botId !== first!.chip?.botId)
  ) {
    return {
      text: all
        .map((each) => withChip(each.chip, each.words))
        .filter(Boolean)
        .join("\n"),
      chip: CHOOSE_BOT,
    };
  }
  const app = first!.app;
  const after = later.map((each) =>
    each.chip?.kind === "bot" ? each.words : withChip(each.chip, each.words),
  );
  return {
    text: [first!.words, ...after].filter((part) => part.trim() !== "").join("\n"),
    chip: first!.chip,
    ...(app &&
      rest.every((each) => each.app === app) &&
      ((!now.text.trim() && !now.chip) || now.app === app) && { app }),
  };
}

/** Words handed to core, kept until the gateway accepts what they became. */
export type Held = {
  /** The task keys handed to core, with the body used to find a new task's creation. */
  linked(keys: readonly string[], body: string): void;
  /** They became this message of this task. */
  sent(task: string, id: string): void;
  /** They went, or may have: they are no longer kept here, and nothing of them comes back. */
  went(): void;
  /** Nothing went: they are no longer kept here, and the draft's line about lost files is back. */
  release(): void;
  /**
   * Nothing went, and they come back to the draft as `release` lets them go, in the same store
   * change: first in the field, with their chip (`returnedDraft`). Gives the draft's key: another
   * one when New task was left meanwhile (`closeNew`).
   */
  back(): string;
  /**
   * Start as new task, from a task's draft: they come back to it, as `back` brings them, once
   * core's creation of them is refused for certain, whenever that is; until then they stay with
   * the creation, which may yet be made (`tracked`).
   */
  backIfRefused(): void;
  /**
   * Nothing of them comes back to the draft: a task creation core keeps a record of has them and
   * says what became of them, or the draft was forgotten or dropped since.
   */
  tracked(): boolean;
};

/**
 * A file kept with a draft: its copy's name in the app's own folder (`Pickers.keep`), as chosen,
 * and when it was kept. With `engine`, `copy` is the engine's id of a file it keeps for the draft.
 */
export type KeptFile = {
  copy: string;
  name: string;
  mimeType: string;
  bytes: number;
  at: number;
  engine?: true;
  gone?: true | "sent";
};

/** What a Send was pressed with: the words apart from their chip, the chip, and the reply's quote. */
export type Pressed = {
  words: string;
  chip: MenuRow | null;
  quote: ReplyTarget | null;
  taskKeys?: readonly string[];
};

/**
 * What Edit, or Stop and settle, takes out of its chat (#5884), as it comes back to the box:
 * `message` is the message's id, `id` the one it is taken out under. Its `files` stay on the engine.
 */
export type KeptEdit = {
  id: string;
  message: string;
  text: string;
  chip: MenuRow | null;
  taskKeys: readonly string[];
  files: readonly KeptFile[];
  quotes: readonly ReplyQuote[];
  /** The app it is about. */
  app?: string | null;
  /** When it was written. */
  at?: number;
};

// A message, visible or set aside, can resume only its original question. Mixed words
// (owner: null) stay a message. The other answers survive their cards until returned.
type Saved = { owner?: string | null | undefined; others?: Choices | undefined };
/** A secret lives only while the app runs. Emptying the field keeps what it set aside. */
type Answering = Saved & { answer: string; secret?: true; aside?: string; chooseBot?: true };
type Separate = Saved & { separateFor: string | null };
type DraftQuestion = string | Answering | Separate | null;
const parked = ({ answer, aside, chooseBot, owner, others }: Answering): DraftQuestion =>
  aside
    ? { answer, aside, ...(chooseBot && { chooseBot }), owner, others }
    : others
      ? { separateFor: null, others }
      : null;
const answerOf = (saved: DraftQuestion | undefined): Answering | null =>
  typeof saved === "string" ? { answer: saved } : saved && "answer" in saved ? saved : null;
/** Words set aside together, each on lines of its own. */
const lines = (...parts: (string | undefined)[]) => parts.filter((part) => part?.trim()).join("\n");

type Draft = { text: string; chip: MenuRow | null; question: DraftQuestion; app: string | null };

/** Merge by destination before combining any words. Only answers to the same question go together. */
function combine(parts: readonly Draft[], field = parts.at(-1)!): Draft {
  const saved: Saved = {};
  for (const { question } of parts)
    if (typeof question === "object" && question?.others)
      saved.others = { ...saved.others, ...question.others };
  const answering =
    answerOf(field.question) ??
    answerOf(parts.findLast((part) => part.text && answerOf(part.question))?.question);
  if (answering) {
    const question: Answering = { ...saved, answer: answering.answer };
    if (answering.secret) question.secret = true;
    const replies: string[] = [];
    const aside: string[] = [];
    const apps = new Set<string | null>();
    for (const part of parts) {
      const to = answerOf(part.question);
      const owner = typeof part.question === "object" ? part.question?.owner : undefined;
      if (to?.aside) {
        question.owner = aside.length ? null : owner;
        aside.push(to.aside);
        apps.add(part.app);
      }
      if (to?.chooseBot || part.chip?.kind === "bot") question.chooseBot = true;
      if (to?.answer === answering.answer) replies.push(part.text);
      else if (!to?.secret && (part.text.trim() || part.chip)) {
        question.owner = aside.length ? null : (to?.answer ?? owner);
        aside.push(withChip(part.chip, part.text));
        apps.add(part.app);
      }
    }
    if (aside.length) question.aside = lines(...aside);
    const app = apps.size === 1 ? [...apps][0]! : null;
    return { text: replies.filter(Boolean).join("\n"), chip: null, question, app };
  }
  const back = parts.slice(0, -1).map(({ text, chip, question, app }) => {
    const to = answerOf(question);
    return { words: to?.aside ?? text, chip: to?.chooseBot ? CHOOSE_BOT : chip, app };
  });
  const message = returnedDraft(parts.at(-1)!, back);
  const closed = parts
    .map(({ question }) => question)
    .findLast((q): q is Separate => !!q && typeof q === "object" && "separateFor" in q);
  const question =
    closed || saved.others
      ? { ...saved, separateFor: closed?.separateFor ?? null, owner: null }
      : null;
  return { ...message, question, app: message.app ?? null };
}

export type FirstBotDraft = {
  pairingId?: string | undefined;
  name: string;
  picture: AvatarChoice;
  account: string | null;
  full: boolean;
  /** A retry needs its original Create id, which lives only in this launch. */
  creating?: boolean;
};

type KeptNewBot = { draft: NewBotDraft; v1: string | null };

export type DraftPreview = { text: string; at: number };
export type Unsent = { chats: number; unsaved: boolean };

/** Why a message came back to its draft, as the box says it. */
export type DraftNotice = {
  title: string;
  reason: string | null;
  /** Of the person's own doing (`takenBackSend`): a plain note, not an error. */
  quiet?: true;
};

type LiveFiles = {
  boxes: ReadonlyMap<
    string,
    readonly { name: string; gone?: true | "sent" | undefined; unkept?: unknown }[]
  >;
  readonly restored: boolean;
  /** Whether files chosen for the draft are still on their way. */
  picking(key: string): boolean;
  move(from: string, to: string, keep: Drafts["setFiles"]): void;
};

type RoutinePlace = {
  gatewayId: string | null;
  pairingId: string | undefined;
  from?: string | undefined;
  botId: string;
  id: string | null;
};

export type RoutineDraft = {
  draft: Form;
  opened: Form;
  original: RoutineFields | null;
  accepted?: RoutineFields & Pick<Routine, "payload" | "textCut" | "updatedAt" | "change">;
  mine: { draft: Form; base: RoutineFields } | null;
  conflict?: true;
  pending?: {
    sent: RoutineFields;
    asked: { key: string } | { id: string; original: RoutineFields; expected: RoutineFields };
  };
};

type KeptRoutine = RoutinePlace & { form: RoutineDraft; v1: string };
const routineKey = ({ gatewayId, pairingId, botId, id, from }: RoutinePlace) =>
  JSON.stringify([gatewayId, pairingId, botId, id, id === null ? from || null : null]);

// As on the Mac, only read whole forms from this version.
function formDigest(row: object, redact?: (text: string) => string) {
  const body = JSON.stringify(row);
  if (body.length > 1024 * 1024 || (redact && redact(body) !== body)) return null;
  return sha256Hex(utf8Bytes(body));
}

function keptRoutine(value: unknown): value is KeptRoutine {
  if (!record(value) || !words(value.v1)) return false;
  const { v1, ...row } = value as KeptRoutine;
  return (
    v1 === formDigest(row) &&
    row.botId === row.form.draft.botId &&
    [row.form.draft, row.form.opened, row.form.mine?.draft].every(
      (form) => !form || form.tz === "auto" || knownZone(form.tz),
    )
  );
}

export type Drafts = {
  routine(place: RoutinePlace): RoutineDraft | undefined;
  setRoutine(place: RoutinePlace, form: RoutineDraft | null): void;
  questions: QuestionDrafts;
  revision(): number;
  list(engineId: string | null): Map<string, DraftPreview>;
  /**
   * What `forget` would delete of what was typed: the chats with words or files, and whether a bot's
   * or routine's form is open. Null while the kept drafts can't be read.
   */
  unsent(): Promise<Unsent | null>;
  lastBot(engineId: string | null): string | null;
  started(engineId: string, botId: string): void;
  /** Returns the field to edit. A destination's own saved draft stays separate until Back. */
  moveNew(from: string, to: string): string;
  closeNew(key: string): void;
  /** The draft for a key (`draftKey`): "" when there is none, or until `ready`. */
  get(key: string): string;
  /** Adds a link's line to the message, once: opening the link again adds nothing. */
  appendMessage(key: string, line: string): Promise<void>;
  append(key: string, text: string, from?: string): void;
  /** Keep a draft; an empty one is removed. With `chip`, its chip changes in the same store change. */
  set(
    key: string,
    text: string,
    chip?: MenuRow | null,
    taskKeys?: readonly string[],
    question?: DraftQuestion,
    app?: string | null,
  ): void;
  /** Wait for the Keychain (undefined) before offering a new random look (null). */
  firstBot(key: string): FirstBotDraft | null | undefined;
  setFirstBot(key: string, form: FirstBotDraft | null, redact: (text: string) => string): void;
  /** What is typed on one of a bot's pages (`pageKey`), until it is saved or given up. */
  page<T extends object>(key: string): T | null;
  /** One that holds a credential, or for which `PAGES_ROOM` has no room, ends with the app. */
  setPage(key: string, page: object | null, redact: (text: string) => string): void;
  /**
   * The comment being typed on a passage in a chat, until it is added, sent or given up (null). Once
   * iOS has closed the app it waits in the chat's box, as when its bar or sheet goes (#5864).
   */
  commenting(chat: { gatewayId: string; taskKey: string } | null, quote?: DraftQuote): void;
  newBots(key: string): readonly NewBotDraft[] | undefined;
  setNewBots(key: string, forms: NewBotDraft[], redact: (text: string) => string): Promise<boolean>;
  app(key: string): string | null;
  questionId(key: string): string | null;
  switchAnswer(
    key: string,
    cards: readonly QuestionCard[],
    target: string | null,
    close?: string,
  ): void;
  hasOtherAnswers(key: string): boolean;
  separateFor(key: string): string | null;
  /** The draft's words were typed for a secret (`Answering`). */
  secret(key: string): boolean;
  /** The words set aside while the draft answers (`Answering`), "" for none. */
  aside(key: string): string;
  /**
   * Words that come back to the draft now are set aside until its answer is done with (`aside`), not
   * in the box. A task or file that came back with them turns an emptied box to a message, and so
   * brings them to it at once.
   */
  setAside(key: string): boolean;
  /** Task keys in the order they were added, kept with the draft's words. */
  taskKeys(key: string): readonly string[];
  removeTask(key: string, task: string): void;
  /** The skill or command chosen from "/" for a draft, sent in front of its words; or null. */
  chip(key: string): MenuRow | null;
  /** Choose a draft's chip, or take it away. A gateway not named yet keeps none. */
  setChip(key: string, chip: MenuRow | null): void;
  /**
   * Where a task's draft is on this connection: while the connection is saying who its gateway is
   * again, the draft of the gateway it last confirmed.
   */
  place(
    connection: Pick<ConnectionState, "gatewayId" | "target"> &
      Partial<Pick<ConnectionState, "gatewayUrl">>,
    task: string,
  ): { key: string };
  /** The draft holds words sent before iOS ended the app, not known to have gone. */
  returned(key: string): boolean;
  /**
   * Files of this draft that aren't kept here, as the engine took them or the iPhone was full, went
   * with a message not known to have gone before iOS ended the app.
   */
  lostFiles(key: string): boolean;
  /**
   * Why its last message came back, kept across launches (#8488) until it is sent again, the person
   * changes it or dismisses this, or it is gone.
   */
  notice(key: string): DraftNotice | null;
  setNotice(key: string, notice: DraftNotice | null): void;
  /**
   * Keep words being sent from this draft, and the `chip` sent in front of them; `bot` for a new
   * task's first message, `files` the number of files sent with them, kept once the engine has
   * them (`sent`), `quote` the reply they were pressed as. They leave the draft.
   */
  hold(
    key: string,
    text: string,
    bot?: string,
    files?: number,
    chip?: MenuRow | null,
    quote?: ReplyTarget | null,
    app?: string | null,
  ): Held;
  /**
   * Keep what Edit takes out of the chat of the draft `key`, across launches too, until
   * `editEnded`. False when the store refused it: nothing of it is kept, and its message must stay.
   * While kept, it stands for the words held for its message: a launch brings them back only
   * through it.
   */
  keepEdit(key: string, edit: KeptEdit): Promise<boolean>;
  /** The answer to the Edit `id` was lost: its message may be out of its chat, and not in the box. */
  editLost(id: string): void;
  /**
   * Those of the draft `key` whose answer was lost, here or before iOS ended the app, the newest
   * message first: each comes back ahead of the one before it.
   */
  lostEdits(key: string): readonly KeptEdit[];
  /**
   * The Edit `id` is over; `back`, its words and files come back first in its draft, in the same
   * change. What was kept, for its chips and quotes (`putEditBack`), or null when it was over
   * already.
   */
  editEnded(id: string, back?: boolean): KeptEdit | null;
  /**
   * The files kept with each draft (`KeptFile`), as an earlier launch left them and changed since;
   * null until the kept drafts have been read.
   */
  files(): ReadonlyMap<string, readonly KeptFile[]> | null;
  /** Only copies in the last successful read or write count as handed over. */
  storedFile(copy: string): boolean;
  whenStored(copy: string, release: () => void): void;
  bindFiles(live: LiveFiles): void;
  /** Keep a draft's files, in the box and in its sends the engine doesn't have yet. */
  setFiles(key: string, files: readonly KeptFile[]): void;
  /** What the message `id`, still held here, was pressed with (`hold`); null when not known. */
  pressed(id: string): Pressed | null;
  /**
   * A deleted task's draft (`draftKey`) and the words held from it go: none is sent or brought back
   * on a later launch.
   */
  drop(key: string): Promise<void>;
  /**
   * Forget every draft and held word: the gateway is forgotten. Settles once the store keeps none
   * of them, and rejects when it couldn't delete them; called again, it tries again.
   */
  forget(): Promise<void>;
  saveBeforePairing(): Promise<void>;
  handOver(): Promise<void>;
  forgetGateway(gatewayId: string): Promise<void>;
  /** Called after each change to what `get`, `returned` and `lostFiles` give. */
  subscribe(listener: () => void): () => void;
  /** Settles once the drafts kept from an earlier launch have been read. */
  ready: Promise<void>;
  loaded(): boolean;
  /**
   * Try the Keychain again: read the drafts kept from an earlier launch, if that failed, or write
   * the drafts again, if the last write failed.
   */
  reload(): Promise<void>;
};

/** What the drafts follow of core's state: who the gateway is, and what became of a send. */
export type DraftsState = {
  get(): Pick<ClawtrateState, "connection" | "transcripts" | "creations"> &
    Partial<Pick<ClawtrateState, "routines">>;
  subscribe(listener: () => void): () => void;
};

/** Keys of drafts kept in memory for one connection: before its gateway has named itself. */
const LOCAL = "#";

/**
 * A draft's key: the gateway by its identity and the task (or `new:<bot>` for a task not
 * created yet); before the gateway has named itself, the connection's target instead.
 */
export function draftKey(
  connection: Pick<ConnectionState, "gatewayId" | "target">,
  task: string,
): string {
  return `${connection.gatewayId ?? `${LOCAL}${connection.target}`}|${task}`;
}

/**
 * All of `setPage` that is stored, in characters, the last typed first. A skill or a file can be
 * long, and every draft is one stored item, written again with each change.
 */
const PAGES_ROOM = 500_000;
/** Where what is typed on a bot's page is kept, or About you's without one: none before the computer's name. */
export const pageKey = (
  page: "memory" | "job" | "skills" | "knowledge",
  { gatewayId }: Pick<ConnectionState, "gatewayId">,
  bot?: { id: string; createdAt?: number | undefined },
) => gatewayId && `${gatewayId}|${page}:${bot ? JSON.stringify([bot.id, bot.createdAt]) : ""}`;

/** The draft is a named gateway's: its gateway has said who it is. */
export const named = (key: string) => !key.startsWith(LOCAL);

export function gatewayOf(key: string): string {
  const separator = key.indexOf("|");
  return separator === -1 ? "" : key.slice(0, separator);
}
const taskOf = (key: string) => key.slice(key.indexOf("|") + 1);
// Earlier launches may have kept a field without an id.
const fieldTask = (key: string) =>
  /^field:(?:[a-f0-9-]+:)?((?:new|app):.*)$/.exec(taskOf(key))?.[1];
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const words = (value: unknown): value is string => typeof value === "string" && value !== "";

type Kept = {
  routines: KeptRoutine[];
  cards: CardWords[];
  edited?: Record<string, unknown>;
  apps?: Record<string, unknown>;
  firstBots?: Record<string, unknown>;
  newBots?: Record<string, unknown>;
  pages?: Record<string, unknown>;
  quotes?: PlacedQuotes[];
  last?: { engineId: string; botId: string };
  drafts: Array<[string, string, DraftQuestion]>;
  /**
   * The draft's key, words, file count, command chip, the task keys sent, and whether the draft had
   * its line about lost files, then the app it was about. Earlier versions omit trailing fields.
   */
  held: Array<[string, string, number, MenuRow | null, string[], boolean, string | null]>;
  /** The draft's key and what an Edit took out of its chat (`keepEdit`). */
  edits: Array<[string, KeptEdit]>;
  returned: string[];
  notices: Array<[string, DraftNotice]>;
  lost: string[];
  chips: Array<[string, MenuRow]>;
  taskKeys: Array<[string, string[]]>;
  files: Array<[string, KeptFile[]]>;
};
function firstBotOf(value: unknown): FirstBotDraft | null {
  if (!record(value) || typeof value.name !== "string" || typeof value.picture !== "string")
    return null;
  const { pairingId, name } = value;
  const picture = decodeAvatarChoice(value.picture);
  if (!picture || (pairingId !== undefined && !words(pairingId))) return null;
  const account = words(value.account) ? value.account : null;
  return { pairingId, name, picture, account, full: !!account && value.full === true };
}

/** The "/" rows. A team recipient also needs its bot id. */
const CHIP_KINDS: ReadonlySet<unknown> = new Set(["your-skill", "team-skill", "skill", "command"]);
/** A kept chip as `MenuRow` has it, or null. */
function chipOf(value: unknown): MenuRow | null {
  if (!record(value) || !words(value.name) || !words(value.insert)) return null;
  if (value.kind === "bot" && value.insert === "@") return CHOOSE_BOT;
  if (value.kind === "bot" && words(value.botId) && value.insert.startsWith("@"))
    return {
      kind: "bot",
      name: value.name,
      botId: value.botId,
      insert: value.insert,
      description: null,
    };
  if (!CHIP_KINDS.has(value.kind) || !value.insert.startsWith("/")) return null;
  return {
    kind: value.kind as MenuRow["kind"],
    name: value.name,
    description: typeof value.description === "string" ? value.description : null,
    insert: value.insert,
  };
}
const fileCount = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
const keysOf = (value: unknown): string[] =>
  Array.isArray(value) ? [...new Set(value.filter(words))] : [];
/** A kept file as `KeptFile` has it, or none: its copy's name is one name, never a path. */
const keptFileOf = (value: unknown): KeptFile[] => {
  if (!Array.isArray(value)) return [];
  const [copy, name, mimeType, bytes, at, engine, gone] = value as unknown[];
  return words(copy) &&
    /^\w[\w.-]*$/.test(copy) &&
    words(name) &&
    typeof mimeType === "string" &&
    typeof bytes === "number" &&
    Number.isSafeInteger(bytes) &&
    bytes >= 0 &&
    typeof at === "number" &&
    Number.isFinite(at)
    ? [
        {
          copy,
          name,
          mimeType,
          bytes,
          at,
          ...(engine === 1 && { engine: true as const }),
          ...((gone === true || gone === "sent") && { gone }),
        },
      ]
    : [];
};

const quotesOf = (value: unknown): ReplyQuote[] =>
  (Array.isArray(value) ? value : []).filter(
    (each) =>
      record(each) &&
      words(each.messageId) &&
      typeof each.at === "number" &&
      words(each.text) &&
      typeof each.comment === "string",
  );
/** A kept file as it is stored (`keptFileOf`). */
const fileRow = ({ copy, name, mimeType, bytes, at, engine, gone }: KeptFile) => [
  copy,
  name,
  mimeType,
  bytes,
  at,
  ...(gone ? [engine ? 1 : 0, gone] : engine ? [1] : []),
];

function parse(value: string | null): Kept {
  try {
    const kept: unknown = value === null ? null : JSON.parse(value);
    if (!record(kept)) throw new Error("not drafts");
    const answers = record(kept.answers) ? kept.answers : {};
    return {
      routines: Array.isArray(kept.routines)
        ? kept.routines.slice(-MAX_DRAFTS).filter(keptRoutine)
        : [],
      cards: (Array.isArray(kept.cards) ? kept.cards : []).filter(
        (row): row is CardWords =>
          Array.isArray(row) &&
          words(row[0]) &&
          named(row[0]) &&
          words(row[1]) &&
          record(row[2]) &&
          Object.values(row[2]).every(words),
      ),
      ...(record(kept.newBots) && { newBots: kept.newBots }),
      ...(record(kept.pages) && { pages: kept.pages }),
      ...(Array.isArray(kept.quotes) && {
        quotes: (kept.quotes as unknown[]).filter(
          (row): row is PlacedQuotes =>
            record(row) && words(row.gatewayId) && words(row.taskKey) && Array.isArray(row.quotes),
        ),
      }),
      ...(record(kept.firstBots) && { firstBots: kept.firstBots }),
      ...(record(kept.apps) && { apps: kept.apps }),
      ...(record(kept.edited) && { edited: kept.edited }),
      ...(record(kept.last) &&
        words(kept.last.engineId) &&
        words(kept.last.botId) && {
          last: { engineId: kept.last.engineId, botId: kept.last.botId },
        }),
      // A draft that is a chip alone is kept with no words, in its place.
      drafts: Object.entries(record(kept.drafts) ? kept.drafts : {})
        .filter((entry): entry is [string, string] => words(entry[1]) || entry[1] === "")
        .map(([key, text]) => {
          const question = answers[key];
          if (!record(question)) return [key, text, words(question) ? question : null];
          const saved: Saved = {};
          if (question.owner === null || words(question.owner)) saved.owner = question.owner;
          // Earlier versions kept no owner: these words may have been another question's answer.
          else if (words(question.aside) || (text && words(question.separateFor)))
            saved.owner = null;
          if (record(question.others))
            saved.others = Object.fromEntries(
              Object.entries(question.others).flatMap(([id, draft]) =>
                record(draft) && words(draft.own) ? [[id, typedDraft(draft.own)]] : [],
              ),
            );
          if (words(question.separateFor) || question.separateFor === null)
            return [key, text, { ...saved, separateFor: question.separateFor }];
          if (words(question.answer)) {
            const to: Answering = { ...saved, answer: question.answer };
            if (words(question.aside)) {
              to.aside = question.aside;
              if (question.chooseBot === true) to.chooseBot = true;
            }
            // Kept by a build that kept words typed for a secret: those go, as at any launch.
            return [key, question.secret === true ? "" : text, to];
          }
          return [key, text, null];
        }),
      held: (Array.isArray(kept.held) ? kept.held : []).flatMap((each): Kept["held"] => {
        if (!Array.isArray(each) || !words(each[0])) return [];
        const chip = chipOf(each[3]);
        const taskKeys = keysOf(each[4]);
        const lost = each[5] === true;
        const app = words(each[6]) ? each[6] : null;
        // With no words and nothing else, it was files alone, which are in `files`.
        return words(each[1]) || each[1] === ""
          ? [[each[0], each[1], fileCount(each[2]), chip, taskKeys, lost, app]]
          : [];
      }),
      edits: (Array.isArray(kept.edits) ? kept.edits : []).flatMap((each): Kept["edits"] => {
        const [key, id, message, text, chip, taskKeys, app, files, quotes, at] = Array.isArray(each)
          ? each
          : [];
        if (!words(key) || !words(id) || !words(message) || typeof text !== "string") return [];
        const kept = {
          ...{ id, message, text, chip: chipOf(chip), taskKeys: keysOf(taskKeys) },
          ...(words(app) && { app }),
          files: Array.isArray(files) ? files.flatMap(keptFileOf) : [],
          quotes: quotesOf(quotes),
          ...(typeof at === "number" && { at }),
        };
        return [[key, kept]];
      }),
      returned: (Array.isArray(kept.returned) ? kept.returned : []).filter(words),
      notices: Object.entries(record(kept.notices) ? kept.notices : {}).flatMap(
        ([key, value]): Kept["notices"] => {
          const [title, reason, quiet] = Array.isArray(value) ? value : [];
          return words(title)
            ? [
                [
                  key,
                  { title, reason: words(reason) ? reason : null, ...(quiet && { quiet: true }) },
                ],
              ]
            : [];
        },
      ),
      lost: (Array.isArray(kept.lost) ? kept.lost : []).filter(words),
      chips: Object.entries(record(kept.chips) ? kept.chips : {}).flatMap(
        ([key, value]): Kept["chips"] => {
          const chip = chipOf(value);
          return chip ? [[key, chip]] : [];
        },
      ),
      taskKeys: Object.entries(record(kept.taskKeys) ? kept.taskKeys : {}).flatMap(
        ([key, value]): Kept["taskKeys"] => {
          const keys = keysOf(value);
          return named(key) && keys.length > 0 ? [[key, keys]] : [];
        },
      ),
      files: Object.entries(record(kept.files) ? kept.files : {}).flatMap(
        ([key, value]): Kept["files"] => {
          const list = Array.isArray(value) ? value.flatMap(keptFileOf) : [];
          return named(key) && list.length > 0 ? [[key, list]] : [];
        },
      ),
    };
  } catch {
    return {
      routines: [],
      cards: [],
      drafts: [],
      held: [],
      edits: [],
      returned: [],
      notices: [],
      lost: [],
      chips: [],
      taskKeys: [],
      files: [],
    };
  }
}

type Holding = {
  app: string | null;
  key: string;
  target: number | null;
  text: string;
  /** The exact sent body for matching a creation. In memory only. */
  body: string;
  taskKeys: readonly string[];
  /** The draft's task keys when these were linked: their order if they come back. In memory only. */
  drafted: readonly string[];
  /** The skill or command sent in front of them. */
  chip: MenuRow | null;
  /** A new task's bot, until the creation is known. */
  bot: string | null;
  /** The message, or the task creation, they became. */
  id: string | null;
  /** The task the message is in; null while it is a creation. */
  task: string | null;
  /** Core keeps a record of the creation. */
  recorded: boolean;
  /** Files sent with the words. */
  files: number;
  /** Those of them that couldn't be kept with the draft, as on a full iPhone. */
  unkept: number;
  /** The draft had its line about lost files, and wasn't emptied since. */
  lost: boolean;
  /** Forget or Drop ended the draft they came from: nothing of them comes back. */
  ended: boolean;
  /** The reply Send was pressed with; in memory only. */
  quote: ReplyTarget | null;
  /** Their creation refused for certain, they come back to the draft (`backIfRefused`). */
  backIfRefused: boolean;
  /** They came back so. */
  cameBack: boolean;
};

export function createDrafts(
  store: KeyValueStore,
  state?: DraftsState,
  session?: string,
  redact: (text: string) => string = String,
): Drafts {
  const item = session ? `engine.drafts.${session}` : DRAFTS_KEY;
  let revision = 0;
  let last: Kept["last"];
  const routines = new Map<string, KeptRoutine>();
  const earlyRoutines = new Set<string>();
  const keepRoutine = (row: KeptRoutine) => {
    routines.set(routineKey(row), row);
    if (routines.size > MAX_DRAFTS) routines.delete(routines.keys().next().value!);
  };
  const pruneRoutines = () => {
    if (!state || !routines.size) return false;
    const { connection, routines: list } = state.get();
    if (!list || list.status !== "loaded" || list.listedOn !== connection.hello) return false;
    let changed = false;
    for (const [key, row] of routines) {
      if (
        row.id === null ||
        row.gatewayId !== connection.gatewayId ||
        row.pairingId !== connection.pairingId
      )
        continue;
      if (list.omitted && list.removed?.id !== row.id) continue;
      if (!list.routines.some((item) => item.id === row.id)) {
        routines.delete(key);
        changed = true;
      }
    }
    return changed;
  };
  const questions = createQuestionDrafts(state);
  const edited = new Map<string, number>();
  const drafts = new Map<string, { text: string; app: string | null }>();
  const appOf = (key: string) => drafts.get(key)?.app ?? null;
  const answers = new Map<string, NonNullable<DraftQuestion>>();
  const separate = (key: string) => {
    const saved = answers.get(key);
    return typeof saved === "object" ? saved : null;
  };
  const local = new Map<string, string>();
  const returned = new Set<string>();
  const notices = new Map<string, DraftNotice>();
  /** Drafts whose files went with a message iOS ended the app on: their files weren't kept. */
  const lost = new Set<string>();
  /** Each named gateway's drafts' chips. */
  const chips = new Map<string, MenuRow>();
  const newBots = new Map<string, KeptNewBot[]>();
  const firstBots = new Map<string, FirstBotDraft & { secret?: boolean }>();
  const pages = new Map<string, { page: object; redact?: (text: string) => string }>();
  /** The computers whose quotes are stored here: the phone's other computers store their own. */
  const quoted = new Set<string>();
  let comment: PlacedQuotes | null = null;
  let storedQuotes = "[]";
  const quoteRows = () => {
    const here = state?.get().connection.gatewayId;
    if (here) quoted.add(here);
    const rows = placedQuotes();
    if (comment) {
      const { gatewayId, taskKey, quotes } = comment;
      const at = rows.findIndex((row) => row.gatewayId === gatewayId && row.taskKey === taskKey);
      if (at < 0) rows.push(comment);
      else
        rows[at] = { ...rows[at]!, quotes: [...rows[at]!.quotes, ...quotes].slice(0, MAX_QUOTES) };
    }
    return rows
      .filter((row) => quoted.has(row.gatewayId))
      .map((row) => ({
        ...row,
        quotes: row.quotes.filter((quote) => {
          const text = JSON.stringify(quote);
          return redact(text) === text;
        }),
      }))
      .filter((row) => row.quotes.length > 0);
  };
  const keepQuotes = () => {
    const now = JSON.stringify(quoteRows());
    if (now === storedQuotes) return;
    storedQuotes = now;
    void write();
  };
  const forgetQuotes = (gatewayId: string) => {
    if (comment?.gatewayId === gatewayId) comment = null;
    for (const at of quotePlaces())
      if (at.gatewayId === gatewayId) dropQuotes(gatewayId, at.taskKey);
  };
  const tasks = new Map<string, readonly string[]>();
  const getTaskKeys = (key: string) => tasks.get(key) ?? NO_TASKS;
  /** Each named gateway's drafts' files. Never given way past `MAX_DRAFTS`: a file is never lost. */
  const files = new Map<string, readonly KeptFile[]>();
  const storedCopies = new Set<string>();
  const incoming = new Map<string, () => void>();
  const storedFiles = (snapshot: readonly [string, readonly KeptFile[]][]) => {
    storedCopies.clear();
    for (const [, list] of snapshot) {
      for (const { copy, engine } of list) {
        if (engine) continue;
        storedCopies.add(copy);
        incoming.get(copy)?.();
        incoming.delete(copy);
      }
    }
  };
  /** Named drafts by key, the oldest change first: words and chip are kept and give way as one. */
  const order = new Set<string>();
  /** Chips chosen or taken away before the kept drafts were read: these follow what was kept. */
  const earlyChips = new Map<string, MenuRow | null>();
  const earlyTasks = new Map<string, readonly string[]>();
  /** Drafts whose notice was set or cleared before then. */
  const earlyNotices = new Set<string>();
  let held: Holding[] = [];
  /** Those whose send hasn't answered: `back` can still bring one that has left `held`. */
  const open = new Set<Holding>();
  /** What Edits take out, by the id each goes under, with its draft; `lost` once asked for. */
  const edits = new Map<string, { key: string; edit: KeptEdit; lost: boolean }>();
  const listeners = new Set<() => void>();
  // Written before the kept drafts were read: these follow what was kept of the same draft.
  const early = new Map<string, { text: string; question: DraftQuestion; app: string | null }>();
  const earlyOrder = new Set<string>();
  const touchEarly = (key: string) => {
    earlyOrder.delete(key);
    earlyOrder.add(key);
  };
  let read = false;
  let readFailed = false;
  // Deleted before the kept drafts were read: what was kept of these goes too.
  const dropped = new Set<string>();
  let forgotten = false;
  let handedOver = false;
  /** The gateway each task history shown was read from: the one named when it was first seen. */
  const loadedFrom = new WeakMap<object, string | null>();
  /** The gateway this launch last confirmed, and the connection target it was confirmed on. */
  let confirmed: { target: number; gatewayId: string; gatewayUrl: string | null } | null = null;
  let writing = false;
  let again = false;
  let unsaved = false;

  const notify = () => {
    revision += 1;
    for (const listener of listeners) listener();
  };

  // Whoever waits for the next write to land: true once the store has it, false when it failed.
  let waiting: Array<(stored: boolean) => void> = [];
  /**
   * Write what is kept now, once any write on its way has landed; whether the store took it.
   * `landed` hears it before the next write is made, which starts at once.
   */
  const write = (landed?: (stored: boolean) => void) =>
    new Promise<boolean>((settle) => {
      if (handedOver) return settle(false);
      waiting.push((stored) => {
        landed?.(stored);
        settle(stored);
      });
      if (!read) void reload().catch(() => {});
      if (!read || writing) again = true;
      else flush();
    });
  const flush = () => {
    again = false;
    writing = true;
    const settling = waiting;
    waiting = [];
    // Held words whose gateway hasn't named itself go once it has, under its name. Those of a
    // message an Edit takes out go as its copy, so a launch brings them back once.
    const holding = held.filter(
      (each) =>
        !each.key.startsWith(LOCAL) &&
        ![...edits.values()].some(({ edit }) => edit.message === each.id),
    );
    // Words typed for a secret live only while the app runs (#5923): kept as an emptied box is,
    // with only the words the answer set aside.
    const kept = new Map(
      [...order].map((key): [string, [string, DraftQuestion]] => {
        const answering = answerOf(answers.get(key));
        if (!answering?.secret) return [key, [get(key), answers.get(key) ?? null]];
        return [key, ["", parked(answering)]];
      }),
    );
    const apps = [...kept].flatMap(([key]) => (appOf(key) ? [[key, appOf(key)]] : []));
    const bots = [...newBots].flatMap(([key, forms]) => {
      const rows = forms.filter((row) => row.v1);
      return rows.length ? [[key, rows]] : [];
    });
    const forms = [...firstBots].flatMap(
      ([key, { pairingId, name, picture, account, full, creating, secret }]) =>
        creating || secret
          ? []
          : [[key, { pairingId, name, picture: encodeAvatarChoice(picture), account, full }]],
    );
    let room = PAGES_ROOM;
    const written = [...pages].reverse().flatMap(([key, { page, redact }]) => {
      const size = JSON.stringify(page).length;
      const v1 = size <= room && formDigest({ key, page }, redact);
      if (!v1) return [];
      room -= size;
      return [[key, { page, v1 }] as const];
    });
    const quotes = quoteRows();
    const keptAnswers = [...kept].flatMap(([key, [, question]]) =>
      question === null ? [] : [[key, question] as const],
    );
    // And the files in their box with them, but for those of a message taken back over them.
    const keptFiles = [...files].flatMap(([key, list]): [string, readonly KeptFile[]][] => {
      const kept = answerOf(answers.get(key))?.secret ? list.filter((file) => file.engine) : list;
      return kept.length > 0 ? [[key, kept]] : [];
    });
    const cards = questions.kept();
    // Only with its draft: one pushed out, or gone, says nothing after a launch.
    const keptNotices = [...notices].filter(([key]) => order.has(key) || files.has(key));
    const done =
      cards.length ||
      last ||
      forms.length ||
      bots.length ||
      written.length ||
      quotes.length ||
      routines.size > 0 ||
      order.size > 0 ||
      holding.length > 0 ||
      edits.size > 0 ||
      lost.size > 0 ||
      keptFiles.length > 0
        ? store.set(
            item,
            JSON.stringify({
              ...(session && edited.size && { edited: Object.fromEntries(edited) }),
              ...(last && { last }),
              ...(routines.size && { routines: [...routines.values()] }),
              ...(cards.length && { cards }),
              // Every draft, oldest change first, as it gives way here: a chip alone, no words.
              drafts: Object.fromEntries([...kept].map(([key, [text]]) => [key, text])),
              ...(bots.length && { newBots: Object.fromEntries(bots) }),
              ...(written.length && { pages: Object.fromEntries(written.reverse()) }),
              ...(quotes.length && { quotes }),
              ...(forms.length && { firstBots: Object.fromEntries(forms) }),
              ...(apps.length && { apps: Object.fromEntries(apps) }),
              ...(keptAnswers.length > 0 ? { answers: Object.fromEntries(keptAnswers) } : {}),
              ...(chips.size > 0 ? { chips: Object.fromEntries(chips) } : {}),
              ...(tasks.size > 0 ? { taskKeys: Object.fromEntries(tasks) } : {}),
              ...(edits.size > 0 && {
                edits: [...edits.values()].map(({ key, edit }) => [
                  key,
                  edit.id,
                  edit.message,
                  edit.text,
                  edit.chip,
                  edit.taskKeys,
                  edit.app ?? null,
                  edit.files.map(fileRow),
                  edit.quotes,
                  edit.at,
                ]),
              }),
              // How many files went with them once the engine has those: until then the files are
              // kept with the draft (`files`), but for any that couldn't be. With none kept, they
              // are counted from the start; with some, the line about lost files is to come.
              held: holding.map((each) => {
                const waiting = each.id === null;
                const count = waiting && each.unkept < each.files ? 0 : each.files;
                const { key, text, chip, taskKeys, app } = each;
                const lost = each.lost || (waiting && each.unkept > 0);
                if (app) return [key, text, count, chip, taskKeys, lost, app];
                if (lost) return [key, text, count, chip, taskKeys, true];
                if (taskKeys.length) return [key, text, count, chip, taskKeys];
                if (chip) return [key, text, count, chip];
                return count ? [key, text, count] : [key, text];
              }),
              returned: [...returned],
              ...(keptNotices.length > 0 && {
                notices: Object.fromEntries(
                  keptNotices.map(([key, { title, reason, quiet }]) => [
                    key,
                    quiet ? [title, reason, true] : [title, reason],
                  ]),
                ),
              }),
              ...(lost.size > 0 ? { lost: [...lost] } : {}),
              ...(keptFiles.length > 0
                ? {
                    files: Object.fromEntries(
                      keptFiles.map(([key, list]) => [key, list.map(fileRow)]),
                    ),
                  }
                : {}),
            }),
          )
        : store.delete(item);
    const landed = (stored: boolean) => {
      writing = false;
      unsaved = !stored;
      // A later change, even typing, can be the first write to keep an incoming file.
      if (stored) storedFiles(keptFiles);
      for (const settle of settling) settle(stored);
      if (again) flush();
    };
    // A draft that can't be kept still lives while the app runs.
    void done.then(
      () => landed(true),
      () => landed(false),
    );
  };

  /**
   * A named draft changed: it is the newest, or, with no words and no chip, gone. Past
   * `MAX_DRAFTS` the oldest gives way, its words and its chip together.
   */
  const touch = (key: string) => {
    order.delete(key);
    if (drafts.has(key) || answers.has(key) || chips.has(key) || tasks.has(key)) order.add(key);
    else returned.delete(key);
    if (order.has(key)) edited.set(key, Date.now());
    else edited.delete(key);
    const gateway = gatewayOf(key);
    // A closed answer bar with no words is no draft: those give way only to each other.
    const empty = (each: string) =>
      !drafts.has(each) &&
      !chips.has(each) &&
      !tasks.has(each) &&
      !separate(each)?.others &&
      !answerOf(answers.get(each))?.aside;
    // Nor does a field that joins its bot's draft again (`mergeNew`): it would push out that draft.
    const scoped = [...order].filter(
      (each) => gatewayOf(each) === gateway && empty(each) === empty(key) && !fieldTask(each),
    );
    for (const oldest of scoped.slice(0, Math.max(0, scoped.length - MAX_DRAFTS))) {
      order.delete(oldest);
      edited.delete(oldest);
      drafts.delete(oldest);
      answers.delete(oldest);
      chips.delete(oldest);
      tasks.delete(oldest);
      returned.delete(oldest);
    }
  };

  const put = (
    key: string,
    text: string,
    question: DraftQuestion = null,
    app: string | null = null,
  ) => {
    if (key.startsWith(LOCAL)) {
      local.delete(key);
      if (text !== "") local.set(key, text);
      return;
    }
    const emptied = text ? null : answerOf(question);
    const kept = emptied
      ? parked(emptied)
      : !text && typeof question === "object" && question?.owner !== undefined
        ? { ...question, owner: undefined }
        : question;
    if (kept) answers.set(key, kept);
    else answers.delete(key);
    drafts.delete(key);
    if (text !== "" || (app && emptied?.aside)) drafts.set(key, { text, app });
    touch(key);
  };

  const get = (key: string) =>
    (key.startsWith(LOCAL) ? local.get(key) : drafts.get(key)?.text) ?? "";
  /** A named draft's chip. */
  const putChip = (key: string, chip: MenuRow | null) => {
    if (key.startsWith(LOCAL)) return;
    chips.delete(key);
    if (chip !== null) {
      const { kind, name, description, insert } = chip;
      chips.set(key, {
        kind,
        name,
        description,
        insert,
        ...(kind === "bot" && chip.botId && { botId: chip.botId }),
      });
    }
    touch(key);
  };
  /** A chip chosen or taken away here, which follows what an earlier launch kept. */
  const assignChip = (key: string, chip: MenuRow | null) => {
    if (!read) {
      earlyChips.set(key, chip);
      touchEarly(key);
    }
    putChip(key, chip);
  };
  const putTasks = (key: string, keys: readonly string[]) => {
    if (!named(key)) return;
    if (keys.length > 0) tasks.set(key, keys);
    else tasks.delete(key);
    touch(key);
  };
  const assignTasks = (key: string, keys: readonly string[]) => {
    if (!read) {
      earlyTasks.set(key, keys);
      touchEarly(key);
    }
    putTasks(key, keys);
  };
  /** At most `MAX_DRAFTS` of them, the oldest giving way. */
  const loseFiles = (key: string) => {
    lost.delete(key);
    lost.add(key);
    const scoped = [...lost].filter((each) => gatewayOf(each) === gatewayOf(key));
    for (const oldest of scoped.slice(0, Math.max(0, scoped.length - MAX_DRAFTS)))
      lost.delete(oldest);
  };
  /** A change made here, which follows what an earlier launch kept. */
  const assign = (key: string, text: string, question: DraftQuestion = null, app = appOf(key)) => {
    if (!read) {
      early.set(key, { text, question, app });
      touchEarly(key);
    }
    put(key, text, question, app);
  };

  const draftAt = (key: string): Draft => ({
    text: get(key),
    chip: chips.get(key) ?? null,
    question: answers.get(key) ?? null,
    app: appOf(key),
  });
  const restore = (key: string, sends: readonly Draft[]) => {
    const draft = combine([...sends, draftAt(key)]);
    assign(key, draft.text, draft.question, draft.app);
    assignChip(key, draft.chip);
  };

  let liveFiles: LiveFiles | undefined;
  const putFiles = (key: string, list: readonly KeptFile[]) => {
    if (!list.length) return files.delete(key);
    files.set(key, list);
    return true;
  };
  const hasNew = (key: string) =>
    order.has(key) ||
    local.has(key) ||
    liveFiles?.boxes.has(key) ||
    liveFiles?.picking(key) ||
    (!liveFiles?.restored && files.has(key));
  const moveField = (from: string, to: string, merge: boolean) => {
    if (!hasNew(from)) {
      // Its files went alone and are lost: only the line about them is left to join.
      if (!merge || !lost.delete(from)) return false;
      loseFiles(to);
      return true;
    }
    const words = merge
      ? [get(to), get(from)]
          .filter(
            (text) =>
              text && !(taskOf(to).startsWith("app:") && text === COMPOSER_WORDS.newAppStart),
          )
          .join("\n\n")
      : get(from);
    const links = merge
      ? [...new Set([...getTaskKeys(to), ...getTaskKeys(from)])]
      : getTaskKeys(from);
    const at = edited.get(from);
    const restored = returned.has(from);
    const missing = lost.delete(from);
    const notice = notices.get(from);
    assign(from, "");
    assignTasks(from, NO_TASKS);
    assign(to, words);
    assignTasks(to, links);
    if (merge && at !== undefined) edited.set(to, at);
    if (restored) returned.add(to);
    if (missing) loseFiles(to);
    if (notice && notices.delete(from)) notices.set(to, notice);
    // At launch the copies are still known only by name. Once restored, the box knows
    // which of them belong to a send already in progress.
    if (!liveFiles?.restored && files.has(from)) {
      files.set(to, [...(files.get(to) ?? []), ...files.get(from)!]);
      files.delete(from);
    }
    liveFiles?.move(from, to, putFiles);
    return true;
  };
  /** Each draft's files, without those of a send on its way. */
  const boxes = () => (liveFiles?.restored ? liveFiles.boxes : files);
  /** What a draft without words holds, in a few: its file's name, or how many files or quotes. */
  const without = (key: string) => {
    const [file, ...more] = (boxes().get(key) ?? []).filter((each) => !each.gone);
    if (file) return more.length > 0 ? `${more.length + 1} files` : file.name;
    const quotes = quotesAt({ gatewayId: gatewayOf(key), taskKey: taskOf(key) }).length;
    return quotes > 1 ? `${quotes} quotes` : quotes ? "Quote" : "";
  };
  onQuotes(() => {
    notify();
    keepQuotes();
  });
  let activeField: string | null = null;
  // A switch into a bot with a draft keeps the field separately, including across an
  // interruption. Only leaving New task combines the two, never sending or switching away.
  const mergeNew = (field: string) => {
    const task = fieldTask(field);
    return (
      task !== undefined &&
      field !== activeField &&
      moveField(field, `${gatewayOf(field)}|${task}`, true)
    );
  };
  const secretQuestion = (key: string, id: string) => {
    const current = state?.get();
    if (!current || current.connection.gatewayId !== gatewayOf(key)) return undefined;
    return current.transcripts[taskOf(key)]?.questions
      .find((card) => card.id === id)
      ?.questions.some((item) => item.secret);
  };
  // Earlier builds could keep a secret answer with just its question id.
  const protectAnswers = () => {
    let changed = false;
    for (const [key, saved] of answers) {
      const to = answerOf(saved);
      if (!to || to.secret || !get(key) || !secretQuestion(key, to.answer)) continue;
      answers.set(key, { ...to, secret: true });
      changed = true;
    }
    return changed;
  };

  const load = () =>
    store.get(item).then((value) => {
      const kept = parse(forgotten ? null : value);
      // Someone may have started typing before storage answered. Only Delete drops the older draft.
      const keptChips = new Map(kept.chips);
      const keptTasks = new Map(kept.taskKeys);
      for (const [key, text, question] of kept.drafts) {
        const app = kept.apps?.[key];
        if (!earlyOrder.has(key) || dropped.has(key)) continue;
        const typed = early.get(key);
        const prefill =
          taskOf(key).startsWith("app:") && typed?.text === COMPOSER_WORDS.newAppStart;
        const chip = keptChips.get(key) ?? null;
        if (
          text ||
          chip ||
          (typeof question === "object" && question?.others) ||
          answerOf(question)?.aside
        ) {
          const both = combine([
            { text, chip, question, app: words(app) ? app : null },
            {
              text: prefill ? "" : (typed?.text ?? ""),
              chip: earlyChips.get(key) ?? null,
              question: typed?.question ?? null,
              app: typed?.app ?? null,
            },
          ]);
          early.set(key, both);
          earlyChips.set(key, both.chip);
        }
        earlyTasks.set(key, [
          ...new Set([...(keptTasks.get(key) ?? []), ...(earlyTasks.get(key) ?? [])]),
        ]);
      }
      // The chips first, then every draft in the order kept, before the bound applies: a chip
      // alone keeps its place. One kept with no place, by an earlier version, follows them.
      for (const [key, chip] of kept.chips) if (!earlyChips.has(key)) chips.set(key, chip);
      for (const [key, keys] of kept.taskKeys) if (!earlyTasks.has(key)) tasks.set(key, keys);
      for (const [key, rows] of Object.entries(kept.newBots ?? {}).slice(-MAX_DRAFTS)) {
        if (!named(key) || dropped.has(key) || !Array.isArray(rows)) continue;
        const forms = rows.slice(0, MAX_DRAFTS + 1).flatMap((row: unknown) => {
          if (!record(row)) return [];
          const { v1, draft } = row as KeptNewBot;
          if (!words(v1) || v1 !== formDigest({ key, draft })) return [];
          return [{ draft, v1 }];
        });
        if (forms.length) newBots.set(key, [...(newBots.get(key) ?? []), ...forms]);
      }
      for (const [key, value] of Object.entries(kept.firstBots ?? {})) {
        const form = firstBotOf(value);
        if (form && named(key) && !dropped.has(key) && !firstBots.has(key))
          firstBots.set(key, form);
      }
      for (const [key, value] of Object.entries(kept.pages ?? {})) {
        if (!record(value) || !record(value.page) || dropped.has(key) || pages.has(key)) continue;
        const { page, v1 } = value;
        if (words(v1) && v1 === formDigest({ key, page })) pages.set(key, { page });
      }
      for (const row of kept.quotes ?? []) {
        quoted.add(row.gatewayId);
        putBackQuotes(row);
      }
      last ??= kept.last;
      for (const [key, text, question] of kept.drafts) {
        const app = kept.apps?.[key];
        put(key, text, question, words(app) ? app : null);
        const at = kept.edited?.[key];
        if (order.has(key)) edited.set(key, typeof at === "number" && Number.isFinite(at) ? at : 0);
      }
      for (const [key] of kept.chips) if (chips.has(key) && !order.has(key)) touch(key);
      for (const key of kept.lost) loseFiles(key);
      storedFiles(kept.files);
      for (const [key, list] of kept.files) if (!dropped.has(key)) files.set(key, list);
      const stands = (key: string) => order.has(key) || files.has(key);
      for (const key of kept.returned) if (stands(key)) returned.add(key);
      for (const [key, notice] of kept.notices)
        if (stands(key) && !earlyOrder.has(key) && !earlyNotices.has(key)) notices.set(key, notice);
      earlyNotices.clear();
      // An Edit kept by an earlier launch lost its answer with it.
      for (const [key, edit] of kept.edits)
        if (!dropped.has(key) && !edits.has(edit.id)) edits.set(edit.id, { key, edit, lost: true });
      // What was changed here before this read is the newest, words and chips alike, also where
      // what was kept pushed it out. A draft emptied ends its line about lost files, as after.
      for (const key of earlyOrder) {
        const draft = early.get(key);
        if (draft) {
          put(key, draft.text, draft.question, draft.app);
          if (draft.text === "") lost.delete(key);
        }
        if (earlyChips.has(key)) putChip(key, earlyChips.get(key) ?? null);
        const keys = earlyTasks.get(key);
        if (keys) putTasks(key, keys);
      }
      const newest = [...routines.values()];
      routines.clear();
      for (const row of kept.routines) {
        const key = routineKey(row);
        if (!earlyRoutines.has(key)) routines.set(key, row);
      }
      for (const row of newest) keepRoutine(row);
      earlyRoutines.clear();
      if (pruneRoutines()) again = true;
      earlyOrder.clear();
      earlyChips.clear();
      earlyTasks.clear();
      questions.restore(kept.cards.filter(([place]) => !dropped.has(place)));
      dropped.clear();
      read = true;
      // Sent before iOS ended the app and not known to have gone: back ahead of the draft, in
      // the order they were sent, the first with its chip (`returnedDraft`), and their files
      // said to be gone.
      const back = new Map<string, Array<Draft & { taskKeys: string[] }>>();
      // Each one, the same words sent twice included: equal words aren't the same send.
      for (const [key, text, count, chip, taskKeys, line, app] of kept.held) {
        if (count > 0 || line) loseFiles(key);
        if (text !== "" || chip || taskKeys.length > 0)
          back.set(key, [...(back.get(key) ?? []), { text, chip, taskKeys, app, question: null }]);
        // Files alone, which the engine didn't have yet, are back in their box.
        else if (count === 0 && files.has(key)) returned.add(key);
      }
      for (const [key, sends] of back) {
        restore(key, sends);
        putTasks(key, [
          ...new Set([...sends.flatMap((each) => each.taskKeys), ...getTaskKeys(key)]),
        ]);
        returned.add(key);
      }
      // The app may have ended with the bot strip still open.
      const fields = [...order, ...files.keys(), ...(liveFiles?.boxes.keys() ?? []), ...lost];
      for (const key of new Set(fields)) if (mergeNew(key)) again = true;
      early.clear();
      if (protectAnswers() || again || kept.held.length > 0) void write();
      notify();
    });
  let reading: Promise<void> | null = null;
  const reload = () => {
    if (read) {
      if (unsaved) void write();
      return Promise.resolve();
    }
    return (reading ??= load().finally(() => {
      reading = null;
    }));
  };
  const ready = reload().catch(() => {
    readFailed = true;
    notify();
  });
  questions.subscribe(() => void write());

  const bringBack = (
    each: Pick<Holding, "text" | "chip" | "taskKeys" | "drafted"> & { app?: string | null },
    key: string,
  ) => {
    restore(key, [{ text: each.text, chip: each.chip, question: null, app: each.app ?? null }]);
    if (each.taskKeys.length === 0) return;
    const rank = (task: string) => {
      const at = each.drafted.indexOf(task);
      return at === -1 ? each.drafted.length : at;
    };
    assignTasks(
      key,
      [...new Set([...each.taskKeys, ...getTaskKeys(key)])].sort((a, b) => rank(a) - rank(b)),
    );
  };

  /** Who the gateway is, and what became of each send. */
  const follow = () => {
    const { connection, transcripts, creations } = state!.get();
    for (const transcript of Object.values(transcripts))
      if (transcript && !loadedFrom.has(transcript.items))
        loadedFrom.set(transcript.items, connection.gatewayId);
    if (connection.gatewayId !== null)
      confirmed = {
        target: connection.target,
        gatewayId: connection.gatewayId,
        gatewayUrl: connection.gatewayUrl,
      };
    let changed = protectAnswers();
    if (pruneRoutines()) changed = true;
    // Drafts of a connection that has since named its gateway go to that gateway; those of a
    // connection since replaced go with it.
    const mine = `${LOCAL}${connection.target}|`;
    for (const [key, text] of [...local]) {
      if (key.startsWith(mine) && connection.gatewayId === null) continue;
      local.delete(key);
      changed = true;
      if (!key.startsWith(mine)) continue;
      const named = draftKey(connection, taskOf(key));
      const saved = draftAt(named);
      const draft = combine([saved, { text, chip: null, question: null, app: saved.app }], saved);
      assign(named, draft.text, draft.question, draft.app);
      assignChip(named, draft.chip);
    }
    for (const each of held) {
      if (!each.key.startsWith(mine) || connection.gatewayId === null) continue;
      each.key = draftKey(connection, taskOf(each.key));
      changed = true;
    }
    const before = held.length;
    let moved = false;
    const refused: Holding[] = [];
    held = held.filter((each) => {
      const sameGateway = each.key.startsWith(mine) || gatewayOf(each.key) === connection.gatewayId;
      // A known creation can be refused when the same address reconnects to a different
      // gateway. Match that result by its id, never by another gateway's text or task key.
      if (!sameGateway && each.target !== connection.target) return true;
      if (sameGateway && each.id === null && each.bot !== null) {
        // A new task's first message: the creation core made of it, by core's own match.
        each.id =
          creations.find((c) => c.botId === each.bot && c.text === each.body && c.label === null)
            ?.id ?? null;
      }
      if (each.id === null) return true;
      const creation = creations.find((c) => c.id === each.id);
      each.recorded = !!creation;
      if (each.backIfRefused && creation?.status === "failed") {
        refused.push(each);
        return false;
      }
      if (!sameGateway) return true;
      if (each.task === null) {
        if (creation && creation.status !== "created") return true;
        // Created: its first message, under the creation's id, is in the new task's outbox.
        each.task =
          creation?.key ??
          Object.keys(transcripts).find((key) =>
            transcripts[key]!.outbox.some((m) => m.id === each.id),
          ) ??
          null;
        if (each.task === null) return false;
        each.key = `${gatewayOf(each.key)}|${each.task}`;
        moved = true;
      }
      const transcript = transcripts[each.task];
      const message = transcript?.outbox.find((m) => m.id === each.id);
      if (message) return !["sent", "unconfirmed", "cancelled"].includes(message.status);
      // Gone from the outbox: history holds it, or it was taken away here, but only where that
      // task's history is loaded from the gateway the words were written for.
      return !(
        transcript?.status === "ready" && loadedFrom.get(transcript.items) === gatewayOf(each.key)
      );
    });
    for (const each of refused) {
      each.cameBack = true;
      if (each.lost) loseFiles(each.key);
      bringBack(each, each.key);
    }
    if (refused.length > 0) changed = true;
    if (changed || moved || held.length !== before) void write();
    if (changed) notify();
  };

  if (state) {
    state.subscribe(follow);
    follow();
  }

  return {
    routine(place) {
      const exact = routines.get(routineKey(place));
      if (exact || place.id !== null || place.from) return exact?.form;
      // Make Routine starts from a particular message. New routine can also resume it.
      return [...routines.values()].findLast(
        (row) =>
          row.id === null &&
          row.gatewayId === place.gatewayId &&
          row.pairingId === place.pairingId &&
          row.botId === place.botId,
      )?.form;
    },
    setRoutine(place, form) {
      if (forgotten || handedOver || !place.gatewayId) return;
      const key = routineKey(place);
      if (!read) earlyRoutines.add(key);
      const removed = routines.delete(key);
      if (form) {
        const { gatewayId, pairingId, botId, id, from } = place;
        const row = { gatewayId, pairingId, botId, id, from, form };
        const v1 = formDigest(row);
        if (v1) keepRoutine({ ...row, v1 });
      } else if (!removed && read) return;
      void write();
    },
    questions,
    get,
    append: (key, text, from) => {
      if (forgotten || handedOver) return;
      if (from) assign(from, "");
      const answering = answerOf(answers.get(key));
      if (answering) assign(key, get(key), { ...answering, aside: lines(answering.aside, text) });
      else assign(key, lines(get(key), text), separate(key));
      void write();
      notify();
    },
    // The app and links belong to the message waiting behind the answer.
    app: (key) => (answerOf(answers.get(key)) ? null : appOf(key)),
    revision: () => revision,
    list: (engineId) => {
      const rows = new Map<string, DraftPreview>();
      const quoted = quotePlaces().map((place) => `${place.gatewayId}|${place.taskKey}`);
      for (const key of new Set([...order, ...boxes().keys(), ...quoted])) {
        if (gatewayOf(key) !== engineId || fieldTask(key)) continue;
        // An older draft may be private until its question arrives.
        const to = answerOf(answers.get(key));
        const text =
          to && get(key) && (to.secret || secretQuestion(key, to.answer) !== false)
            ? COMPOSER_WORDS.unsentAnswer
            : withChip(chips.get(key) ?? null, get(key)).trim() || without(key);
        if (text || getTaskKeys(key).length) {
          const chosen = (files.get(key) ?? []).map((file) => file.at);
          rows.set(taskOf(key), { text, at: Math.max(edited.get(key) ?? 0, ...chosen) });
        }
      }
      return rows;
    },
    async unsent() {
      await reload().catch(() => {});
      if (!read && !forgotten) return null;
      const keys = [
        ...[...order].filter((key) => get(key).trim() || answerOf(answers.get(key))?.aside),
        ...[...files].flatMap(([key, list]) => (list.length ? [key] : [])),
        ...held.map(({ key }) => key),
        ...[...edits.values()].map(({ key }) => key),
        ...questions.kept().map(([place]) => place),
        ...quoteRows().map((row) => `${row.gatewayId}|${row.taskKey}`),
      ];
      return {
        chats: new Set(keys.map((key) => fieldTask(key) ?? taskOf(key))).size,
        unsaved: routines.size + newBots.size + firstBots.size + pages.size > 0,
      };
    },
    lastBot: (engineId) => (last?.engineId === engineId ? last.botId : null),
    started: (engineId, botId) => {
      last = { engineId, botId };
      void write();
      notify();
    },
    moveNew: (from, to) => {
      if (from === to || gatewayOf(from) !== gatewayOf(to)) return taskOf(from);
      // Before storage answers, the same bot may still have an earlier field to restore.
      const field = hasNew(to) || !read ? to.replace("|", `|field:${randomId()}:`) : to;
      activeField = field;
      if (moveField(from, field, false)) {
        void write();
        notify();
      }
      return taskOf(field);
    },
    closeNew: (key) => {
      if (key === activeField) activeField = null;
      if (!read || !mergeNew(key)) return;
      void write();
      notify();
    },
    hasOtherAnswers: (key) => !!separate(key)?.others,
    switchAnswer(key, cards, target, close) {
      const saved = separate(key);
      const current = answerOf(answers.get(key));
      const text = get(key);
      if (current?.secret || (target && current?.answer === target && text)) return;
      const others = { ...saved?.others };
      let aside = current ? (current.aside ?? "") : text;
      let owner = saved?.owner;
      if (target && target === owner && aside) {
        others[target] = typedDraft(aside);
        aside = "";
        owner = undefined;
      }
      const putAside = (words: string, from: string | null | undefined) => {
        owner = aside && owner !== from ? null : from;
        aside = [aside, words].filter(Boolean).join("\n");
      };
      if (current && text) {
        if (target) others[current.answer] = typedDraft(text);
        else putAside(text, current.answer);
      }
      let ended: string | undefined;
      for (const [id, draft] of Object.entries(others)) {
        const card = cards.find((card) => card.id === id);
        const secret = card?.questions.some((item) => item.secret);
        if (!secret && card?.status === "pending") continue;
        if (!secret) putAside(draft.own, id);
        ended = id;
        delete others[id];
      }
      const kept = target ? draftOf(others, target).own : "";
      if (!close && !text && !ended && !kept && (!aside || target === current?.answer)) return;
      if (target) delete others[target];
      const next: Saved = Object.keys(others).length ? { others } : {};
      if (target) {
        assign(key, kept, {
          ...next,
          answer: target,
          ...(aside && { aside, owner }),
          ...(current?.chooseBot && { chooseBot: true }),
        });
      } else {
        const separateFor = close ?? ended ?? owner ?? (owner === null ? current?.answer : null);
        assign(
          key,
          aside,
          separateFor || next.others
            ? { ...next, separateFor: separateFor ?? null, owner: aside ? owner : undefined }
            : null,
        );
        if (current?.chooseBot && aside) assignChip(key, CHOOSE_BOT);
      }
      void write();
      notify();
    },
    questionId: (key) => (get(key) ? (answerOf(answers.get(key))?.answer ?? null) : null),
    separateFor: (key) => {
      const saved = separate(key);
      return saved && "separateFor" in saved ? saved.separateFor : null;
    },
    secret: (key) => answerOf(answers.get(key))?.secret === true,
    aside: (key) => answerOf(answers.get(key))?.aside ?? "",
    appendMessage: async (key, line) => {
      await ready;
      const question = answers.get(key);
      const answering = answerOf(question);
      const text = answering ? (answering.aside ?? "") : get(key);
      if (text.split(/\r?\n/).includes(line)) return;
      const next = text ? text + "\n" + line : line;
      if (answering) assign(key, get(key), { ...answering, aside: next });
      else assign(key, next, question);
      void write();
      notify();
    },
    setAside: (key) =>
      answerOf(answers.get(key)) !== null &&
      (get(key) !== "" || !(tasks.has(key) || files.has(key))),
    // Left out, the question keeps a closed preview, and an answer that is a secret or holds
    // words set aside: neither goes into a message unasked.
    set: (key, text, chip, taskKeys, question = separate(key), app = appOf(key)) => {
      // The same question's answer keeps its secret mark and the words it set aside.
      const was = answerOf(answers.get(key));
      const now = answerOf(question);
      if (was && now?.answer === was.answer && typeof answers.get(key) === "object")
        question = { ...was, ...now };
      if (was?.chooseBot && text && !now) chip = CHOOSE_BOT;
      const saved = separate(key);
      if (now && saved?.others && !was) question = { ...now, others: saved.others };
      if (
        get(key) === text &&
        appOf(key) === app &&
        (answers.get(key) ?? null) === question &&
        read &&
        chip === undefined &&
        taskKeys === undefined
      )
        return;
      notices.delete(key);
      // Emptied: the line about files that weren't kept goes with the words it was about, also for
      // a send of this draft that is refused later.
      if (text === "") {
        lost.delete(key);
        for (const each of [...held, ...open]) if (each.key === key) each.lost = false;
      }
      assign(key, text, question, app);
      if (chip !== undefined) assignChip(key, chip);
      if (taskKeys !== undefined) assignTasks(key, taskKeys);
      if (!key.startsWith(LOCAL)) void write();
      notify();
    },
    newBots: (key) => newBots.get(key)?.map((row) => row.draft),
    setNewBots: (key, forms, redact) => {
      if (forgotten || handedOver) return Promise.resolve(false);
      const before = newBots.get(key);
      const store = named(key);
      // Only cards give way to newer cards, including ones refused and now ordinary drafts.
      let cards = 0;
      const rows = forms
        .filter((form) => form.suggested === undefined || ++cards <= MAX_DRAFTS)
        .map(
          (draft) =>
            before?.find((row) => row.draft === draft) ?? {
              draft,
              v1: store ? formDigest({ key, draft }, redact) : null,
            },
        );
      newBots.delete(key);
      if (rows.length) newBots.set(key, rows);
      if (newBots.size > MAX_DRAFTS) newBots.delete(newBots.keys().next().value!);
      notify();
      // A failed read leaves the old drafts alone and this sheet usable in memory.
      if (store && !read) again = true;
      if (!store || !read) return Promise.resolve(false);
      const current = rows.find(({ draft }) => !draft.parked);
      return write().then((saved) => saved && current?.v1 !== null);
    },
    firstBot: (key) => (read || readFailed ? (firstBots.get(key) ?? null) : undefined),
    setFirstBot: (key, form, redact) => {
      if (forgotten || handedOver || !named(key)) return;
      if (form) firstBots.set(key, { ...form, secret: redact(form.name) !== form.name });
      else {
        firstBots.delete(key);
        if (!read) dropped.add(key);
      }
      if (read) void write();
      else again = true;
      notify();
    },
    commenting: (chat, quote) => {
      comment =
        chat && quote
          ? { ...chat, session: undefined, quotes: [{ ...quote, id: `quote-${randomId()}` }] }
          : null;
      keepQuotes();
    },
    page: <T extends object>(key: string) => (pages.get(key)?.page as T | undefined) ?? null,
    setPage: (key, page, redact) => {
      if (forgotten || handedOver || pages.get(key)?.page === page) return;
      pages.delete(key);
      if (page) {
        pages.set(key, { page, redact });
        if (pages.size > MAX_DRAFTS) pages.delete(pages.keys().next().value!);
      } else if (!read) dropped.add(key);
      void write();
    },
    chip: (key) => chips.get(key) ?? null,
    taskKeys: (key) => (get(key) && answerOf(answers.get(key)) ? NO_TASKS : getTaskKeys(key)),
    removeTask: (key, task) => {
      if (!getTaskKeys(key).includes(task)) return;
      notices.delete(key);
      assignTasks(
        key,
        getTaskKeys(key).filter((each) => each !== task),
      );
      void write();
      notify();
    },
    setChip: (key, chip) => {
      if (key.startsWith(LOCAL) || (chip === null && !chips.has(key))) return;
      notices.delete(key);
      assignChip(key, chip);
      void write();
      notify();
    },
    place: (connection, task) => {
      const shown =
        connection.gatewayId ??
        (confirmed?.target === connection.target &&
        confirmed.gatewayUrl === (connection.gatewayUrl ?? null)
          ? confirmed.gatewayId
          : null);
      return { key: draftKey({ gatewayId: shown, target: connection.target }, task) };
    },
    returned: (key) => returned.has(key),
    pressed: (id) => {
      const each = held.find((one) => one.id === id);
      if (!each) return null;
      return {
        words: each.text,
        chip: each.chip,
        quote: each.quote,
        ...(each.taskKeys.length > 0 ? { taskKeys: each.taskKeys } : {}),
      };
    },
    lostFiles: (key) => lost.has(key),
    notice: (key) => notices.get(key) ?? null,
    setNotice: (key, notice) => {
      if (!read) earlyNotices.add(key);
      if (notice) notices.set(key, notice);
      else if (!notices.delete(key)) return;
      if (named(key)) void write();
      notify();
    },
    files: () => (read ? files : null),
    storedFile: (copy) => storedCopies.has(copy),
    whenStored: (copy, release) => {
      incoming.set(copy, release);
    },
    bindFiles: (live) => {
      liveFiles = live;
    },
    setFiles: (key, list) => {
      if (!named(key) || !putFiles(key, list)) return;
      if (list.length === 0 && !order.has(key)) returned.delete(key);
      void write();
      // A draft of files alone has its row by them.
      notify();
    },
    hold: (key, text, bot, count = 0, chip = null, quote = null, app = appOf(key)) => {
      const each: Holding = {
        app,
        key,
        target: state?.get().connection.target ?? null,
        text,
        body: bodyOf(chip, text),
        taskKeys: NO_TASKS,
        drafted: NO_TASKS,
        chip,
        bot: bot ?? null,
        id: null,
        task: null,
        recorded: false,
        files: count,
        // Still in the box: they leave it after the words (`attached.send`).
        unkept: count && (liveFiles?.boxes.get(key) ?? []).filter((file) => file.unkept).length,
        lost: lost.delete(key),
        ended: false,
        quote,
        backIfRefused: false,
        cameBack: false,
      };
      held.push(each);
      open.add(each);
      notices.delete(key);
      // The draft goes in the same store change, its chip too: no write keeps the words twice.
      assign(key, "", separate(key));
      assignChip(key, null);
      void write();
      notify();
      return {
        linked: (keys, body) => {
          if (each.ended || keys.length === 0) return;
          each.taskKeys = keys;
          each.drafted = getTaskKeys(key);
          each.body = body;
          assignTasks(
            key,
            getTaskKeys(key).filter((task) => !keys.includes(task)),
          );
          void write();
          notify();
        },
        sent: (task, id) => {
          open.delete(each);
          // A queued message also gets an engine ID. Keep it until it leaves the outbox.
          // An accepted send may have no transcript left if the chat already closed.
          const current = state?.get();
          if (
            current?.connection.engine &&
            !current.transcripts[task]?.outbox.some((m) => m.id === id)
          ) {
            held = held.filter((other) => other !== each);
            void write();
            return;
          }
          each.task = task;
          each.id = id;
          // The engine has its files now: no longer kept with the draft, they are counted.
          if (each.files > 0) void write();
        },
        went: () => {
          open.delete(each);
          held = held.filter((other) => other !== each);
          void write();
        },
        release: () => {
          open.delete(each);
          if (each.lost && held.includes(each)) loseFiles(key);
          held = held.filter((other) => other !== each);
          void write();
        },
        back: () => {
          open.delete(each);
          // Refused for certain, they came back as core said so (`backIfRefused`): not twice.
          if (each.cameBack || each.ended) return key;
          if (each.lost) loseFiles(key);
          held = held.filter((other) => other !== each);
          bringBack(each, key);
          const joined = read && mergeNew(key);
          void write();
          notify();
          return joined ? `${gatewayOf(key)}|${fieldTask(key)}` : key;
        },
        backIfRefused: () => {
          each.backIfRefused = true;
        },
        tracked: () => (each.recorded && held.includes(each)) || each.ended,
      };
    },
    keepEdit: (key, edit) => {
      const before = edits.get(edit.id);
      edits.set(edit.id, { key, edit, lost: false });
      return write((stored) => {
        // Over meanwhile, as with its chat deleted: nothing to go back to.
        if (stored || edits.get(edit.id)?.edit !== edit) return;
        if (before) edits.set(edit.id, before);
        else edits.delete(edit.id);
        // What else that write held is written without it.
        again = true;
      });
    },
    editLost: (id) => {
      const each = edits.get(id);
      if (!each) return;
      each.lost = true;
      notify();
    },
    lostEdits: (key) =>
      [...edits.values()]
        .flatMap((each) => (each.lost && each.key === key ? [each.edit] : []))
        .sort((a, b) => (b.at ?? 0) - (a.at ?? 0)),
    editEnded: (id, back = false) => {
      const each = edits.get(id);
      if (!each) return null;
      edits.delete(id);
      if (back) {
        // Its row may still be in the chat: held too, a launch would bring the words back twice.
        held = held.filter((other) => other.id !== each.edit.message);
        bringBack({ ...each.edit, drafted: NO_TASKS }, each.key);
        if (each.edit.files.length > 0)
          files.set(each.key, [...each.edit.files, ...(files.get(each.key) ?? [])]);
      }
      void write();
      notify();
      return each.edit;
    },
    drop: (key) => {
      if (!read) dropped.add(key);
      questions.drop(key);
      firstBots.delete(key);
      newBots.delete(key);
      assign(key, "");
      assignChip(key, null);
      assignTasks(key, NO_TASKS);
      lost.delete(key);
      notices.delete(key);
      files.delete(key);
      for (const [id, each] of edits) if (each.key === key) edits.delete(id);
      for (const each of [...held, ...open]) if (each.key === key) each.ended = true;
      held = held.filter((each) => each.key !== key);
      notify();
      return write().then((stored) => {
        if (!stored) throw new Error("The draft could not be removed from this iPhone.");
      });
    },
    forgetGateway: async (gatewayId) => {
      await reload();
      for (const [key, row] of routines) if (row.gatewayId === gatewayId) routines.delete(key);
      questions.forgetGateway(gatewayId);
      forgetQuotes(gatewayId);
      if (last?.engineId === gatewayId) last = undefined;
      if (confirmed?.gatewayId === gatewayId) confirmed = null;
      for (const keys of [
        drafts,
        answers,
        chips,
        tasks,
        firstBots,
        pages,
        newBots,
        returned,
        notices,
        lost,
        order,
        edited,
        files,
      ]) {
        for (const key of keys.keys()) if (gatewayOf(key) === gatewayId) keys.delete(key);
      }
      for (const [id, each] of edits) if (gatewayOf(each.key) === gatewayId) edits.delete(id);
      for (const each of [...held, ...open])
        if (gatewayOf(each.key) === gatewayId) each.ended = true;
      held = held.filter((each) => !each.ended);
      notify();
      if (!(await write())) throw new Error("The drafts could not be deleted from this iPhone.");
    },
    async saveBeforePairing() {
      if (!read) await reload();
      if ((writing || unsaved) && !(await write()))
        throw new Error("The drafts could not be saved.");
    },
    async handOver() {
      const last = writing ? write() : null;
      handedOver = true;
      await last;
    },
    forget: () => {
      forgotten = true;
      routines.clear();
      confirmed = null;
      questions.forget();
      quoted.forEach(forgetQuotes);
      drafts.clear();
      answers.clear();
      local.clear();
      returned.clear();
      notices.clear();
      earlyNotices.clear();
      lost.clear();
      early.clear();
      earlyOrder.clear();
      firstBots.clear();
      pages.clear();
      newBots.clear();
      chips.clear();
      earlyChips.clear();
      tasks.clear();
      earlyTasks.clear();
      files.clear();
      edits.clear();
      order.clear();
      edited.clear();
      last = undefined;
      for (const each of [...held, ...open]) each.ended = true;
      held = [];
      notify();
      return write().then((stored) => {
        if (!stored) throw new Error("The drafts could not be deleted from this iPhone.");
      });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ready,
    loaded: () => read,
    reload,
  };
}
