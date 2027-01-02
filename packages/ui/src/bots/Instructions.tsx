// A bot's instructions (F-040; bots.md section 25), as its Settings' Instructions pages edit them:
// its AGENTS.md (how it works) and SOUL.md (its personality), read from the gateway and edited
// apart from its memory. Each file is saved on its own, held to the hash it was read with, and
// says what its own read-back showed. A file changed elsewhere is shown, never overwritten unless
// the person chooses "Save mine over it". What the person typed stays, by gateway and bot, on this
// device the way a message draft does (a closed window and a reload included), until it is saved,
// they choose to drop it, or the bot is deleted: leaving the page asks nothing.

import {
  instructionContent,
  randomId,
  instructionsTooLong,
  MAX_INSTRUCTION_EDIT_BYTES,
  utf8Bytes,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
  type InstructionFile,
  type InstructionRead,
  type InstructionWrite,
} from "@clawtrate/core";
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { botListStamp, editStamp, sameShown, type ShownStamp } from "../stamp.ts";
import { atStart, engineMachine } from "../format.ts";
import { storedNames } from "../kept-drafts.ts";
import { folderWords } from "../live.ts";
import { holdWords } from "../unsent-here.ts";
import { HOW_IT_WORKS, PERSONALITY } from "./settings-sections.ts";

/** What each file is called when its save or change is said aloud: what it is, not its file name. */
export const FILE_TITLE: Record<InstructionFile, string> = {
  "AGENTS.md": HOW_IT_WORKS,
  "SOUL.md": PERSONALITY,
};

/**
 * Where the files are, in words: the machine by its name; without one, the bot's computer on the
 * engine and the gateway on a gateway. `where` goes mid-sentence, `Where` starts one, and `theirs`
 * is the button that takes the file as it is there.
 */
export function placeOf(engine: boolean, on: string | undefined) {
  if (on !== undefined) return { where: on, Where: atStart(on), theirs: `Use ${on}'s` };
  return engine
    ? { where: "the bot's computer", Where: "The bot's computer", theirs: "Use the computer's" }
    : { where: "the gateway", Where: "The gateway", theirs: "Use the gateway's" };
}

/** A file's draft: the text typed, and the read it was typed over. */
type Draft = {
  text: string;
  base: InstructionRead;
  createdAt?: number;
  keptAt?: number;
  edit?: string;
};
type Drafts = Partial<Record<InstructionFile, Draft>>;
// The first draft uses the file name as before. Only conflicting edits need another slot.
type Copies = Record<string, Draft>;
/**
 * What the person typed, by gateway and bot, in memory and, where the browser allows it, in its
 * storage beside the message drafts, until each is saved or dropped or its bot or computer goes.
 * Nothing writes it to the gateway but Save.
 */
// A failed edit is ours until saved. A failed adoption or removal belongs only to the copy we found.
type Pending = { draft: Draft | null; onlyFor?: string; replaces?: Draft };
const kept = new Map<string, Record<string, Pending>>();
const STORED = "clawtrate.instructions-draft.";
// Older apps treat everything after the newline as the id and delete drafts for unlisted ids.
// Keep the creation time in each file's draft so those apps still find the same two files.
const draftKey = (gatewayId: string | null, botId: string) => `${gatewayId ?? ""}\n${botId}`;
/** A file's stored draft, only in the shape this page wrote it. */
const storedDraft = (name: InstructionFile, value: unknown): value is Draft => {
  const draft = value as Partial<Draft> | null;
  return (
    typeof draft?.text === "string" &&
    draft.base?.name === name &&
    typeof draft.base.text === "string"
  );
};
function keptOf(key: string): Copies | undefined {
  const drafts: Copies = {};
  const pending = kept.get(key);
  let stored: Record<string, unknown> | undefined;
  try {
    stored = JSON.parse(localStorage.getItem(STORED + key) ?? "{}") ?? {};
  } catch {
    // Storage may be unavailable. This page still has its own changes.
  }
  for (const slot of new Set([...Object.keys(pending ?? {}), ...Object.keys(stored ?? {})])) {
    const [name] = slot.split("/");
    if (name !== "AGENTS.md" && name !== "SOUL.md") continue;
    const disk = stored?.[slot];
    const from = pending?.[slot]?.onlyFor;
    if (stored && pending && from !== undefined && from !== JSON.stringify(disk))
      delete pending[slot];
    const local = pending?.[slot];
    // Leave another window's copy in its real slot. Only our unwritten edit can move.
    if (
      pending &&
      local?.draft &&
      from === undefined &&
      storedDraft(name, disk) &&
      (!local.replaces ||
        JSON.stringify(local.replaces) !== JSON.stringify(bound(disk, local.replaces.createdAt)))
    ) {
      const own = `${name}/${randomId()}`;
      pending[own] = { draft: local.draft };
      delete pending[slot];
      drafts[own] = local.draft;
      drafts[slot] = disk;
    } else {
      const value = local ? local.draft : disk;
      if (storedDraft(name, value)) drafts[slot] = value;
    }
  }
  return Object.keys(drafts).length ? drafts : undefined;
}
function store(key: string, drafts: Copies | null): boolean {
  /** A quit would lose it, and asks (#6988). */
  let stored = true;
  try {
    if (drafts) localStorage.setItem(STORED + key, JSON.stringify(drafts));
    else localStorage.removeItem(STORED + key);
  } catch {
    // Storage may be unavailable. The draft still lives for this page.
    stored = false;
  }
  const [engineId, botId] = key.split("\n");
  holdWords(`engine:${engineId}|instructions:${botId}`, !stored && drafts !== null);
  return stored;
}
/** Who is told when a bot's kept drafts change (the "Draft" on its Settings rows). */
const watchers = new Set<() => void>();
const told = () => {
  for (const watcher of watchers) watcher();
};
// Only an unbound draft compares this device's clock with the bot's computer.
const CLOCK_ALLOWANCE = 24 * 60 * 60_000;

/** Keep a draft with the bot that was there when it was typed. Older versions kept no
 * time of their own. The file's modification time says nothing about when we typed. */
function bound(draft: Draft, createdAt?: number): Draft | undefined {
  if (draft.createdAt === createdAt) return draft;
  if (
    draft.createdAt === undefined &&
    createdAt !== undefined &&
    (typeof draft.keptAt !== "number" || draft.keptAt + CLOCK_ALLOWANCE >= createdAt)
  )
    return { ...draft, createdAt };
}

function draftsFor(key: string, createdAt?: number, saved = keptOf(key)): Copies | undefined {
  if (!saved) return undefined;
  const drafts: Copies = {};
  for (const [name, draft] of Object.entries(saved)) {
    const copy = bound(draft, createdAt);
    if (copy) drafts[name] = copy;
  }
  return Object.keys(drafts).length ? drafts : undefined;
}

function opening(key: string, createdAt?: number): Drafts {
  const shown: Drafts = {};
  for (const draft of Object.values(draftsFor(key, createdAt) ?? {}))
    shown[draft.base.name] ??= draft;
  return shown;
}

function slotOf(drafts: Copies, shown: Draft | undefined) {
  if (!shown) return;
  const expected = JSON.stringify(shown);
  return Object.keys(drafts).find((slot) => JSON.stringify(drafts[slot]) === expected);
}

function replaceDrafts(key: string, drafts: Copies | undefined, changed: string | Copies) {
  if (store(key, drafts ?? null)) kept.delete(key);
  else {
    const pending = kept.get(key) ?? {};
    if (typeof changed === "string") pending[changed] = { draft: drafts?.[changed] ?? null };
    else {
      for (const [name, before] of Object.entries(changed)) {
        if (before === drafts?.[name]) continue;
        pending[name] = {
          ...(pending[name] ?? { onlyFor: JSON.stringify(before) }),
          draft: drafts?.[name] ?? null,
        };
      }
    }
    kept.set(key, pending);
  }
}

/** A save, cancellation or return to the original text retires only this editor's edit.
 * A write that failed here may be hiding another window's successful one. */
function release(key: string, previous: Draft | undefined, createdAt?: number) {
  if (!previous || previous.text === previous.base.text) return;
  let expected = previous;
  const pending = kept.get(key);
  const own =
    pending &&
    Object.keys(pending).find(
      (slot) => JSON.stringify(pending[slot]?.draft) === JSON.stringify(previous),
    );
  if (pending && own) {
    const replaces = pending[own]?.replaces;
    if (replaces) expected = replaces;
    delete pending[own];
    if (!Object.keys(pending).length) {
      kept.delete(key);
      const [engineId, botId] = key.split("\n");
      holdWords(`engine:${engineId}|instructions:${botId}`, false);
    }
  }
  try {
    const stored = JSON.parse(localStorage.getItem(STORED + key) ?? "{}") as Copies;
    const drafts = draftsFor(key, createdAt, stored) ?? {};
    const slot = slotOf(drafts, expected);
    if (slot) {
      const before = JSON.stringify(stored[slot]);
      delete stored[slot];
      try {
        if (Object.keys(stored).length) localStorage.setItem(STORED + key, JSON.stringify(stored));
        else localStorage.removeItem(STORED + key);
      } catch {
        // Retry the removal on the next write only if this exact copy is still there.
        kept.set(key, {
          ...kept.get(key),
          [slot]: { draft: null, onlyFor: before, replaces: expected },
        });
      }
    }
  } catch {
    // Leave an unreadable copy alone.
  }
  told();
}

function keep(
  key: string,
  name: InstructionFile,
  draft: Draft,
  previous: Draft | undefined,
  createdAt?: number,
): Draft {
  if (draft.text === draft.base.text) {
    release(key, previous, createdAt);
    return draft;
  }
  // Only the bot list can retire a draft bound to a different creation of this bot.
  const saved = keptOf(key) ?? {};
  const drafts = { ...saved, ...draftsFor(key, createdAt, saved) };
  const slot = slotOf(drafts, previous) ?? (drafts[name] ? `${name}/${randomId()}` : name);
  const before = drafts[slot];
  const replaces = kept.get(key)?.[slot]?.replaces ?? before;
  const edit = {
    ...draft,
    edit: randomId(),
    ...(createdAt === undefined ? { keptAt: Date.now() } : { createdAt }),
  };
  drafts[slot] = edit;
  replaceDrafts(key, drafts, slot);
  const failed = kept.get(key)?.[slot];
  // A run of failed writes may leave our last successful edit on disk.
  if (failed && replaces) failed.replaces = replaces;
  if (!before) told();
  return edit;
}

/** Bind older drafts on the first list, even for bots whose Settings are never opened. */
export function adoptInstructions(
  engineId: string,
  bots: readonly Pick<Bot, "id" | "createdAt">[],
): void {
  let changed = false;
  for (const { id, createdAt } of bots) {
    if (createdAt === undefined) continue;
    const key = draftKey(engineId, id);
    const saved = keptOf(key);
    if (!saved || Object.values(saved).every((draft) => draft.createdAt === createdAt)) continue;
    replaceDrafts(key, draftsFor(key, createdAt, saved), saved);
    changed = true;
  }
  if (changed) told();
}

/** Drops what was typed for a deleted bot, so no later bot of its id opens on it. */
export function forgetInstructions(gatewayId: string | null, botId: string): void {
  const key = draftKey(gatewayId, botId);
  kept.delete(key);
  store(key, null);
  told();
}
/** Drops what was typed for every bot of an engine, as its computer is removed, but those `there`. */
export function forgetInstructionsOf(
  gatewayId: string | null,
  there: (botId: string) => boolean = () => false,
): void {
  const start = draftKey(gatewayId, "");
  const goes = (key: string) => key.startsWith(start) && !there(key.slice(start.length));
  for (const key of [...kept.keys()])
    if (goes(key)) {
      kept.delete(key);
      store(key, null);
    }
  try {
    const names = Array.from(
      { length: localStorage.length },
      (_, at) => localStorage.key(at) ?? "",
    );
    for (const name of names)
      if (name.startsWith(STORED) && goes(name.slice(STORED.length))) localStorage.removeItem(name);
  } catch {
    // Storage may be unavailable: then none is kept there.
  }
  told();
}
/** Whether this bot has text typed and not saved: in `file`, or in either file. */
export const hasUnsaved = (
  gatewayId: string | null,
  botId: string,
  file?: InstructionFile,
  createdAt?: number,
) => {
  const drafts = draftsFor(draftKey(gatewayId, botId), createdAt);
  return file
    ? Object.values(drafts ?? {}).some((draft) => draft.base.name === file)
    : drafts !== undefined;
};
/** `hasUnsaved`, of any bot of an engine. */
export const anyUnsaved = (gatewayId: string): boolean => {
  const stored = storedNames(STORED).map((name) => name.slice(STORED.length));
  return [...kept.keys(), ...stored].some(
    (key) => key.startsWith(draftKey(gatewayId, "")) && keptOf(key) !== undefined,
  );
};
const watch = (change: () => void) => {
  watchers.add(change);
  globalThis.addEventListener?.("storage", change);
  return () => {
    watchers.delete(change);
    globalThis.removeEventListener?.("storage", change);
  };
};
/** `hasUnsaved`, drawn again as soon as a draft starts or ends. */
export function useHasUnsaved(
  gatewayId: string | null,
  bot: Pick<Bot, "id" | "createdAt"> | undefined,
  file?: InstructionFile,
): boolean {
  return useSyncExternalStore(
    watch,
    () => bot !== undefined && hasUnsaved(gatewayId, bot.id, file, bot.createdAt),
  );
}

/** What a file's last save or check came to, said in its sheet. */
type Outcome =
  /** `hash` is the file as it was saved: another device may write it again since. */
  | { kind: "written"; hash: string }
  | { kind: "changed"; now: InstructionRead; again: boolean }
  | { kind: "unknown"; error: string }
  | { kind: "failed"; error: string };

/** Only a complete file, including Clawtrate's section, can confirm a save. */
const matchesDraft = (now: InstructionRead, { base, text }: Draft) =>
  now.name === base.name &&
  !now.missing &&
  !now.tooLong &&
  instructionContent(now, now.text) === instructionContent(base, text);

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * A bot's two instruction files as one editor works on them: the reads, what the person typed
 * (kept by gateway and bot, as `keep` keeps it), and each file's save and what it came to. The
 * bot's Settings' Instructions pages edit through it.
 */
export function useInstructionsEditor({
  botId,
  file: shownFile,
  connection,
  visible,
  announce,
}: {
  botId: string;
  file: InstructionFile;
  connection: ConnectionState;
  visible: boolean;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const online = connection.status === "connected";
  const bot = state.bots.find((each) => each.id === botId);
  const createdAt = bot?.createdAt;
  const missing = folderWords(bot);
  // On the engine, the machine the bot lives on, named where the gateway was.
  const on = engineMachine(connection);
  const place = placeOf(connection.engine === true, on);
  // Where the page was read: the bot list's own read (below, which one). Every read and save goes
  // there only, and a save checks at its press that the bot list shown is still that read
  // (`editStamp`). With none, nothing is offered.
  const listed = botListStamp(connection, state.discovery);
  const [opened, setOpened] = useState<ShownStamp | null>(() => listed);
  const stamp = useMemo<GatewayStamp | null>(
    () =>
      opened && opened.gatewayId !== null
        ? { gatewayId: opened.gatewayId, target: opened.target }
        : null,
    [opened],
  );
  const admin = connection.canManage;
  const canEdit = online && admin && stamp !== null;
  // Below admin the reason is given; with no read of the live connection's bot list, none is.
  const needsAdmin = online && !admin && stamp !== null;
  const key = draftKey(opened?.gatewayId ?? null, botId);
  const [reads, setReads] = useState<InstructionRead[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [drafts, setDrafts] = useState<Drafts>(() => opening(key, createdAt));
  const [outcomes, setOutcomes] = useState<Partial<Record<InstructionFile, Outcome>>>({});
  const [saving, setSaving] = useState(false);
  // Read again when its job or instructions change, by the bot or on any device.
  const instructionsRev = bot?.instructionsRev ?? 0;
  // An answer counts only while this page stands.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // Saves written so far: a read that began before the last one may hold the text it replaced, so
  // the files are read again.
  const saves = useRef(0);
  // Reads and saves settle only the draft they started with.
  const revisions = useRef<Partial<Record<InstructionFile, number>>>({});
  const setDraft = (name: InstructionFile, draft: Draft) => {
    revisions.current[name] = (revisions.current[name] ?? 0) + 1;
    const copy = keep(key, name, draft, drafts[name], createdAt);
    setDrafts((current) => ({ ...current, [name]: copy }));
  };
  const nextCopy = () => {
    const copies = draftsFor(key, createdAt) ?? {};
    const slots = Object.keys(copies).filter((slot) => copies[slot]!.base.name === shownFile);
    if (slots.length < 2) return;
    const shown = slotOf(copies, drafts[shownFile]);
    if (shown) return copies[slots[(slots.indexOf(shown) + 1) % slots.length]!];
  };
  const more = useSyncExternalStore(
    watch,
    () => !!nextCopy(),
    () => false,
  );
  const nextDraft = () => {
    const next = nextCopy();
    if (!next) return false;
    revisions.current[shownFile] = (revisions.current[shownFile] ?? 0) + 1;
    setDrafts((current) => ({ ...current, [shownFile]: next }));
    setOutcomes((current) => ({ ...current, [shownFile]: undefined }));
    return true;
  };
  const settleSaved = (now: InstructionRead) => {
    const file = now.name;
    setDraft(file, { text: now.text, base: now });
    setOutcomes((current) => ({ ...current, [file]: { kind: "written", hash: now.hash } }));
  };
  // A lost reply may leave a draft whose whole text is already on the computer.
  const settleRead = useEffectEvent(
    (files: InstructionRead[], started: typeof revisions.current) => {
      if (saving) return;
      for (const now of files) {
        const draft = drafts[now.name];
        if (
          !draft ||
          draft.text === draft.base.text ||
          started[now.name] !== revisions.current[now.name]
        )
          continue;
        if (matchesDraft(now, draft)) settleSaved(now);
      }
    },
  );
  useEffect(() => {
    if (!online || !visible || !stamp || missing) return;
    let active = true;
    const began = saves.current;
    const started = { ...revisions.current };
    bridge
      .invoke({ type: "readBotInstructions", botId, stamp })
      .then((files) => {
        if (!active) return;
        if (saves.current !== began) return setRevision((n) => n + 1);
        setReads(files);
        setReadError(null);
        settleRead(files, started);
        // A file shows what was read now, unless text typed in it waits to be saved: that stays,
        // held to the read it was typed on.
        setDrafts((current) => {
          const typed = Object.entries(current).filter(
            ([, draft]) => draft.text !== draft.base.text,
          );
          return typed.length === Object.keys(current).length ? current : Object.fromEntries(typed);
        });
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (saves.current !== began) setRevision((n) => n + 1);
        else setReadError(errorText(error));
      });
    return () => {
      active = false;
    };
  }, [bridge, botId, stamp, online, visible, revision, missing, instructionsRev]);

  const draftOf = (read: InstructionRead): Draft =>
    drafts[read.name] ?? { text: read.text, base: read };
  const tooLongErrorOf = (base: InstructionRead, text: string): string | null => {
    if (base.tooLong) return null;
    const bytes = utf8Bytes(instructionContent(base, text)).length;
    return bytes > MAX_INSTRUCTION_EDIT_BYTES
      ? instructionsTooLong(bytes, MAX_INSTRUCTION_EDIT_BYTES)
      : null;
  };
  const changed = (reads ?? []).filter((read) => {
    const draft = draftOf(read);
    return !draft.base.tooLong && draft.text !== draft.base.text;
  });
  // The page takes the live connection's bot list read when it has none, and a newer one (after
  // admin access was granted, say) while nothing typed waits to be saved; text typed on one read
  // is only ever sent on that read.
  const unsaved = changed.length > 0;
  useEffect(() => {
    if (listed === null || saving) return;
    if (opened !== null && (sameShown(opened, listed) || unsaved)) return;
    setOpened(listed);
    if (opened?.gatewayId !== listed.gatewayId)
      setDrafts(opening(draftKey(listed.gatewayId, botId), createdAt));
  }, [opened, listed, botId, createdAt, saving, unsaved]);

  /** Save one file over `base`, and say what its read-back showed. */
  const saveFile = async (
    file: InstructionFile,
    text: string,
    base: InstructionRead,
    again: boolean,
  ) => {
    const tooLong = tooLongErrorOf(base, text);
    if (tooLong !== null) {
      setOutcomes((current) => ({ ...current, [file]: { kind: "failed", error: tooLong } }));
      return false;
    }
    const started = revisions.current[file];
    let result: InstructionWrite;
    try {
      // Sent nothing unless the bot list shown is still the read the page opened on.
      const at = editStamp(state, opened!);
      result = await bridge.invoke({
        type: "writeBotInstruction",
        botId,
        name: file,
        content: instructionContent(base, text),
        expectedHash: base.hash,
        stamp: at,
      });
    } catch (error) {
      if (!live.current || started !== revisions.current[file]) return false;
      setOutcomes((current) => ({
        ...current,
        [file]: { kind: "failed", error: errorText(error) },
      }));
      return false;
    }
    if (!live.current || started !== revisions.current[file]) return false;
    if (
      result.outcome === "written" ||
      (result.outcome === "changed" && matchesDraft(result.file, { base, text }))
    ) {
      saves.current += 1;
      const saved = result.file;
      // The file as it is now, which Cancel puts back.
      setReads((current) => current && current.map((each) => (each.name === file ? saved : each)));
      settleSaved(saved);
      return true;
    }
    if (result.outcome === "changed") {
      // A read already on its way cannot dismiss this newer warning.
      revisions.current[file] = (started ?? 0) + 1;
      setOutcomes((current) => ({
        ...current,
        [file]: { kind: "changed", now: result.file, again },
      }));
      announce(`${FILE_TITLE[file]}: changed on ${place.where}`);
      return false;
    }
    setOutcomes((current) => ({ ...current, [file]: { kind: "unknown", error: result.error } }));
    announce(`${FILE_TITLE[file]}: couldn't check`);
    return false;
  };

  /** Check again: only reads. The file holds the person's text, is as before, or is another's. */
  const checkAgain = async (file: InstructionFile) => {
    if (!stamp) return;
    const started = revisions.current[file] ?? 0;
    try {
      const files = await bridge.invoke({ type: "readBotInstructions", botId, stamp });
      // Text typed while the read was out is kept: the answer was for the draft before it.
      if (!live.current || (revisions.current[file] ?? 0) !== started) return;
      const now = files.find((each) => each.name === file)!;
      const draft = drafts[file];
      setReads(files);
      if (draft && matchesDraft(now, draft)) {
        settleSaved(now);
      } else if (draft && now.hash !== draft.base.hash) {
        setOutcomes((current) => ({ ...current, [file]: { kind: "changed", now, again: false } }));
      } else setOutcomes((current) => ({ ...current, [file]: undefined }));
    } catch (error) {
      if (live.current)
        setOutcomes((current) => ({
          ...current,
          [file]: { kind: "unknown", error: errorText(error) },
        }));
    }
  };

  /** Save one file alone, as Save saves each changed one. */
  const saveOne = async (file: InstructionFile) => {
    const read = changed.find((each) => each.name === file);
    if (saving || !canEdit || !read || outcomes[file]?.kind === "changed") return;
    setSaving(true);
    const draft = draftOf(read);
    const done = await saveFile(file, draft.text, draft.base, false);
    if (!live.current) return;
    setSaving(false);
    if (done) announce(`${FILE_TITLE[file]} saved`);
  };
  /** Drop what was typed in one file: it shows the file as last read. */
  const discard = (file: InstructionFile) => {
    const outcome = outcomes[file];
    const read =
      outcome?.kind === "changed" ? outcome.now : reads?.find((each) => each.name === file);
    if (!read) return;
    if (outcome?.kind === "changed") {
      // A later Cancel must also return to the file the person chose.
      saves.current += 1;
      setReads((current) => current && current.map((each) => (each.name === file ? read : each)));
    }
    setDraft(file, { text: read.text, base: read });
    setOutcomes((current) => ({ ...current, [file]: undefined }));
  };
  return {
    announce,
    on,
    place,
    online,
    canEdit,
    needsAdmin,
    missing,
    reads,
    readError,
    retry: () => setRevision((n) => n + 1),
    draftOf,
    nextDraft: more ? nextDraft : null,
    setDraft,
    outcomes,
    setOutcomes,
    saving,
    setSaving,
    changed,
    tooLongErrorOf,
    live,
    saveFile,
    saveOne,
    discard,
    checkAgain,
  };
}
