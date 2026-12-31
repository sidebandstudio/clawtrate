// A bot's tools for apps (#6634): it finds them, reads and changes their entries, makes one and
// proposes a new version of its own. Each goes through `reach`, which holds the call to the words it
// was asked in, to what the bot may do with the app now and to what was read of a Google account,
// so an app is no way round any of these.
import { createHash } from "node:crypto";
import { sendAgainPrefix } from "@clawtrate/core";
import { z } from "zod";
import {
  APP_ENTRY_REMOVED,
  APP_NOT_ITS_BOT,
  APP_PAGE_ENTRIES,
  APP_READ_ONLY,
  APP_SOURCE_BAD,
  writer,
  type KeptApp,
  type KeptRecord,
} from "../apps/apps.ts";
import { FITS, grown } from "../apps/shape.ts";
import { keptFromBot } from "../connections/google-models.ts";
import { readIn, readService, turnPerson, wordsCount, wordsMayUse } from "../turns/speaker.ts";
import { cutAtWord } from "../tasks/commands.ts";
import type { CommitResult, StateView } from "../types.ts";
import {
  APP_FIELD_TYPES,
  APP_ICONS,
  APP_NAME_MAX_CHARS,
  APP_NOTE_MAX_CHARS,
  APP_TINTS,
  MAX_APP_OPS,
  MAX_APP_SOURCE_BYTES,
  type AppCollection,
  type AppField,
  type AppRecord,
  type AppRecordsPage,
  type AppSource,
  type AppValue,
  type AppValues,
} from "../wire/frames.ts";
import { checkApp, type AppSample } from "./app-check.ts";
import { MAKING, REVISING } from "./app-guide.ts";
import { APP_NOT_CHANGED, APP_NOT_MADE, refuseApp, unchanged } from "./app-not-made.ts";
import { NotLookedAt } from "./page-preview.ts";
import { compileSource } from "./page.ts";
import { keysReviewed } from "./key-review.ts";
import { deliver } from "./send-file.ts";
import { zonedTime } from "./schedule-check-in.ts";
import {
  askId,
  botFile,
  defineTool,
  goesOn,
  nextAskId,
  refuse,
  retriedTurns,
  ToolRefusal,
  type Tool,
  type ToolContext,
  type ToolResult,
} from "./tool.ts";

export const NOT_THEIR_WORDS =
  "Not everything said here is known to be from one person of this engine, so no app is read or changed here.";
export const KEPT_FROM_APP =
  "This app may hold something read from a Google account, and you run on a model that can't use one.";
const NOT_THERE = "This bot doesn't have access to that app, or it was deleted.";
const PAGE = "application/vnd.clawtrate.page";
/** What a bot's read is given as: it stands for no person, and is told of each by name. */
const READER = { viewer: { owner: false, person: null } };

/** The one person whose words the call goes by, null for the owner; undefined when there is no such one. */
function asker(state: StateView, turnId: string | undefined): string | null | undefined {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  if (turn === undefined) return wordsCount(state) ? undefined : null;
  const person = turnPerson(state, turnId);
  return person !== undefined &&
    readIn(state, turnId) === undefined &&
    !readService(state, turn) &&
    wordsMayUse(state, turnId, person ?? state.ownerPerson())
    ? person
    : undefined;
}

const askerOf = ({ record, turnId }: ToolContext): string | null => {
  const person = record.view((state) => asker(state, turnId));
  return person === undefined ? refuse(NOT_THEIR_WORDS) : person;
};

const isKept = (state: StateView, app: KeptApp, { botId, taskId, turnId }: ToolContext) =>
  keptFromBot(state, app.id, botId, { taskId, turnId });

/**
 * The app as it is now and whose words ask, or a refusal: the only way a tool gets to one. What was
 * read of a Google account in the app counts as read in this chat from here on.
 */
export function reach(
  context: ToolContext,
  appId: string,
  need: "read" | "change" | "own",
): { app: KeptApp; person: string | null } {
  const { record, botId, taskId } = context;
  const person = askerOf(context);
  const { app, level, kept } = record.view((state) => {
    const app = state.app(appId);
    const level = app === undefined ? "none" : state.appLevel(app, botId);
    return { app, level, kept: app !== undefined && isKept(state, app, context) };
  });
  if (app === undefined || level === "none") return refuse(NOT_THERE);
  if (need === "change" && level === "read") return refuse(APP_READ_ONLY);
  if (need === "own" && app.botId !== botId) return refuse(APP_NOT_ITS_BOT);
  if (kept) return refuseApp(KEPT_FROM_APP, "google");
  record.passGoogleRead([app.id], taskId);
  return { app, person };
}

/**
 * Whether the entry is of the asker's own words, by hand or through a bot. Where it counts who said
 * what, what someone else wrote in an app is kept from the run, as it could steer it.
 */
function isSeen(state: StateView, person: string | null, record: KeptRecord): boolean {
  if (!wordsCount(state)) return true;
  return (
    !record.mixed && writer(record.createdBy) === person && writer(record.updatedBy) === person
  );
}

const read = <T>({ record }: ToolContext, kind: string, payload: Record<string, unknown>): T => {
  const answer = record.readApp(kind, payload, READER);
  return "refused" in answer ? refuse(answer.refused) : (answer.value as T);
};

function requestTurns(state: StateView, turnId: string | undefined): string[] {
  const turn = turnId === undefined ? undefined : state.turn(turnId);
  if (!turn) return [];
  const turns = [...retriedTurns(state, turn), turn.id];
  // Try again resends the message with a new turn. Typing the same words is a new request.
  // shortcut: follow consecutive resends only, until messages link directly to their originals.
  let sent = turn;
  for (;;) {
    const previous = state.turnBefore(turns[0]!);
    if (!previous || (previous.status !== "stopped" && previous.status !== "failed")) break;
    const id = state.message(sent.messageId)?.commandId;
    if (!id?.startsWith(sendAgainPrefix(previous.messageId))) break;
    if (turnPerson(state, previous.id) !== turnPerson(state, turn.id)) break;
    turns.unshift(...retriedTurns(state, previous), previous.id);
    sent = previous;
  }
  return turns;
}

/** The person may have asked for it once more. */
const spokenSince = (state: StateView, turns: readonly string[], after: number): boolean =>
  turns.some((id) => state.personSpokeIn(id, after));

/** The command an exact repeat of this call left, in this turn or one it runs again. */
function repeated(context: ToolContext, tool: string, same: unknown) {
  const { record, turnId } = context;
  return record.view((state) => {
    const turns = requestTurns(state, turnId);
    for (const [at, id] of turns.entries())
      for (let n = 1; ; n += 1) {
        const receipt = state.receipt(askId(tool, id, same, n));
        if (receipt === undefined) break;
        const spoken = spokenSince(state, turns.slice(at), receipt.acceptedAt);
        if (receipt.status === "accepted" && !spoken) return receipt;
      }
    return undefined;
  });
}

const done = ({ receipt }: CommitResult) =>
  receipt.status === "refused" ? refuseApp(receipt.error ?? "Refused.") : receipt;

const VALUE = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const VALUES = z.record(z.string(), VALUE);
const APP = z.string();
// Keep checking the whole shape. Only a bot making or revising an app needs it in its prompt.
const COLLECTIONS = z
  .array(
    z.object({
      key: z.string(),
      label: z.string().optional(),
      one: z.string().optional(),
      fields: z.array(
        z.object({
          key: z.string(),
          label: z.string().optional(),
          type: z.enum(APP_FIELD_TYPES).optional(),
          required: z.boolean().optional(),
          options: z.array(z.string()).optional(),
          default: VALUE.optional(),
        }),
      ),
    }),
  )
  .meta({ items: { type: "object" } });
type Given = z.infer<typeof COLLECTIONS>;

const wordsOf = (key: string): string => {
  const words = key.replace(/([A-Z])/g, " $1").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
/** The collections with a label for each part that is new and has none, from its key. */
const labelled = (given: Given, there: readonly AppCollection[] = []) =>
  given.map((collection) => {
    const was = there.find(({ key }) => key === collection.key);
    const label = collection.label ?? was?.label ?? wordsOf(collection.key);
    const one = label.toLowerCase().replace(/ies$/, "y").replace(/s$/, "");
    return {
      ...{ key: collection.key, label, one: collection.one ?? was?.one ?? one },
      fields: collection.fields.map((field) => ({
        ...field,
        label:
          field.label ??
          was?.fields.find(({ key }) => key === field.key)?.label ??
          wordsOf(field.key),
      })),
    };
  });

const fieldText = ({ key, type, required, options, default: value }: AppField): string =>
  `${key} ${type}${options ? `(${options.join("|")})` : ""}${required ? "*" : ""}${
    value === undefined ? "" : `=${JSON.stringify(value)}`
  }`;
const shapeText = (collections: readonly AppCollection[]) =>
  Object.fromEntries(collections.map(({ key, fields }) => [key, fields.map(fieldText).join(", ")]));

export const listApps = defineTool({
  name: "list_apps",
  description: "App ids and fields (* required). For the make_app guide pass making:true.",
  input: { making: z.boolean().optional() },
  run({ making }, context) {
    askerOf(context);
    const apps = context.record.view((state) =>
      state.appsFor(context.botId).flatMap((app) => {
        const level = state.appLevel(app, context.botId);
        if (level === "none" || isKept(state, app, context)) return [];
        const { id, name, saved, recordCount: entries } = app;
        const mine = app.botId === context.botId;
        return [
          {
            ...{ id, name, ...(mine ? {} : { bot: state.bot(app.botId)?.name, may: level }) },
            ...{ ...(saved ? {} : { saved }), entries, holds: shapeText(app.collections) },
          },
        ];
      }),
    );
    if (apps.length)
      context.record.passGoogleRead(
        apps.map(({ id }) => id),
        context.taskId,
      );
    const text = apps.length === 0 ? "There is no app you can use yet." : JSON.stringify(apps);
    return making ? { text: `${text}\n\n${MAKING}`, title: "App guide" } : text;
  },
});

/** The version a change builds on: one that waits for the person, else the one the app runs. */
const newest = (app: KeptApp): number => app.proposed ?? app.version;

export const readAppTool = defineTool({
  name: "read_app",
  description:
    "Fields, versions and your latest source. Read before revise_app. Use show:true to put your existing app in chat when pointing to it or asked to open or show it. Omit when just logging entries.",
  input: { app: APP, show: z.boolean().optional() },
  async run({ app: appId, show: inChat }, context) {
    const { app } = reach(context, appId, "read");
    if (inChat) {
      // The shell can hide another bot's apps from someone who can read this chat.
      if (app.botId !== context.botId)
        return refuse("Only the bot that made an app can show it in chat.");
      const { record, taskId, turnId } = context;
      const { kind, source } = record.view((state) => state.appVersion(appId, app.version))!;
      const page = await compileSource(kind, source, true);
      await reviewApp(context, app.name, source);
      if (context.signal.aborted || !goesOn(context)) return refuse("Cancelled.");
      const current = reach(context, appId, "own").app;
      if (current.version !== app.version) return refuse("The app changed. Open it again.");
      const shown = record.view((state) => {
        const turns = requestTurns(state, turnId);
        return turns.some((id, i) =>
          state
            .filesHandedIn(taskId, id)
            .some((file) => file.app === appId && !spokenSince(state, turns.slice(i), file.at)),
        );
      });
      if (shown) return { text: "Already shown in this run.", existed: true };
      show(context, current, page);
      return `Shown in chat: ${current.name}.`;
    }
    const { versions } = read<{ versions: { n: number; note: string; state: string }[] }>(
      context,
      "app.get",
      { appId },
    );
    const { source, collections } = read<AppSource>(context, "app.source", {
      ...{ appId, n: newest(app) },
    });
    const about = {
      ...{ name: app.name, version: app.version, proposed: app.proposed },
      versions: versions.slice(0, 5).map(({ n, note, state }) => ({ n, note, state })),
      holds: shapeText(collections),
    };
    if (app.botId !== context.botId) return JSON.stringify(about);
    return `${JSON.stringify(about)}\n${REVISING}\n\n${source}`;
  },
});

const ROWS = 100;

/** Every entry of the collection the asker may be given, oldest first. */
function entriesOf(
  context: ToolContext,
  { app, person }: { app: KeptApp; person: string | null },
  collection: AppCollection,
) {
  const found: AppRecord[] = [];
  let after: string | null = "";
  while (after !== null) {
    const page: AppRecordsPage = read(context, "app.records", { appId: app.id, after });
    found.push(...page.records.filter((each) => each.collection === collection.key));
    after = page.next;
  }
  const seen = context.record.view((state) =>
    wordsCount(state)
      ? found.filter(({ id }) => isSeen(state, person, state.appRecord(app.id, id)!))
      : found,
  );
  seen.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  return { seen, leftOut: found.length - seen.length };
}

const compare = (a: AppValue, b: AppValue): number =>
  a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1;

function filterValue(field: AppField, value: AppValue): AppValue {
  const { key, type } = field;
  if (typeof value === "string") {
    const text = value.trim();
    if (type === "number" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
      const n = Number(text);
      // Compare significant digits so rounding or underflow can't select a different entry.
      const digits = text.replace(".", "").match(/[1-9](?:\d*[1-9])?/)?.[0] ?? "0";
      const kept = Math.abs(n).toExponential().split("e")[0]!.replace(".", "");
      if (Math.abs(n) <= Number.MAX_SAFE_INTEGER && digits === kept) value = n;
    }
    if (type === "yesno" && (text === "true" || text === "false")) value = text === "true";
    if (type === "time") value = /^-?\d+$/.test(text) ? Number(text) : (zonedTime(text) ?? value);
  }
  if (value === null || FITS[type](value, field)) return value;
  const form = {
    number: "a number without separators, like 1000",
    time: "milliseconds since 1970 or a time with a zone, like 2026-12-22T12:00Z",
    date: "YYYY-MM-DD, like 2026-12-22",
    yesno: "true or false",
    text: 'a string, like "Squat"',
    choice: `one of its choices, like ${JSON.stringify(field.options?.[0])}`,
  };
  return refuse(`For ${key} (${type}), use ${form[type]}.`);
}

export const readAppRecords = defineTool({
  name: "read_app_records",
  description:
    "Rows with id and revision, newest first. Filter by value or {from,to}. Order by field or -field. Page with after (last id) and changed.",
  input: {
    app: APP,
    collection: z.string(),
    where: z
      .looseObject({})
      .pipe(z.record(z.string(), z.union([VALUE, z.object({ from: VALUE, to: VALUE }).partial()])))
      .optional(),
    order: z.string().optional(),
    limit: z.number().int().min(1).max(ROWS).default(30),
    after: z.string().optional(),
    changed: z.number().int().optional(),
  },
  run(
    { app: appId, collection: key, where = {}, order = "-createdAt", limit, after, changed },
    context,
  ) {
    const found = reach(context, appId, "read");
    const advice = `Read all pages before changing entries. Try ${limit < ROWS ? "a larger limit or " : ""}a filter.`;
    const restart = `Start over without after or changed. ${advice}`;
    if (changed !== undefined && changed !== found.app.changed)
      return refuse(`The app changed. ${restart}`);
    const collection = found.app.collections.find((each) => each.key === key);
    const has = found.app.collections.map((each) => each.key).join(", ");
    if (collection === undefined) return refuse(`The app has no ${key}. It has: ${has}.`);
    const fields = collection.fields.map((field) => field.key);
    const fieldOf = (name: string): AppField => {
      if (name === "createdAt" || name === "updatedAt")
        return { key: name, label: name, type: "time" };
      return (
        collection.fields.find((field) => field.key === name) ??
        refuse(`${collection.label} has no field ${name}. It has: ${fields.join(", ")}.`)
      );
    };
    const by = fieldOf(order.replace(/^-/, "")).key;
    const valueOf = (entry: AppRecord, field: string): AppValue =>
      field === "createdAt" || field === "updatedAt" ? entry[field] : (entry.values[field] ?? null);
    const filters = Object.entries(where).map(([name, asked]) => {
      const field = fieldOf(name);
      if (asked === null || typeof asked !== "object") {
        const wanted = filterValue(field, asked);
        return (entry: AppRecord) => valueOf(entry, name) === wanted;
      }
      const from = filterValue(field, asked.from ?? null);
      const to = filterValue(field, asked.to ?? null);
      return (entry: AppRecord) => {
        const value = valueOf(entry, name);
        return (
          value !== null &&
          (from === null || compare(value, from) >= 0) &&
          (to === null || compare(value, to) <= 0)
        );
      };
    });
    const { seen, leftOut } = entriesOf(context, found, collection);
    const all = seen.filter((entry) => filters.every((matches) => matches(entry)));
    const sorted = order.startsWith("-") ? all.reverse() : all;
    const way = order.startsWith("-") ? -1 : 1;
    sorted.sort((a, b) => way * compare(valueOf(a, by), valueOf(b, by)));
    const start = after === undefined ? 0 : sorted.findIndex(({ id }) => id === after) + 1;
    if (after !== undefined && start === 0)
      return refuse(`No entry there has the id in after. ${restart}`);
    const rows = sorted.slice(start, start + limit);
    return JSON.stringify({
      changed: found.app.changed,
      ...(after !== undefined &&
        changed === undefined && {
          warning: `Compare changed with the last page. If it differs, start over. ${advice}`,
        }),
      matching: sorted.length,
      ...(leftOut && { left_out: leftOut }),
      columns: ["id", "revision", ...fields],
      rows: rows.map((entry) => [
        ...[entry.id, entry.revision],
        ...fields.map((field) => entry.values[field] ?? null),
      ]),
      ...(start + rows.length < sorted.length && { more: true }),
    });
  },
});

/** The most of a call's title its row in the chat shows (`ENGINE_ROW_TITLE_CHARS`). */
const TITLE_CHARS = 60;

/**
 * An entry in the person's words, its text cut to leave the whole at most `most` long: its first
 * text and, beside it, its first number with its unit.
 */
function entryWords({ one, fields }: AppCollection, values: AppValues, most: number): string {
  const text = fields.find(
    ({ key, type }) => (type === "text" || type === "choice") && values[key] != null,
  );
  const number = fields.find(({ key, type }) => type === "number" && values[key] != null);
  const unit = number && /[,(]\s*([^,()]{1,12})\)?$/.exec(number.label)?.[1]?.trim();
  const amount = number && `${values[number.key]}${unit ? ` ${unit}` : ""}`;
  const name = text && String(values[text.key]).replace(/\s+/g, " ").trim();
  if (!name) return amount ?? `one ${one}`;
  const after = amount === undefined ? "" : `, ${amount}`;
  return `${cutAtWord(name, Math.max(12, most - after.length))}${after}`;
}

type Done = { op: "add" | "update" | "remove"; collection: AppCollection; values: AppValues };
/** What the call did, for its row in the chat: "Added Bench press, 185 lb, to Workout tracker". */
function changeWords(app: KeptApp, changes: readonly Done[]): string {
  const [first] = changes;
  const [verb, place] = {
    add: ["Added", "to"],
    update: ["Changed", "in"],
    remove: ["Removed", "from"],
  }[first!.op];
  if (changes.length === 1) {
    const rest = `${verb} , ${place} ${app.name}`.length;
    return `${verb} ${entryWords(first!.collection, first!.values, TITLE_CHARS - rest)}, ${place} ${app.name}`;
  }
  const alike = changes.every(
    ({ op, collection }) => op === first!.op && collection === first!.collection,
  );
  return alike
    ? `${verb} ${changes.length} ${first!.collection.label.toLowerCase()} ${place} ${app.name}`
    : `Made ${changes.length} changes in ${app.name}`;
}

const ordered = (values?: AppValues) =>
  values &&
  Object.fromEntries(
    Object.keys(values)
      .sort()
      .map((key) => [key, values[key]]),
  );

export const changeAppRecords = defineTool({
  name: "change_app_records",
  description: `Log up to ${MAX_APP_OPS} changes together, all or none. Keep the app version. Each op: {op:'add',collection,values} (dates YYYY-MM-DD), {op:'update',collection,id,set,was} (old values of just those fields), or {op:'remove',id,revision}.`,
  input: {
    app: APP,
    ops: z
      .array(
        z.object({
          op: z.enum(["add", "update", "remove"]),
          collection: z.string().optional(),
          values: VALUES.optional(),
          id: z.string().optional(),
          set: VALUES.optional(),
          was: VALUES.optional(),
          revision: z.number().int().optional(),
        }),
      )
      .min(1)
      .max(MAX_APP_OPS)
      .meta({ items: { type: "object" } }),
  },
  run(input, context): ToolResult {
    const { app: appId, ops } = input;
    const { app, person } = reach(context, appId, "change");
    const { record, botId, taskId } = context;
    const same = {
      app: appId,
      ops: ops.map(({ op, collection, id, revision, values, set, was }) =>
        op === "add"
          ? { op, collection, values: ordered(values) ?? {} }
          : op === "update"
            ? {
                op,
                id,
                ...(collection !== undefined && { collection }),
                set: ordered(set),
                was: ordered(was),
              }
            : { op, id, revision },
      ),
    };
    const before = repeated(context, "change_app_records", same);
    if (before !== undefined) return { text: "Already changed in this run.", existed: true };
    const commandId = nextAskId(context, "change_app_records", same);
    const stem = createHash("sha256")
      .update(commandId ?? crypto.randomUUID())
      .digest("hex")
      .slice(0, 24);
    const there = record.view((state) =>
      ops.map(({ op, id = "" }) => {
        const entry = op === "add" ? undefined : state.appRecord(app.id, id);
        return entry && isSeen(state, person, entry) ? entry : undefined;
      }),
    );
    const changes = ops.map((op, at): Done => {
      const entry = there[at];
      const key = op.op === "add" ? op.collection : entry?.collection;
      const collection = app.collections.find((each) => each.key === key);
      if (op.op !== "add" && entry === undefined) return refuse(APP_ENTRY_REMOVED);
      if (collection === undefined)
        return refuse(
          `The app has no collection ${key}. It has: ${app.collections.map((each) => each.key).join(", ")}.`,
        );
      return { op: op.op, collection, values: { ...entry?.values, ...(op.values ?? op.set) } };
    });
    const { receipt } = context.commit(
      "app.write.bot",
      {
        ...{ botId, taskId, appId, asked: person },
        ops: same.ops.map((op, at) =>
          op.op === "add" ? { ...op, id: `${stem}-${String(at).padStart(2, "0")}` } : op,
        ),
      },
      commandId,
    );
    if (receipt.status === "refused") {
      const refused = receipt.error ?? "Refused.";
      if (receipt.refusedFor == null) return refuse(`${refused} Nothing was changed.`);
      const now = read<AppRecord | null>(context, "app.record", { appId, id: receipt.refusedFor });
      return refuse(
        `${refused} Nothing was changed. Entry ${receipt.refusedFor} is now ${
          now && JSON.stringify({ revision: now.revision, ...now.values })
        }.`,
      );
    }
    const said = changeWords(app, changes);
    return { text: `${said}.`, title: said };
  },
});

const SOURCE = {
  jsx: z.string().optional(),
  html: z.string().optional(),
  path: z.string().optional(),
  edits: z
    .array(z.object({ find: z.string().min(1), replace: z.string() }))
    .meta({ items: { type: "object" } })
    .optional(),
  sample: z
    .looseObject({})
    .pipe(z.record(z.string(), z.array(VALUES)))
    .optional(),
  check: z.string().max(4096).optional(),
};

type SourceGiven = z.infer<z.ZodObject<typeof SOURCE>>;
interface Source {
  kind: "jsx" | "html";
  source: string;
}

/** What a refused call was to make, so the next one says only what changes. By request and app version. */
const drafts = new Map<string, Record<string, unknown> & Source>();
const MAX_DRAFTS = 50;
function draftKey({ record, turnId }: ToolContext, app?: KeptApp) {
  const request = turnId && record.view((state) => state.turn(turnId)?.messageId);
  return `${request ?? turnId ?? crypto.randomUUID()} ${app ? app.id + " " + newest(app) : ""}`;
}
function holdDraft(key: string, draft: Record<string, unknown> & Source): void {
  drafts.delete(key);
  drafts.set(key, draft);
  if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
}

/** The source the call gives: whole, as edits of `last`, or none for that of the refused call `draft`. */
function sourceOf(
  given: SourceGiven,
  draft: Source | undefined,
  context: ToolContext,
  last = draft,
): Source {
  const { jsx, html, path, edits } = given;
  const ways = [jsx, html, path, edits].filter((each) => each !== undefined).length;
  if (ways === 0 && draft !== undefined) return { kind: draft.kind, source: draft.source };
  if (ways !== 1) return refuseApp("Give exactly one of jsx, html, path or edits.", "given");
  let made: Source;
  if (edits) {
    if (last === undefined)
      return refuseApp("There is no source here to edit yet. Give all of it.", "given");
    let { source } = last;
    for (const { find, replace } of edits) {
      const times = source.split(find).length - 1;
      if (times !== 1)
        return refuseApp(
          `edits: ${JSON.stringify(find.slice(0, 80))} is in the source ${times === 0 ? "nowhere" : `${times} times`}. Nothing was changed.`,
          "edit",
        );
      source = source.replace(find, () => replace);
    }
    made = { kind: last.kind, source };
  } else if (path !== undefined) {
    if (!/\.(?:html?|[jt]sx)$/i.test(path))
      return refuseApp("Use a .jsx, .tsx or .html file.", "given");
    const source = new TextDecoder().decode(botFile(context, path, MAX_APP_SOURCE_BYTES));
    made = { kind: /\.html?$/i.test(path) ? "html" : "jsx", source };
  } else made = jsx === undefined ? { kind: "html", source: html! } : { kind: "jsx", source: jsx };
  return Buffer.byteLength(made.source) > MAX_APP_SOURCE_BYTES ? refuseApp(APP_SOURCE_BAD) : made;
}

/** Entries to look at an app with, for a collection its bot gave none for. */
const standIns = ({ fields }: AppCollection): AppValues[] =>
  Array.from({ length: 5 }, (_, at) => {
    const time = Date.now() - at * 86_400_000;
    const value = ({ label, type, options }: AppField): AppValue => {
      if (type === "text") return `${label} ${at + 1}`;
      if (type === "number") return (at + 1) * 12;
      if (type === "yesno") return at % 2 === 0;
      if (type === "date") return new Date(time).toISOString().slice(0, 10);
      return type === "time" ? time : options![at % options!.length]!;
    };
    return Object.fromEntries(fields.map((field) => [field.key, value(field)]));
  });

/**
 * Looks at the version before it is made: its document and pictures, or a refusal with all to put
 * right. `next`: what its bot is told to do when no browser could look at it.
 */
async function looked(
  context: ToolContext,
  { kind, source }: Source,
  collections: AppCollection[],
  { sample = {}, check }: { sample: AppSample | undefined; check: string | undefined },
  next: { told: string; forPerson: string },
) {
  const page = await compileSource(kind, source, true).catch((error: unknown) => {
    if (!(error instanceof ToolRefusal)) throw error;
    return refuseApp(error.message, "code");
  });
  const filled = Object.fromEntries(
    collections.map((each) => [each.key, sample[each.key] ?? standIns(each)]),
  );
  const given = { page, collections, sample: { ...sample, ...filled }, ...(check && { check }) };
  // Stop need not close the agent's tool connection. End the look with its own turn as well.
  const stop = new AbortController();
  const signal = AbortSignal.any([context.signal, stop.signal]);
  const unsubscribe = context.record.subscribe((event) => {
    if (
      (event.kind === "task.deleted" && event.taskId === context.taskId) ||
      ((event.kind === "turn.stopping" || event.kind === "turn.ended") &&
        event.payload.turnId === context.turnId)
    )
      stop.abort();
  });
  let report;
  try {
    if (signal.aborted || !goesOn(context)) return refuse("Canceled.");
    report = await checkApp(given, signal, context.log, context.checkingApp);
  } catch (error) {
    if (!(error instanceof NotLookedAt) || signal.aborted) throw error;
    throw new ToolRefusal(`${error.message} ${next.told}`, {
      cause: error.cause,
      forPerson: next.forPerson,
    });
  } finally {
    unsubscribe();
  }
  if (signal.aborted || !goesOn(context)) return refuse("Canceled.");
  const { problems, png, unchecked } = report;
  if (problems.length > 0)
    return refuseApp(
      `Nothing was made yet. Put these right, then call this again with only edits and what else changes; the rest of the call is kept.\n- ${problems.join("\n- ")}`,
      "look",
    );
  const examples = Object.values(filled).some((entries) => entries.length > 0)
    ? " The first two views use sample entries. They aren't saved. Leave them out of your reply."
    : "";
  const told =
    unchecked ??
    `It passed the check. The picture shows it at 360 px, at 728 px in dark, and at 360 px empty.${examples} If something looks wrong, put it right with revise_app and edits.`;
  return { page, told, ...(png !== undefined && { png }) };
}

async function reviewApp(context: ToolContext, name: string, source: string, path?: string) {
  await keysReviewed(context, [
    { parts: path?.split(/[\\/]/) ?? [name + ".html"], bytes: () => Buffer.from(source) },
  ]);
}

/** The app in the chat, once: it is drawn there as whatever version it runs. */
function show(context: ToolContext, app: Pick<KeptApp, "id" | "name">, page: string): void {
  const name = `${app.name.replace(/[\\/:*?"<>|\p{Cc}]/gu, "-")}.html`;
  deliver(
    context,
    name,
    Buffer.from(page),
    PAGE,
    undefined,
    undefined,
    undefined,
    undefined,
    app.id,
  );
}

export const makeApp = defineTool({
  name: "make_app",
  description: "Make, check and show an app in chat. First call list_apps with making:true.",
  input: {
    name: z.string().max(APP_NAME_MAX_CHARS).optional(),
    icon: z.string().pipe(z.enum(APP_ICONS)).optional(),
    tint: z.string().pipe(z.enum(APP_TINTS)).optional(),
    collections: COLLECTIONS.optional(),
    ...SOURCE,
  },
  async run(input, context) {
    askerOf(context);
    const key = draftKey(context);
    const last = drafts.get(key) as (typeof input & Source) | undefined;
    const version = sourceOf(input, last, context);
    const { name, icon, tint, collections = [], sample, check } = { ...last, ...input };
    const path =
      input.path ?? (input.html === undefined && input.jsx === undefined ? last?.path : undefined);
    const draft = { name, icon, tint, collections, sample, check, ...version, path };
    holdDraft(key, draft);
    const { record, botId, taskId } = context;
    const look = { name, icon, tint, ...version };
    const payload = { botId, taskId, ...look, collections: labelled(collections) };
    const already = () => {
      const before = repeated(context, "make_app", look);
      return before && record.view((state) => state.app(before.made[0]));
    };
    const shown = (app: KeptApp) =>
      record.view((state) =>
        state.messages(taskId).some((message) => message.file?.app === app.id),
      );
    const made = (app: KeptApp) => {
      drafts.delete(key);
      return {
        text: `Made already: ${app.name}, ${app.id}.`,
        title: app.name,
        existed: true as const,
      };
    };
    const previous = already();
    if (previous) {
      if (!shown(previous)) {
        const page = await compileSource(version.kind, version.source, true);
        await reviewApp(context, previous.name, version.source, path);
        reach(context, previous.id, "own");
        if (!shown(previous)) show(context, previous, page);
      }
      return made(previous);
    }
    const shape = grown([], payload.collections);
    const why = "refused" in shape ? shape.refused : undefined;
    const refused = context.refusal("app.make", payload);
    // The record refuses the same shape in the same words.
    if (refused !== undefined && refused !== why) return refuseApp(refused);
    if ("refused" in shape) return refuseApp(shape.refused, "fields");
    const seen = { sample, check };
    const fields = shape.collections;
    const { page, told, png } = await looked(context, version, fields, seen, APP_NOT_MADE);
    await reviewApp(context, name!, version.source, path);
    if (context.signal.aborted || !goesOn(context)) return refuse("Canceled.");
    // Words can have joined the turn while it was looked at.
    askerOf(context);
    const other = already();
    if (other) {
      if (!shown(other)) show(context, other, page);
      return made(other);
    }
    const full = context.refusal("file.send", { taskId, size: Buffer.byteLength(page), hash: "" });
    if (full !== undefined) return refuse(full);
    const id = nextAskId(context, "make_app", look);
    const appId = done(context.commit("app.make", payload, id)).made[0]!;
    drafts.delete(key);
    show(context, { id: appId, name: name! }, page);
    const start = fields.length ? " It starts with no entries." : "";
    return {
      text: `Made ${name}, ${appId}.${start} It is in this chat, where the person can use it and save it to Apps. ${told}`,
      title: name!,
      ...(png !== undefined && { png }),
    };
  },
});

const revised = defineTool({
  name: "revise_app",
  description:
    "Change your app with edits and a note. Entries stay. Saved apps wait for acceptance.",
  input: {
    app: APP,
    note: z.string().max(APP_NOTE_MAX_CHARS).optional(),
    adds: COLLECTIONS.optional(),
    ...SOURCE,
  },
  async run(input, context) {
    const { app } = reach(context, input.app, "own");
    const { record, botId, taskId } = context;
    const key = draftKey(context, app);
    const last = drafts.get(key) as (typeof input & Source) | undefined;
    const base = record.view((state) => state.appVersion(app.id, newest(app)))!;
    const { note, adds = [], sample, check } = { ...last, ...input };
    if (app.fileId !== null && adds.length) return refuseApp(APP_PAGE_ENTRIES);
    // An edit may still match its own replacement after a lost reply.
    const source = input.edits ? undefined : sourceOf(input, last, context, base);
    const same = input.edits
      ? {
          app: app.id,
          edits: input.edits.map(({ find, replace }) => [find, replace]),
          note: input.note,
          adds: input.adds,
        }
      : { app: app.id, ...source, note, adds };
    const made = () => {
      drafts.delete(key);
      return { text: "Made already in this run.", title: app.name, existed: true as const };
    };
    if (repeated(context, "revise_app", same)) return made();
    const version = source ?? sourceOf(input, last, context, last ?? base);
    const path =
      input.path ?? (input.html === undefined && input.jsx === undefined ? last?.path : undefined);
    const draft = { note, adds, sample, check, ...version, path };
    try {
      // It takes the place of one that waits, and so brings what that one would add.
      const waiting =
        app.proposed === null || app.fileId !== null
          ? undefined
          : grown(app.collections, base.adds);
      if (waiting && "refused" in waiting) return refuseApp(waiting.refused, "fields");
      const there = waiting?.collections ?? app.collections;
      const shape = grown(there, labelled(adds, there));
      if ("refused" in shape) return refuseApp(shape.refused, "fields");
      const all = waiting ? shape.collections : labelled(adds, there);
      const payload = { botId, appId: app.id, adds: all, ...version, note };
      if (!note?.trim()) return refuseApp("Give note: what changes for the person.", "given");
      const refused = context.refusal("app.revise", payload);
      if (refused !== undefined) return refuseApp(refused);
      const seen = { sample, check };
      const fields = shape.collections;
      const { told, png } = await looked(context, version, fields, seen, APP_NOT_CHANGED);
      await reviewApp(context, app.name, version.source, path);
      if (context.signal.aborted || !goesOn(context)) return refuse("Canceled.");
      // The bot's hold on the app, or whose words these are, can have changed meanwhile.
      const current = reach(context, app.id, "own").app;
      if (repeated(context, "revise_app", same)) return made();
      if (newest(current) !== base.n)
        return refuseApp("The app changed. Use read_app again before revising it.", "changed");
      record.passGoogleRead([taskId], app.id);
      done(context.commit("app.revise", payload, nextAskId(context, "revise_app", same)));
      drafts.delete(key);
      const now = record.view((state) => state.app(app.id))!;
      const how =
        now.proposed === null
          ? `Version ${now.version} of ${now.name} runs now.`
          : `Version ${now.proposed} of ${now.name} waits for the person to use it; until then the app stays as it is, and new fields can't be filled in.`;
      return { text: `${how} ${told}`, title: now.name, ...(png !== undefined && { png }) };
    } catch (error) {
      holdDraft(key, draft);
      throw error;
    }
  },
});
/** `revised`, whose refusals also tell the person that the app stays as it was. */
export const reviseApp: Tool = {
  ...revised,
  run: async (input, context) => {
    try {
      return await revised.run(input, context);
    } catch (error) {
      return unchanged(error);
    }
  },
};

export const APP_TOOLS: readonly Tool[] = [
  listApps,
  readAppTool,
  readAppRecords,
  changeAppRecords,
  makeApp,
  reviseApp,
];
