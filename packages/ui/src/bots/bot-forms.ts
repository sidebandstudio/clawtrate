// The forms for a new bot, New bot's and first setup's, each kept whole under an id of its own from
// when something is first typed or chosen in it until its bot is made (#4124, #6638): in the browser's
// storage, for the engine it is for. A form is found, changed and ended by that id alone, never by
// what it says, since two bots can be asked the same. Create marks its form (`create`), and the form
// stands until the engine says what became of that Create: its bot was made, and the request goes to
// that bot under an id made from the form's, or none was, and the form is New bot's again as it was.
// No yes to free models is kept with it: the engine is asked again before each Create.
import { randomId, sha256Hex, utf8Bytes } from "@clawtrate/core";
import {
  draftKeys,
  keepWords,
  keptDraft,
  keptWords,
  letGoTyped,
  readDraft,
  unkeptDrafts,
} from "../kept-drafts.ts";
import type { PictureDraft } from "./AvatarPicker.tsx";
import { wroteOther, type JobDrafts } from "./job-ideas.ts";
import { FIRST_BOT_NAME } from "./words.ts";

/** What a Create that isn't known to have ended is asked for by, and the request as it was pressed. */
export type FormCreate = { id: string; provider: string; request: string };
export type PickedModel = {
  provider: string;
  model: string;
  effort: string | null;
  /** One no list names, typed by hand. */
  typed?: boolean;
};
export type BotForm = {
  id: string;
  name: string;
  typedName?: boolean;
  job: string;
  request: string;
  permissions?: "full" | "ask";
  jobs?: JobDrafts;
  picture?: PictureDraft;
  starters?: readonly string[];
  account?: string;
  /** New bot suggested that account: the person chose neither it nor a model on it. */
  preset?: true;
  /** The subscription first setup showed beside what was typed, with none chosen. */
  start?: string;
  /** What `account`, or the one it showed before that went, was called. */
  named?: string;
  model?: string;
  effort?: string | null;
  picked?: PickedModel;
  /** First setup's named choice only. The engine still decides whether free models are enabled. */
  firstOpenCodeModel?: string;
  firstOpenCodeEffort?: string;
  create?: FormCreate;
  /** The id its request goes under, once that isn't the one made from the form's (`resentForm`). */
  send?: string;
  /** When it was last written: New bot opens with the latest. */
  at: number;
};
/** A form as a screen holds it: what isn't a form's own is left out. */
export type FormDraft = { id: string } & Record<string, unknown>;

const MARK = "|new-bot|";
const keyOf = (on: string, id: string) => `engine:${on}${MARK}${id}`;
/** Where earlier builds kept one form for an engine, with no id. */
const LEGACY = (on: string) => `engine:${on}|new-bot`;
/** Those this window has open, put by or on their way: it finishes them itself. */
const mine = new Map<string, string>();
/** A dialog can still hold the id it opened with after the two windows went separate ways. */
const separate = new Map<string, string>();
const stored = (key: string) => keptDraft(`kept/${key}`);

/** Lets the lock of a form's Create go. */
const locked = new Map<string, () => void>();
const lockOf = (id: string) => `clawtrate.creating.${id}`;
/** What another window of the app sees, and what ends with the window that holds it. */
const locks = (): LockManager | undefined => globalThis.navigator?.locks;

/**
 * Before an edit or Create, compare the browser's copy with the one this window read or wrote.
 * A change elsewhere gets to keep its id. A Create already on its way always keeps its own.
 */
export function formToWrite(on: string, opened: string): string {
  const original = keyOf(on, opened);
  const id = separate.get(original) ?? opened;
  const key = keyOf(on, id);
  const seen = mine.get(key);
  if (seen === undefined || locked.has(id) || stored(key) === seen) return id;
  mine.set(key, "");
  const next = randomId();
  separate.set(original, next);
  return next;
}

const text = (value: unknown): value is string => typeof value === "string";
const given = (value: unknown): value is string => text(value) && value !== "";
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const pickedOf = (value: unknown): PickedModel | undefined =>
  object(value) && given(value.provider) && given(value.model)
    ? {
        ...{ provider: value.provider, model: value.model },
        effort: text(value.effort) ? value.effort : null,
        ...(value.typed === true && { typed: true }),
      }
    : undefined;
const pictureOf = (value: unknown): PictureDraft | undefined =>
  object(value) &&
  object(value.choice) &&
  text(value.choice.family) &&
  (value.upload === null || (text(value.upload) && value.upload.startsWith("data:image/")))
    ? (value as PictureDraft)
    : undefined;
const jobsOf = (value: unknown): JobDrafts | undefined =>
  object(value) &&
  text(value.selected) &&
  object(value.saved) &&
  Object.values(value.saved).every(text)
    ? (value as JobDrafts)
    : undefined;

/** The form in `value`, each part only as this app writes it. */
function formIn(value: Record<string, unknown>, id: string): Omit<BotForm, "at"> {
  const { name, job, request, permissions, account, start, named, model, effort } = value;
  const { starters } = value;
  const [picked, picture, jobs] = [
    pickedOf(value.picked),
    pictureOf(value.picture),
    jobsOf(value.jobs),
  ];
  return {
    id,
    // New bot can have the same name typed in it as first setup suggests.
    name: text(name) && (name !== FIRST_BOT_NAME || value.typedName === true) ? name : "",
    ...(name === FIRST_BOT_NAME && value.typedName === true && { typedName: true }),
    job: text(job) ? job : "",
    request: text(request) ? request : "",
    ...((permissions === "ask" || permissions === "full") && { permissions }),
    ...(jobs && { jobs }),
    ...(picture && { picture }),
    ...(Array.isArray(starters) && starters.length > 0 && starters.every(text) && { starters }),
    ...(given(account) && { account }),
    ...(given(account) && value.preset === true && { preset: true as const }),
    ...(given(start) && { start }),
    ...(given(named) && { named }),
    ...(given(model) && { model }),
    ...(given(model) && (text(effort) || effort === null) && { effort }),
    ...(picked && { picked }),
    ...(given(value.firstOpenCodeModel) && {
      firstOpenCodeModel: value.firstOpenCodeModel,
      ...(given(value.firstOpenCodeEffort) && { firstOpenCodeEffort: value.firstOpenCodeEffort }),
    }),
  };
}

function readAt(key: string, raw?: string): BotForm | null {
  try {
    const kept: unknown = JSON.parse(keptWords(key, raw));
    if (!object(kept) || !given(kept.id)) return null;
    const { create, send, at } = kept;
    return {
      ...formIn(kept, kept.id),
      ...(object(create) &&
        given(create.id) &&
        given(create.provider) && {
          create: {
            ...{ id: create.id, provider: create.provider },
            request: text(create.request) ? create.request : "",
          },
        }),
      ...(given(send) && { send }),
      at: typeof at === "number" ? at : 0,
    };
  } catch {
    return null;
  }
}
function write(on: string, form: BotForm): void {
  const key = keyOf(on, form.id);
  keepWords(key, JSON.stringify(form));
  if (mine.has(key)) mine.set(key, stored(key));
}

/**
 * Something of the person's: words, also of a job the field doesn't show now, or a choice: to be asked
 * first, of a subscription or a model, of starters. Never what was only suggested.
 */
const worth = (form: Omit<BotForm, "at">) =>
  form.permissions === "ask" ||
  form.firstOpenCodeModel !== undefined ||
  form.picked !== undefined ||
  (form.account !== undefined && form.preset !== true) ||
  form.starters !== undefined ||
  (form.jobs !== undefined && wroteOther(form.jobs)) ||
  [form.name, form.job, form.request].some((words) => words.trim() !== "");

/** Whether nothing of the person's is in the form `draft` yet: one that comes back takes its place. */
export const isBlank = (draft: FormDraft): boolean => !worth(formIn(draft, draft.id));

/** Keeps the form of `draft` for the engine `on` as it is now; one with nothing in it any more goes. */
export function saveForm(on: string | null, draft: FormDraft): void {
  if (on === null) return;
  const id = formToWrite(on, draft.id);
  const key = keyOf(on, id);
  mine.set(key, "");
  const form = formIn(draft, id);
  const { create, send, firstOpenCodeModel, firstOpenCodeEffort } = readAt(key) ?? {};
  if (!worth(form) && !create) return keepWords(key, "");
  write(on, {
    // The model its Create named stands with it.
    ...(create && firstOpenCodeModel && { firstOpenCodeModel }),
    ...(create && firstOpenCodeEffort && { firstOpenCodeEffort }),
    ...form,
    ...(create && { create }),
    ...(send && { send }),
    at: Date.now(),
  });
}

/** Its Create goes to the engine `on` now: kept with it first. */
export function pressForm(on: string, draft: FormDraft, create: FormCreate): void {
  const id = formToWrite(on, draft.id);
  mine.set(keyOf(on, id), "");
  if (!locked.has(id)) {
    let free = () => {};
    const over = new Promise<void>((resolve) => (free = resolve));
    locked.set(id, free);
    locks()
      ?.request(lockOf(id), () => over)
      .catch(() => {});
  }
  write(on, { ...formIn(draft, id), create, at: Date.now() });
}
const free = (id: string) => {
  locked.get(id)?.();
  locked.delete(id);
};
/** Its Create made no bot: it is a form like any other again, as it was. */
export function freeForm(on: string, id: string): void {
  const form = readAt(keyOf(on, id));
  if (form?.create) {
    const { create: _create, ...rest } = form;
    write(on, rest);
  }
  free(id);
}
/** Its bot was made and has its request, or nobody wants it any more. */
export function endForm(on: string | null, id: string | undefined): void {
  if (on === null || id === undefined) return;
  const original = keyOf(on, id);
  const own = separate.get(original) ?? id;
  // The dialog may already have branched off after an edit in the other window.
  if (separate.delete(original)) {
    mine.delete(original);
    letGoTyped(`kept/${original}`);
  }
  const key = keyOf(on, own);
  const seen = mine.get(key);
  if (seen === undefined || stored(key) === seen) keepWords(key, "");
  letGoTyped(`kept/${key}`);
  mine.delete(key);
  free(own);
}
/** Its request goes again under the id `send`, as its engine refused it under the one before. */
export function resentForm(on: string | null, id: string | undefined, send: string): void {
  const form = on !== null && id !== undefined ? readAt(keyOf(on, id)) : null;
  if (on !== null && form) write(on, { ...form, send });
}

/** The one form an earlier build kept with no id gets one, made from what was kept: the same twice. */
function adopt(on: string): void {
  const raw = readDraft(`kept/${LEGACY(on)}`);
  const words = keptWords(LEGACY(on));
  if (words === "") return;
  try {
    const kept: unknown = JSON.parse(words);
    if (!object(kept) || ![kept.name, kept.job, kept.request].every(text)) return;
    // One whose Create a quit cut off may be made by now. Nothing says which bot that is, so its
    // words are New bot's again rather than gone.
    const form = formIn(kept, sha256Hex(utf8Bytes(raw)).slice(0, 32));
    if (worth(form)) write(on, { ...form, at: Number(/^\d+/.exec(raw)?.[0] ?? 0) });
    keepWords(LEGACY(on), "");
  } catch {
    // Nothing this app wrote: it stays as it is.
  }
}

/** The forms an earlier start, or another window, left for the engine `on`, the latest first. */
function leftOn(on: string, versions?: Map<string, string>): BotForm[] {
  adopt(on);
  return draftKeys(`kept/engine:${on}${MARK}`)
    .flatMap((at) => {
      const key = at.slice("kept/".length);
      if (mine.has(key)) return [];
      // An unclaimed form can change in another window. Remember the very value we parse,
      // even if a different one is in storage by the time the dialog takes this form.
      if (!unkeptDrafts().has(at)) letGoTyped(at);
      const raw = readDraft(at);
      const form = readAt(key, raw);
      if (!form || keyOf(on, form.id) !== key) return [];
      versions?.set(key, raw);
      return [form];
    })
    .sort((a, b) => b.at - a.at);
}
/** Read what New bot will open without claiming the form for this window. */
export const peekForm = (on: string): BotForm | null =>
  leftOn(on).find(({ create }) => !create) ?? null;
/** Those whose engine is still to say what became of their Create. */
export const pressedForms = (on: string): (BotForm & { create: FormCreate })[] =>
  leftOn(on).flatMap((form) => (form.create ? [{ ...form, create: form.create }] : []));
/** The latest form left for the engine `on` that no Create is asked about: this window's from now on. */
export function takeForm(on: string | null): BotForm | null {
  if (on === null) return null;
  const versions = new Map<string, string>();
  const form = leftOn(on, versions).find(({ create }) => !create) ?? null;
  if (form) {
    const key = keyOf(on, form.id);
    mine.set(key, versions.get(key)!);
  }
  return form;
}

/** Does `ask` with a form whose Create is on its way: not while another window still finishes it. */
export async function askedAlone(id: string, ask: () => Promise<void>): Promise<void> {
  const shared = locks();
  if (!shared) return ask();
  await shared.request(lockOf(id), { ifAvailable: true }, (lock) => (lock ? ask() : undefined));
}

/** Whether the words `key` are a form's, a new bot's or a new app's (`app-request.ts`), and no chat's. */
export const isForm = (key: string): boolean =>
  [MARK, "|new-app|"].some((mark) => `${key}|`.includes(mark));

/** Whether what is written to the storage is a form whose Create is about to go. */
export const isPressedForm = (key: string, value: string): boolean =>
  key.includes(MARK) && value.includes('"create":{');
