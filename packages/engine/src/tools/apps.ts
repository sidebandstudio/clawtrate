// A bot's tools for apps (#6634): it finds them, reads and changes their entries, makes one and
// proposes a new version of its own. Each goes through `reach`, which holds the call to the words it
// was asked in, to what the bot may do with the app now and to what was read of a Google account,
// so an app is no way round any of these.
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  APP_ENTRY_REMOVED,
  APP_GONE,
  APP_NOT_ITS_BOT,
  APP_READ_ONLY,
  APP_SOURCE_BAD,
  type KeptActor,
  type KeptApp,
  type KeptRecord,
} from "../apps/apps.ts";
import { grown } from "../apps/shape.ts";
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
import { compileSource } from "./page.ts";
import { deliver } from "./send-file.ts";
import {
  askId,
  botFile,
  defineTool,
  nextAskId,
  refuse,
  retriedTurns,
  type Tool,
  type ToolContext,
  type ToolResult,
} from "./tool.ts";

export const NOT_THEIR_WORDS =
  "Not everything said here is known to be from one person of this engine, so no app is read or changed here.";
export const KEPT_FROM_APP =
  "This app may hold something read from a Google account, and you run on a model that can't use one.";
const NOT_THERE = "There is no such app you can use. list_apps gives those there are.";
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
function reach(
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
  if (kept) return refuse(KEPT_FROM_APP);
  record.passGoogleRead([app.id], taskId);
  return { app, person };
}

/**
 * Whether the entry is of the asker's own words, by hand or through a bot. Where it counts who said
 * what, what someone else wrote in an app is kept from the run, as it could steer it.
 * shortcut: whoever changed it between its first writer and its last isn't looked at; look at its
 * changes too once several people write in one entry.
 */
function isSeen(state: StateView, person: string | null, record: KeptRecord): boolean {
  if (!wordsCount(state)) return true;
  const by = (actor: KeptActor) => ("bot" in actor ? actor.asked : actor.person);
  return by(record.createdBy) === person && by(record.updatedBy) === person;
}

const read = <T>({ record }: ToolContext, kind: string, payload: Record<string, unknown>): T => {
  const answer = record.readApp(kind, payload, READER);
  return "refused" in answer ? refuse(answer.refused) : (answer.value as T);
};

/** The command an exact repeat of this call left, in this turn or one it runs again, and the call's own id. */
function repeated(context: ToolContext, tool: string, same: unknown) {
  const { record, turnId } = context;
  const before = record.view((state) => {
    const turn = turnId === undefined ? undefined : state.turn(turnId);
    const turns = turn === undefined ? [] : [...retriedTurns(state, turn), turn.id];
    for (const [at, id] of turns.entries())
      for (let n = 1; ; n += 1) {
        const receipt = state.receipt(askId(tool, id, same, n));
        if (receipt === undefined) break;
        // The person may have asked for it once more.
        const spoken = turns
          .slice(at)
          .some((each) => state.personSpokeIn(each, receipt.acceptedAt));
        if (receipt.status === "accepted" && !spoken) return receipt;
      }
    return undefined;
  });
  return { before, id: nextAskId(context, tool, same) };
}

const done = ({ receipt }: CommitResult) =>
  receipt.status === "refused" ? refuse(receipt.error ?? "Refused.") : receipt;

const VALUE = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const VALUES = z.record(z.string(), VALUE);
const APP = z.string().describe("Its id, from list_apps.");
const COLLECTIONS = z.array(
  z.object({
    key: z.string().describe("Such as sets."),
    label: z.string().optional(),
    one: z.string().optional().describe("What one entry is called, such as set."),
    fields: z.array(
      z.object({
        key: z.string(),
        label: z.string().optional().describe('With its unit: "Weight, lb".'),
        type: z.enum(APP_FIELD_TYPES).optional(),
        required: z.boolean().optional(),
        options: z.array(z.string()).optional().describe("For choice."),
        default: VALUE.optional(),
      }),
    ),
  }),
);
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
  description:
    "Lists the apps you can use, with what an entry in each holds (* is required). Call it when the person tells you something an app may keep, such as a set they did or money they spent, and before you make an app. Before make_app, give making: it also returns how to write one.",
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
    const text = apps.length === 0 ? "There is no app you can use yet." : JSON.stringify(apps);
    return making ? `${text}\n\n${MAKING}` : text;
  },
});

/** The version a change builds on: one that waits for the person, else the one the app runs. */
const newest = (app: KeptApp): number => app.proposed ?? app.version;

export const readAppTool = defineTool({
  name: "read_app",
  description:
    "An app's fields and versions and, of one you made, its newest source. Read it before revise_app.",
  input: { app: APP },
  run({ app: appId }, context) {
    const { app } = reach(context, appId, "read");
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
): AppRecord[] {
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
  return seen.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
}

const compare = (a: AppValue, b: AppValue): number =>
  a === b ? 0 : a === null ? -1 : b === null ? 1 : a < b ? -1 : 1;

export const readAppRecords = defineTool({
  name: "read_app_records",
  description:
    "Reads entries of an app, newest first, as rows under their columns. id, revision and the values are what change_app_records needs to change one.",
  input: {
    app: APP,
    collection: z.string(),
    where: z
      .record(z.string(), z.union([VALUE, z.object({ from: VALUE, to: VALUE }).partial()]))
      .optional()
      .describe('Values, or from and to: {"exercise":"Squat","day":{"from":"2027-01-01"}}'),
    order: z.string().optional().describe("A field, or -field for the highest first."),
    limit: z.number().int().min(1).max(ROWS).default(30),
    after: z.string().optional().describe("The last id you were given, for those after it."),
  },
  run({ app: appId, collection: key, where = {}, order = "-createdAt", limit, after }, context) {
    const found = reach(context, appId, "read");
    const collection = found.app.collections.find((each) => each.key === key);
    const has = found.app.collections.map((each) => each.key).join(", ");
    if (collection === undefined) return refuse(`The app has no ${key}. It has: ${has}.`);
    const fields = collection.fields.map((field) => field.key);
    const by = order.replace(/^-/, "");
    for (const each of [...Object.keys(where), by])
      if (!fields.includes(each) && each !== "createdAt" && each !== "updatedAt")
        return refuse(`${collection.label} has no field ${each}. It has: ${fields.join(", ")}.`);
    const valueOf = (entry: AppRecord, field: string): AppValue =>
      field === "createdAt" || field === "updatedAt" ? entry[field] : (entry.values[field] ?? null);
    const all = entriesOf(context, found, collection).filter((entry) =>
      Object.entries(where).every(([field, asked]) => {
        const value = valueOf(entry, field);
        if (asked === null || typeof asked !== "object") return value === asked;
        const { from, to } = asked;
        return (
          value !== null &&
          (from == null || compare(value, from) >= 0) &&
          (to == null || compare(value, to) <= 0)
        );
      }),
    );
    const sorted = order.startsWith("-") ? all.reverse() : all;
    const way = order.startsWith("-") ? -1 : 1;
    sorted.sort((a, b) => way * compare(valueOf(a, by), valueOf(b, by)));
    const start = after === undefined ? 0 : sorted.findIndex(({ id }) => id === after) + 1;
    if (after !== undefined && start === 0) return refuse("No entry there has the id in after.");
    const rows = sorted.slice(start, start + limit);
    return JSON.stringify({
      matching: sorted.length,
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

export const changeAppRecords = defineTool({
  name: "change_app_records",
  description:
    'Adds, changes or removes entries of an app, all of them or none. What the person tells you goes in here: "I benched 185 for 6" is an add, never a new version of the app. Say what is there now in a few words.',
  input: {
    app: APP,
    ops: z
      .array(
        z.object({
          op: z.enum(["add", "update", "remove"]),
          collection: z.string().optional(),
          values: VALUES.optional().describe("add: with collection. A date is YYYY-MM-DD."),
          id: z.string().optional(),
          set: VALUES.optional().describe("update: the fields to change."),
          was: VALUES.optional().describe("update: what you read in those fields."),
          revision: z.number().int().optional().describe("remove: as you read it."),
        }),
      )
      .min(1)
      .max(MAX_APP_OPS),
    again: z.boolean().optional(),
  },
  run(input, context): ToolResult {
    const { app: appId, ops } = input;
    const { app, person } = reach(context, appId, "change");
    const { record, botId, taskId } = context;
    const { before, id: commandId } = repeated(context, "change_app_records", input);
    if (before !== undefined)
      return {
        text: "This very change was made already in this run, and nothing was changed again. If the person wants it once more, call it with again: true.",
        existed: true,
      };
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
    // Before the write: once it is in, someone else's bot can read it.
    record.passGoogleRead([taskId], app.id);
    const { receipt } = context.commit(
      "app.write.bot",
      {
        ...{ botId, appId, asked: person },
        ops: ops.map(({ op, collection, values, id, set, was, revision }, at) =>
          op === "add"
            ? { op, id: `${stem}-${String(at).padStart(2, "0")}`, collection, values: values ?? {} }
            : op === "update"
              ? { op, id, set, was }
              : { op, id, revision },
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
  jsx: z
    .string()
    .optional()
    .describe("The React component, as list_apps with making describes it."),
  html: z.string().optional().describe("Instead of jsx: plain HTML, with app.records(key)."),
  path: z.string().optional().describe("Instead: a .jsx, .tsx or .html file in your folder."),
  edits: z
    .array(z.object({ find: z.string().min(1), replace: z.string() }))
    .optional()
    .describe("Instead: changes to the source as it was last, each find in it once."),
};
const SAMPLE = z.record(z.string(), z.array(VALUES));
const CHECK = z
  .string()
  .max(4096)
  .optional()
  .describe(
    'Uses the app once: await fill("Weight", 190); await press("Log set"); await see("190");',
  );

type SourceGiven = z.infer<z.ZodObject<typeof SOURCE>>;
interface Source {
  kind: "jsx" | "html";
  source: string;
}

/** What a refused call was to make, so the next one says only what changes. By task and app. */
const drafts = new Map<string, Record<string, unknown> & Source>();
const MAX_DRAFTS = 50;
const draftKey = ({ taskId }: ToolContext, app = "") => `${taskId} ${app}`;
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
  if (ways !== 1) return refuse("Give exactly one of jsx, html, path or edits.");
  let made: Source;
  if (edits) {
    if (last === undefined) return refuse("There is no source here to edit yet. Give all of it.");
    let { source } = last;
    for (const { find, replace } of edits) {
      const times = source.split(find).length - 1;
      if (times !== 1)
        return refuse(
          `edits: ${JSON.stringify(find.slice(0, 80))} is in the source ${times === 0 ? "nowhere" : `${times} times`}. Nothing was changed.`,
        );
      source = source.replace(find, () => replace);
    }
    made = { kind: last.kind, source };
  } else if (path !== undefined) {
    if (!/\.(?:html?|[jt]sx)$/i.test(path)) return refuse("Use a .jsx, .tsx or .html file.");
    const source = new TextDecoder().decode(botFile(context, path, MAX_APP_SOURCE_BYTES));
    made = { kind: /\.html?$/i.test(path) ? "html" : "jsx", source };
  } else made = jsx === undefined ? { kind: "html", source: html! } : { kind: "jsx", source: jsx };
  return Buffer.byteLength(made.source) > MAX_APP_SOURCE_BYTES ? refuse(APP_SOURCE_BAD) : made;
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

/** Looks at the version before it is made: its document and pictures, or a refusal with all to put right. */
async function looked(
  context: ToolContext,
  { kind, source }: Source,
  collections: AppCollection[],
  { sample = {}, check }: { sample: AppSample | undefined; check: string | undefined },
) {
  const page = await compileSource(kind, source, true);
  const filled = Object.fromEntries(
    collections.map((each) => [each.key, sample[each.key] ?? standIns(each)]),
  );
  const given = { page, collections, sample: { ...sample, ...filled }, ...(check && { check }) };
  const { problems, png, unchecked } = await checkApp(given, context.signal);
  // The page's copy of a form has neither, which shows only once the person sends it.
  if (/\bnew FormData\b|(?:[tT]arget|form|current)\.reset\(\)/.test(source))
    problems.push(
      "The source uses FormData or reset(), which a form here hasn't got: keep what is typed in state, and set that.",
    );
  if (context.signal.aborted) return refuse("Cancelled.");
  if (problems.length > 0)
    return refuse(
      `Nothing was made yet. Put these right, then call this again with only edits and what else changes; the rest of the call is kept.\n- ${problems.join("\n- ")}`,
    );
  const told = unchecked
    ? `It was not checked: ${unchecked} Say so, and ask the person to tell you what looks wrong.`
    : "It passed the check. The picture shows it at 360 px, at 728 px in dark, and at 360 px empty: if something looks wrong, put it right with revise_app and edits.";
  return { page, told, ...(png !== undefined && { png }) };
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
  description:
    "Makes an app the person uses in this chat and can save: a small tool that keeps entries, such as a workout log, a budget or a packing list. First list_apps with making. One call writes, checks and shows it; do not preview or publish it otherwise. After a refusal give only what changes. Then say in a sentence what it does.",
  input: {
    name: z.string().max(APP_NAME_MAX_CHARS).optional().describe('Such as "Workout tracker".'),
    icon: z.enum(APP_ICONS).optional().describe("Needed, as tint is."),
    tint: z.enum(APP_TINTS).optional(),
    collections: COLLECTIONS.optional().describe("What it keeps."),
    ...SOURCE,
    sample: SAMPLE.optional().describe("Made-up entries by collection, for the check only."),
    check: CHECK,
  },
  async run(input, context) {
    askerOf(context);
    const key = draftKey(context);
    const last = drafts.get(key) as (typeof input & Source) | undefined;
    const version = sourceOf(input, last, context);
    const { name, icon, tint, collections = [], sample, check } = { ...last, ...input };
    const draft = { name, icon, tint, collections, sample, check, ...version };
    holdDraft(key, draft);
    const { record, botId, taskId } = context;
    const look = { name, icon, tint, ...version };
    const payload = { botId, taskId, ...look, collections: labelled(collections) };
    const { before } = repeated(context, "make_app", look);
    const app = before && record.view((state) => state.app(before.made[0]));
    if (app !== undefined) {
      drafts.delete(key);
      return { text: `Made already: ${app.name}, ${app.id}.`, title: app.name, existed: true };
    }
    const refused = context.refusal("app.make", payload);
    if (refused !== undefined) return refuse(refused);
    const shape = grown([], payload.collections);
    if ("refused" in shape) return refuse(shape.refused);
    const { page, told, png } = await looked(context, version, shape.collections, {
      sample,
      check,
    });
    // Words can have joined the turn while it was looked at.
    askerOf(context);
    const id = nextAskId(context, "make_app", look);
    const appId = done(context.commit("app.make", payload, id)).made[0]!;
    record.passGoogleRead([taskId], appId);
    drafts.delete(key);
    show(context, { id: appId, name: name! }, page);
    return {
      text: `Made ${name}, ${appId}. It is in this chat, where the person can use it and save it to Apps. ${told}`,
      title: name!,
      ...(png !== undefined && { png }),
    };
  },
});

export const reviseApp = defineTool({
  name: "revise_app",
  description:
    "A new version of an app you made, when the person wants the app itself changed. Read it with read_app first, and send edits. It keeps every entry. An app the person saved runs it once they accept.",
  input: {
    app: APP,
    note: z
      .string()
      .max(APP_NOTE_MAX_CHARS)
      .optional()
      .describe('What changes for the person: "Adds notes to each set."'),
    ...SOURCE,
    adds: COLLECTIONS.optional().describe(
      "New collections, or new fields under a collection's key. A required one needs a default.",
    ),
    sample: SAMPLE.optional(),
    check: CHECK,
  },
  async run(input, context) {
    const { app } = reach(context, input.app, "own");
    const { record, botId, taskId } = context;
    const key = draftKey(context, app.id);
    const last = drafts.get(key) as (typeof input & Source) | undefined;
    const base = record.view((state) => state.appVersion(app.id, newest(app)))!;
    const version = sourceOf(input, last, context, last ?? base);
    const { note, adds = [], sample, check } = { ...last, ...input };
    holdDraft(key, { note, adds, sample, check, ...version });
    // It takes the place of one that waits, and so brings what that one would add.
    const waiting = app.proposed === null ? undefined : grown(app.collections, base.adds);
    if (waiting && "refused" in waiting) return refuse(waiting.refused);
    const there = waiting?.collections ?? app.collections;
    const shape = grown(there, labelled(adds, there));
    if ("refused" in shape) return refuse(shape.refused);
    const all = waiting ? shape.collections : labelled(adds, there);
    const payload = { botId, appId: app.id, adds: all, ...version, note };
    const same = { app: app.id, ...version, note };
    if (repeated(context, "revise_app", same).before !== undefined) {
      drafts.delete(key);
      return { text: "Made already in this run.", title: app.name, existed: true };
    }
    if (!note?.trim()) return refuse("Give note: what changes for the person.");
    const refused = context.refusal("app.revise", payload);
    if (refused !== undefined) return refuse(refused);
    const { told, png } = await looked(context, version, shape.collections, { sample, check });
    // The bot's hold on the app, or whose words these are, can have changed meanwhile.
    reach(context, app.id, "own");
    record.passGoogleRead([taskId], app.id);
    done(context.commit("app.revise", payload, nextAskId(context, "revise_app", same)));
    drafts.delete(key);
    const now = record.view((state) => state.app(app.id))!;
    const how =
      now.proposed === null
        ? `Version ${now.version} of ${now.name} runs now.`
        : `Version ${now.proposed} of ${now.name} waits for the person to use it; until then the app stays as it is, and new fields can't be filled in.`;
    return { text: `${how} ${told}`, title: now.name, ...(png !== undefined && { png }) };
  },
});

export const APP_TOOLS: readonly Tool[] = [
  listApps,
  readAppTool,
  readAppRecords,
  changeAppRecords,
  makeApp,
  reviseApp,
];
