// What an app's records can hold (`apps.ts`). An app has one shape, and it only grows: a revision
// adds collections, fields and choices, and no field ever goes or changes its type. So no version of
// the page, a newer one or an older one, can lose or misread a record.
import { isDeepStrictEqual } from "node:util";
import type { Payload } from "../types.ts";
import {
  APP_FIELD_TYPES,
  APP_TEXT_MAX_CHARS,
  hasForbiddenControlCharacter,
  MAX_APP_COLLECTIONS,
  MAX_APP_FIELDS,
  MAX_APP_RECORD_BYTES,
  NOT_ONE_LINE,
  type AppCollection,
  type AppField,
  type AppFieldType,
  type AppValue,
  type AppValues,
} from "../wire/frames.ts";

const KEY = /^[a-z][a-zA-Z0-9]{0,39}$/;
/** What a page reads on every record beside its values. */
const TAKEN = new Set(["id", "createdAt", "updatedAt", "by"]);
const LABEL_MAX_CHARS = 60;
const OPTION_MAX_CHARS = 100;
const MAX_OPTIONS = 100;
const SHAPE_MAX_BYTES = 64 * 1024;

export const APP_SHAPE_BAD =
  "An app's collections are a list, each with a key, a label, one (what one entry is called) and its fields.";
export const APP_KEY_BAD =
  "A key starts with a small letter and has at most 40 letters and digits, such as startedAt. It can't be id, createdAt, updatedAt, by or a word JavaScript keeps for objects.";
export const APP_COLLECTIONS_FULL = `An app has at most ${MAX_APP_COLLECTIONS} collections.`;
export const APP_FIELDS_FULL = `A collection has at most ${MAX_APP_FIELDS} fields.`;
export const APP_SHAPE_LARGE = "The app's collections are too large. Use fewer fields or choices.";
export const APP_RECORD_LARGE = `One entry holds at most ${MAX_APP_RECORD_BYTES / 1024} KB.`;

export const isObject = (value: unknown): value is Payload =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A text of one line as given, trimmed; undefined for an empty one or one over `max` characters. */
export function oneLine(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text === "" || text.length > max || NOT_ONE_LINE.test(text) ? undefined : text;
}

const isKey = (key: unknown): key is string =>
  typeof key === "string" && KEY.test(key) && !(key in Object.prototype);

const isDay = (text: string): boolean => {
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) return false;
  const day = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(text);
};

const TYPE_WORDS: Record<AppFieldType, string> = {
  text: `text of at most ${APP_TEXT_MAX_CHARS} characters`,
  number: "a number",
  yesno: "true or false",
  date: "a day that exists, written YYYY-MM-DD",
  time: "a time in milliseconds since 1970",
  choice: "one of its choices",
};

export const FITS: Record<
  AppFieldType,
  (value: unknown, field: Pick<AppField, "options">) => boolean
> = {
  text: (value) =>
    typeof value === "string" &&
    value.length <= APP_TEXT_MAX_CHARS &&
    !hasForbiddenControlCharacter(value),
  number: Number.isFinite,
  yesno: (value) => typeof value === "boolean",
  date: (value) => typeof value === "string" && isDay(value),
  // The furthest a JavaScript date reaches.
  time: (value) => Number.isSafeInteger(value) && Math.abs(value as number) <= 8.64e15,
  choice: (value, { options }) => typeof value === "string" && options!.includes(value),
};

const blank = (value: unknown): boolean =>
  value === null || (typeof value === "string" && value.trim() === "");

/** Why the field can't hold `value`, in words that never repeat it: a record's values are private. */
function unfit(field: AppField, value: unknown): string | undefined {
  if (field.required && blank(value)) return `${field.label} is needed.`;
  if (value === null || FITS[field.type](value, field)) return undefined;
  return `${field.label} must be ${TYPE_WORDS[field.type]}.`;
}

/** One field as a new or grown collection has it, or why it is refused. */
function grownField(
  given: unknown,
  was: AppField | undefined,
  where: { label: string; isNew: boolean },
): AppField | { refused: string } {
  if (!isObject(given) || !isKey(given.key) || TAKEN.has(given.key))
    return { refused: APP_KEY_BAD };
  const { key } = given;
  const label = oneLine(given.label ?? was?.label, LABEL_MAX_CHARS);
  if (label === undefined)
    return { refused: `The field ${key} needs a label of at most ${LABEL_MAX_CHARS} characters.` };
  const type = (given.type ?? was?.type) as AppFieldType;
  if (!APP_FIELD_TYPES.includes(type))
    return { refused: `The field ${key} needs a type: ${APP_FIELD_TYPES.join(", ")}.` };
  if (was !== undefined && was.type !== type) {
    return {
      refused: `${was.label} in ${where.label} is a ${was.type} field, and a field keeps its type so every entry stays readable. Add a new field with another key instead.`,
    };
  }
  let options: string[] | undefined;
  if (type === "choice") {
    const named: unknown = given.options ?? was?.options;
    const read = Array.isArray(named) ? named.map((each) => oneLine(each, OPTION_MAX_CHARS)) : [];
    // A choice left out stays, as entries have it.
    options = [...new Set([...(was?.options ?? []), ...(read as string[])])];
    if (options.length === 0 || options.length > MAX_OPTIONS || read.includes(undefined)) {
      return {
        refused: `The choice field ${key} needs options: 1 to ${MAX_OPTIONS} texts of at most ${OPTION_MAX_CHARS} characters.`,
      };
    }
  }
  const required = was?.required || given.required === true;
  const fallback = given.default === undefined ? was?.default : given.default;
  const field: AppField = {
    ...{ key, label, type },
    ...(required && { required }),
    ...(options && { options }),
    ...(fallback !== undefined && { default: fallback as AppValue }),
  };
  if (fallback !== undefined) {
    const why = unfit(field, fallback);
    if (why !== undefined) return { refused: `The default of ${key} doesn't fit: ${why}` };
    // Older entries read as the default they were first given.
    if (was?.default !== undefined && !isDeepStrictEqual(was.default, fallback))
      return {
        refused: `${was.label} in ${where.label} has a default already. Leave it as it is.`,
      };
  } else if (required && !where.isNew && !was?.required) {
    return {
      refused: `${label} in ${where.label} is required now, so it needs a default for the entries written without it.`,
    };
  }
  return field;
}

/**
 * The app's collections with `adds`, or why they are refused: new collections, and those there are
 * by their key, with new fields or changed ones. What `adds` leaves out stays as it is.
 */
export function grown(
  before: readonly AppCollection[],
  adds: unknown,
): { collections: AppCollection[] } | { refused: string } {
  if (!Array.isArray(adds)) return { refused: APP_SHAPE_BAD };
  const collections = [...before];
  const named = new Set<unknown>();
  for (const given of adds as unknown[]) {
    if (!isObject(given) || !Array.isArray(given.fields ?? [])) return { refused: APP_SHAPE_BAD };
    const { key } = given;
    if (!isKey(key)) return { refused: APP_KEY_BAD };
    if (named.has(key)) return { refused: `The collection ${key} is there twice.` };
    named.add(key);
    const at = collections.findIndex((each) => each.key === key);
    const was = collections[at];
    const label = oneLine(given.label ?? was?.label, LABEL_MAX_CHARS);
    const one = oneLine(given.one ?? was?.one, LABEL_MAX_CHARS);
    if (label === undefined || one === undefined) return { refused: APP_SHAPE_BAD };
    const fields = [...(was?.fields ?? [])];
    const fieldsNamed = new Set<string>();
    for (const each of (given.fields ?? []) as unknown[]) {
      const place = fields.findIndex((field) => isObject(each) && field.key === each.key);
      const field = grownField(each, fields[place], { label, isNew: was === undefined });
      if ("refused" in field) return field;
      if (fieldsNamed.has(field.key))
        return { refused: `The field ${field.key} is in ${label} twice.` };
      fieldsNamed.add(field.key);
      if (place === -1) fields.push(field);
      else fields[place] = field;
    }
    if (fields.length === 0) return { refused: `${label} needs at least one field.` };
    if (fields.length > MAX_APP_FIELDS) return { refused: APP_FIELDS_FULL };
    const collection = { key, label, one, fields };
    if (at === -1) collections.push(collection);
    else collections[at] = collection;
  }
  if (collections.length > MAX_APP_COLLECTIONS) return { refused: APP_COLLECTIONS_FULL };
  if (Buffer.byteLength(JSON.stringify(collections)) > SHAPE_MAX_BYTES)
    return { refused: APP_SHAPE_LARGE };
  return { collections };
}

/** A record's values as they are read: a field it was written without has its default, or null. */
export const filled = (
  { fields }: AppCollection,
  values: AppValues,
  defaulted?: string[],
): AppValues =>
  Object.fromEntries(
    fields.map((field): [string, AppValue] => {
      const kept = Object.hasOwn(values, field.key) ? values[field.key]! : undefined;
      const absent = defaulted
        ? defaulted.includes(field.key)
        : kept === undefined || (field.required && blank(kept));
      return [field.key, (absent ? field.default : kept) ?? null];
    }),
  );

/** The fields of `given`, each checked, or why one is refused. */
export function fitting(
  collection: AppCollection,
  given: unknown,
  op: "add" | "update",
): { values: AppValues } | { refused: string } {
  const { label, fields } = collection;
  const known = fields.map((field) => field.key);
  if (!isObject(given) || !Object.keys(given).every((key) => known.includes(key)))
    return { refused: `An entry in ${label} has only these fields: ${known.join(", ")}.` };
  const values: AppValues = {};
  for (const field of fields) {
    if (!Object.hasOwn(given, field.key)) continue;
    const value = given[field.key];
    if (
      op === "add" &&
      value === "" &&
      !field.required &&
      (field.type === "number" || field.type === "date")
    )
      continue;
    const why = unfit(field, value);
    if (why !== undefined) return { refused: why };
    // JSON has no -0, so the value kept is the value compared later.
    values[field.key] = (value === 0 ? 0 : value) as AppValue;
  }
  return { values };
}

/** Every value of a new record, or of one as an update leaves it, or why it is refused. */
export function whole(
  collection: AppCollection,
  given: AppValues,
): { values: AppValues } | { refused: string } {
  const values = filled(collection, given);
  const missing = collection.fields.find((field) => field.required && blank(values[field.key]));
  if (missing !== undefined) return { refused: `${missing.label} is needed.` };
  return Buffer.byteLength(JSON.stringify(given)) > MAX_APP_RECORD_BYTES
    ? { refused: APP_RECORD_LARGE }
    : { values: given };
}
