// `bot.update`'s `edit`: what a person added to and took off a bot's lists, put on the lists as the
// record has them when the command commits. So one that arrives late, sent again after a dropped
// connection, leaves what another device changed since.
import { allowedNamed } from "@clawtrate/agents";
import type { Payload } from "../types.ts";
import { BotError } from "./files.ts";
import type { BotRow } from "./record.ts";

/** Older callers send no binding. A supplied one must still belong to the edited bot. */
export function matchesRunsOn(row: BotRow | undefined, was: unknown): boolean {
  if (was === undefined) return true;
  if (!row || !was || typeof was !== "object") return false;
  const { agent, subscription } = was as Payload;
  return agent === row.agent && subscription === row.subscription;
}

const EDIT_SHAPE =
  "A bot's edit is { rules, askFirst, closedTo, allowed }: what to add and remove, of a list not also given whole.";

/** `value` as an object of `keys` alone. */
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> {
  const fits =
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key));
  if (!fits) throw new BotError("invalid", EDIT_SHAPE);
  return value as Record<string, unknown>;
}

function entries(value: unknown): unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new BotError("invalid", EDIT_SHAPE);
  return value;
}

/** `list` without what is removed, then what is added; one already there keeps its place. */
const edited = (list: readonly unknown[], { add, remove }: Record<string, unknown>): unknown[] => {
  const gone = entries(remove);
  return [...new Set([...list.filter((each) => !gone.includes(each)), ...entries(add)])];
};

/**
 * `payload` with each list its `edit` names given whole, as `row` has it with the edit made, so it
 * is checked and kept as a list given whole is, its limits too. Rules' `writeOnly` is one setting:
 * the edit's replaces it, and null takes it away. A bot closed to every other stays so.
 */
export function withEdit(row: BotRow | undefined, payload: Payload): Payload {
  if (!("edit" in payload)) return payload;
  const { edit: given, ...rest } = payload;
  const edit = fields(given, ["rules", "askFirst", "closedTo", "allowed"]);
  if (Object.keys(edit).some((key) => key in rest)) throw new BotError("invalid", EDIT_SHAPE);
  if (row === undefined) return rest;
  if (edit.rules !== undefined) {
    const change = fields(edit.rules, ["add", "remove", "writeOnly"]);
    const writeOnly =
      change.writeOnly === undefined ? row.rules?.writeOnly : (change.writeOnly ?? undefined);
    rest.rules = {
      deny: edited(row.rules?.deny ?? [], change),
      ...(writeOnly !== undefined && { writeOnly }),
    };
  }
  if (edit.askFirst !== undefined)
    rest.askFirst = edited(row.askFirst, fields(edit.askFirst, ["add", "remove"]));
  if (edit.closedTo !== undefined) {
    const change = fields(edit.closedTo, ["add", "remove"]);
    const list = edited(row.closedTo === "all" ? [] : (row.closedTo ?? []), change);
    rest.closedTo = row.closedTo === "all" ? "all" : list;
  }
  if (edit.allowed !== undefined) {
    const gone = entries(fields(edit.allowed, ["remove"]).remove);
    const named = gone.flatMap((one) => allowedNamed(row.allowed, one));
    rest.allowed = row.allowed.filter((each) => !named.includes(each));
  }
  return rest;
}
