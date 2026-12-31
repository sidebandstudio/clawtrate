// Like a bot's Settings drafts, with a separate key for each pairing and sheet.
import { fieldsOf, sha256Hex, utf8Bytes } from "@clawtrate/core";
import { draftKeys, keptDraft, letGoTyped, storage, writeDraft } from "../kept-drafts.ts";
import type { EditorTarget, Left } from "./Editor.tsx";
import type { TeamPlace } from "../team-chat/schedule.ts";
import { knownZone, type Draft } from "./draft.ts";

export const routinePrefix = (on: string) => `engine:${on}|routine-form|`;
const home = (on: string, key: string) => routinePrefix(on) + key;
const LIMIT = 1024 * 1024;

// Keep the same sheet identity for cleanup, with an extra pair for a separate Create.
const createPrefix = (key: string) => key.slice(0, -1) + ',"create",';

export function createSlot(
  on: string,
  key: string,
  own: Left | null,
  command: string,
): string | null {
  const slot = own?.slot ?? key;
  const at = home(on, slot);
  try {
    const stored = storage().getItem("clawtrate.draft." + at);
    if (!stored || stored === "null" || stored === own?.written) return slot;
  } catch {
    // Don't send while an earlier, editable copy of this form might still be on disk.
    if (own?.written) return null;
  }
  letGoTyped(at);
  return createPrefix(key) + JSON.stringify(command) + "]";
}

export function endRoutineDraft(on: string, key: string): boolean {
  const at = home(on, key);
  writeDraft(at, "");
  if (keptDraft(at)) writeDraft(at, "null");
  letGoTyped(at);
  return !keptDraft(at) || keptDraft(at) === "null";
}

export function storeRoutine(on: string, key: string, left: Left): string | undefined {
  const { original, accepted, mine, opening, draft } = left;
  let missingFiles = left.missingFiles;
  // The engine has those of the message or the routine it was started from, whatever becomes of this.
  const started = left.mode.mode === "new" ? left.mode.from?.files : undefined;
  const strip = (d: Draft, base = original) => {
    if (!d.files?.length) return d;
    const had = [...(base?.files ?? []), ...(started ?? [])];
    const files = d.files.filter((f) => had.some((was) => was.id === f.id));
    if (files.length !== d.files.length) missingFiles = true;
    return { ...d, files };
  };
  // Keep the version seen before editing, without run history or access decisions.
  // Keep the team the person saw. A live chat may no longer have that team on restart.
  const place = left.mode.mode === "new" && left.mode.team;
  const row = {
    ...(place && {
      place: { taskId: place.taskId, team: { ...place.team, example: null, chatKey: null } },
    }),
    pending: !!left.commandId,
    commandId: left.commandId,
    original,
    accepted: accepted && {
      ...fieldsOf(accepted),
      textCut: accepted.textCut,
      payload: accepted.payload,
      updatedAt: accepted.updatedAt,
    },
    opening: strip(opening),
    draft: strip(draft),
    mine: mine && { base: mine.base, draft: strip(mine.draft, mine.base) },
    missingFiles,
    ...(left.uncheckedFiles && { uncheckedFiles: true }),
  };
  const body = JSON.stringify(row);
  if (body.length > LIMIT) return undefined;
  const at = home(on, key);
  const value = JSON.stringify({ ...row, v1: sha256Hex(utf8Bytes(body)) });
  if (keptDraft(at) !== value) writeDraft(at, value);
  // Changed back to what is there: an earlier refusal no longer counts.
  else letGoTyped(at);
  return keptDraft(at) === value ? value : undefined;
}

/** Only whole records from this version. A zone known on another system may be missing here. */
export function readRoutineDraft(on: string, key: string, mode: EditorTarget): Left | null {
  const regular = readAt(on, key, mode);
  if (regular) return regular;
  // The other window's unfinished draft comes first. Once it is finished, a Create
  // interrupted in this window can still be checked, never sent again on restart.
  const prefix = routinePrefix(on);
  for (const at of draftKeys(prefix + createPrefix(key))) {
    const slot = at.slice(prefix.length);
    const left = readAt(on, slot, mode);
    if (left) return left;
  }
  return null;
}

function readAt(on: string, key: string, mode: EditorTarget): Left | null {
  const raw = keptDraft(home(on, key));
  if (!raw || raw.length > LIMIT + 100) return null;
  try {
    const { v1, ...row } = JSON.parse(raw) as Left & { v1: string; place?: TeamPlace };
    if (v1 !== sha256Hex(utf8Bytes(JSON.stringify(row)))) return null;
    for (const d of [row.draft, row.opening, row.mine?.draft])
      if (d && d.tz !== "auto" && !knownZone(d.tz)) return null;
    if (row.place && mode.mode === "new") {
      if (
        row.place.team.leadBotId !== mode.botId ||
        row.draft.botId !== mode.botId ||
        (mode.team && mode.team.taskId !== row.place.taskId)
      )
        return null;
      mode = { ...mode, team: row.place };
    }
    if (mode.mode === "edit") {
      if (!row.accepted || row.draft.botId !== mode.routine.botId) return null;
      const { change: _change, files: _files, ...current } = mode.routine;
      row.accepted = { ...current, ...row.accepted };
    }
    return { ...row, slot: key, written: raw, mode, restored: true, save: { status: "idle" } };
  } catch {
    return null;
  }
}
