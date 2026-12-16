// A bot's instructions in its settings (F-040; bots.md section 25): its AGENTS.md (how it works)
// and SOUL.md (its personality), read from the gateway and edited apart from its memory. Save
// writes each changed file on its own, held to the hash it was read with, and each file says what
// its own read-back showed. A file changed elsewhere is shown, never overwritten unless the person
// chooses "Save mine over it". What the person typed stays, by gateway and bot, on this device the
// way a message draft does (a closed window and a reload included), until it is saved, they choose
// to drop it, or the bot is deleted: leaving the page asks nothing. A personality preview reads
// the draft. Only its source field can change it.

import {
  instructionContent,
  instructionsTooLong,
  isJobDocument,
  MAX_INSTRUCTION_EDIT_BYTES,
  utf8Bytes,
  type ConnectionState,
  type GatewayStamp,
  type HostInfo,
  type InstructionFile,
  type InstructionRead,
  type InstructionWrite,
} from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { Personality } from "./Personality.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { BackIcon, ChevronIcon } from "../icons.tsx";
import { botListStamp, editStamp, sameShown, type ShownStamp } from "../stamp.ts";
import { GrantedBar, Note, useGranted } from "./parts.tsx";
import { clock, ENGINE_AGENT_NAMES } from "./words.ts";
import { atStart, engineMachine } from "../format.ts";
import { folderWords } from "../live.ts";

/** What each file is called on screen: what it is, never its file name (that is in the "i" alone). */
export const FILE_TITLE: Record<InstructionFile, string> = {
  "AGENTS.md": "How it works",
  "SOUL.md": "Personality",
};

/** "1 line", "5 lines"; a file not there yet, or empty, is "none". */
export const linesWord = (read: Pick<InstructionRead, "missing" | "lines">) =>
  read.missing || read.lines === 0
    ? "none"
    : `${read.lines} ${read.lines === 1 ? "line" : "lines"}`;

export const NOT_WRITTEN_YET = "Not written yet";

/** The row's value: "How it works, 5 lines · Personality, 1 line", or "Not written yet". */
export const instructionsSummary = (reads: readonly InstructionRead[]) =>
  reads.every((read) => linesWord(read) === "none")
    ? NOT_WRITTEN_YET
    : reads.map((read) => `${FILE_TITLE[read.name]}, ${linesWord(read)}`).join(" · ");

/** What the page's "i" says. */
export const instructionsAbout = (
  bot: string,
  /** On the engine, the agent the bot runs on: it reads the files, not a gateway. */
  agent?: string,
) =>
  agent === undefined
    ? `What ${bot} was told: how it works (AGENTS.md) and its personality (SOUL.md), as the gateway has them. The gateway decides when it loads these files and how much of them it includes. Memory is separate, under Memory.`
    : `What ${bot} was told: how it works (AGENTS.md) and its personality (SOUL.md). ${agent} decides when it reads these files and how much of them it uses. Memory is separate, under Memory.`;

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
type Draft = { text: string; base: InstructionRead };
/** At most this many bots' drafts are kept: one per bot the state lists (`MAX_BOTS`). */
export const MAX_KEPT_DRAFTS = 32;
type Drafts = Partial<Record<InstructionFile, Draft>>;
/**
 * What the person typed, by gateway and bot (`MAX_KEPT_DRAFTS` bots, the latest kept), in memory
 * and, where the browser allows it, in its storage beside the message drafts. Nothing writes it to
 * the gateway but Save.
 */
const kept = new Map<string, Drafts>();
const STORED = "clawtrate.instructions-draft.";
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
function keptOf(key: string): Drafts | undefined {
  if (kept.has(key)) return kept.get(key);
  try {
    const raw = localStorage.getItem(STORED + key);
    if (raw === null) return undefined;
    const stored = JSON.parse(raw) as Record<string, unknown>;
    const drafts: Drafts = {};
    for (const name of ["AGENTS.md", "SOUL.md"] as const)
      if (storedDraft(name, stored[name])) drafts[name] = stored[name];
    if (Object.keys(drafts).length === 0) return undefined;
    kept.set(key, drafts);
    return drafts;
  } catch {
    return undefined;
  }
}
function store(key: string, drafts: Drafts | null): void {
  try {
    if (drafts) localStorage.setItem(STORED + key, JSON.stringify(drafts));
    else localStorage.removeItem(STORED + key);
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
  }
}
/** Who is told when a bot's kept drafts change (the Instructions tab's "unsaved" mark). */
const watchers = new Set<() => void>();
const told = () => {
  for (const watcher of watchers) watcher();
};
function keep(key: string, name: InstructionFile, draft: Draft | null): void {
  const had = keptOf(key) !== undefined;
  const drafts = { ...keptOf(key) };
  if (draft && draft.text !== draft.base.text) drafts[name] = draft;
  else delete drafts[name];
  kept.delete(key);
  const any = Object.keys(drafts).length > 0;
  if (any) kept.set(key, drafts);
  store(key, any ? drafts : null);
  if (kept.size > MAX_KEPT_DRAFTS) {
    const oldest = kept.keys().next().value!;
    kept.delete(oldest);
    store(oldest, null);
  }
  if (had !== any) told();
}
/** Drops what was typed for a deleted bot, so no later bot of its id opens on it. */
export function forgetInstructions(gatewayId: string | null, botId: string): void {
  const key = draftKey(gatewayId, botId);
  kept.delete(key);
  store(key, null);
  told();
}
/** Whether this bot has text typed and not saved. */
export const hasUnsaved = (gatewayId: string | null, botId: string) =>
  keptOf(draftKey(gatewayId, botId)) !== undefined;
const watch = (change: () => void) => {
  watchers.add(change);
  return () => void watchers.delete(change);
};
/** `hasUnsaved`, drawn again as soon as a draft starts or ends. */
export function useHasUnsaved(gatewayId: string | null, botId: string | undefined): boolean {
  return useSyncExternalStore(watch, () => botId !== undefined && hasUnsaved(gatewayId, botId));
}

/** The settings tab's row: what the files hold, and "Not saved" while a draft waits. */
export function InstructionsRow({
  botId,
  connection,
  visible,
  onOpen,
}: {
  botId: string;
  connection: ConnectionState;
  visible: boolean;
  onOpen: () => void;
}) {
  const bridge = useBridge();
  const { discovery } = useClawtrateState();
  const [reads, setReads] = useState<{ for: string; files: InstructionRead[] } | null>(null);
  // Read where the bot list shown was read, and only while that read is of the live connection.
  const listed = botListStamp(connection, discovery);
  const key = draftKey(connection.gatewayId, botId);
  useEffect(() => {
    if (!visible || !listed || listed.gatewayId === null) return;
    let live = true;
    bridge
      .invoke({
        type: "readBotInstructions",
        botId,
        stamp: { gatewayId: listed.gatewayId, target: listed.target },
      })
      .then((files) => live && setReads({ for: key, files }))
      .catch(() => live && setReads(null));
    return () => {
      live = false;
    };
    // The read's own gateway, target and connection, so another gateway's or socket's is dropped.
  }, [bridge, botId, visible, key, listed?.gatewayId, listed?.target, listed?.connectedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const value = hasUnsaved(connection.gatewayId, botId)
    ? "Not saved"
    : reads?.for === key
      ? instructionsSummary(reads.files)
      : null;
  return (
    <>
      <h3 className="b-tabgroup">About</h3>
      <dl className="facts">
        <div>
          <button type="button" className="b-open" data-bs="instructions" onClick={onOpen}>
            <span className="b-open-body">
              <span>Instructions</span>
              {value && (
                <span className="b-open-value">
                  <span>{value}</span>
                </span>
              )}
            </span>
            <ChevronIcon />
          </button>
        </div>
      </dl>
    </>
  );
}

/** What a file's last save or check came to, said under its field. */
type Outcome =
  | { kind: "written"; at: number }
  | { kind: "changed"; now: InstructionRead; again: boolean }
  | { kind: "unknown"; error: string }
  | { kind: "failed"; error: string };

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * A bot's two instruction files as one editor works on them: the reads, what the person typed
 * (kept by gateway and bot, as `keep` keeps it), and each file's save and what it came to. The
 * Settings page and the Work pane's Instructions tab both edit through it, on the same drafts.
 */
export function useInstructionsEditor({
  botId,
  connection,
  info,
  visible,
  announce,
}: {
  botId: string;
  connection: ConnectionState;
  info: HostInfo;
  visible: boolean;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const online = connection.status === "connected";
  const missing = folderWords(state.bots.find((bot) => bot.id === botId));
  // On the engine, the machine the bot lives on and the agent it runs on, named where the gateway was.
  const on = engineMachine(connection);
  const place = placeOf(connection.engine === true, on);
  const provider = state.accounts.bindings.find((each) => each.botId === botId)?.provider;
  const agent =
    on === undefined ? undefined : ((provider && ENGINE_AGENT_NAMES[provider]) ?? "Its agent");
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
  const admin = connection.canAdmin && !info.readOnly;
  const canEdit = online && admin && stamp !== null;
  // Below admin the reason is given; with no read of the live connection's bot list, none is.
  const needsAdmin = online && !admin && stamp !== null;
  const granted = useGranted(connection);
  const key = draftKey(opened?.gatewayId ?? null, botId);
  const [reads, setReads] = useState<InstructionRead[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [drafts, setDrafts] = useState<Drafts>(() => keptOf(key) ?? {});
  const [outcomes, setOutcomes] = useState<Partial<Record<InstructionFile, Outcome>>>({});
  const [saving, setSaving] = useState(false);
  // An answer counts only while this page stands.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    if (!online || !visible || !stamp || missing) return;
    let active = true;
    bridge
      .invoke({ type: "readBotInstructions", botId, stamp })
      .then((files) => {
        if (!active) return;
        setReads(files);
        setReadError(null);
      })
      .catch((error: unknown) => active && setReadError(errorText(error)));
    return () => {
      active = false;
    };
  }, [bridge, botId, stamp, online, visible, revision, missing]);

  const draftOf = (read: InstructionRead): Draft =>
    drafts[read.name] ?? { text: read.text, base: read };
  // Each file's draft revision: Check again settles only the draft it started with.
  const revisions = useRef<Partial<Record<InstructionFile, number>>>({});
  const setDraft = (name: InstructionFile, draft: Draft) => {
    revisions.current[name] = (revisions.current[name] ?? 0) + 1;
    keep(key, name, draft);
    setDrafts((current) => ({ ...current, [name]: draft }));
  };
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
  const anyTooLong = changed.some((read) => {
    const draft = draftOf(read);
    return tooLongErrorOf(draft.base, draft.text) !== null;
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
      setDrafts(keptOf(draftKey(listed.gatewayId, botId)) ?? {});
  }, [opened, listed, botId, saving, unsaved]);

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
      if (!live.current) return false;
      setOutcomes((current) => ({
        ...current,
        [file]: { kind: "failed", error: errorText(error) },
      }));
      return false;
    }
    if (!live.current) return false;
    if (result.outcome === "written") {
      setDraft(file, { text: result.file.text, base: result.file });
      setOutcomes((current) => ({ ...current, [file]: { kind: "written", at: result.at } }));
      return true;
    }
    if (result.outcome === "changed") {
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

  const save = async () => {
    if (saving || !canEdit || changed.length === 0) return;
    setSaving(true);
    const results = await Promise.all(
      changed
        .filter((read) => outcomes[read.name]?.kind !== "changed")
        .map((read) => {
          const draft = draftOf(read);
          return saveFile(read.name, draft.text, draft.base, false);
        }),
    );
    if (!live.current) return;
    setSaving(false);
    if (results.length > 0 && results.every(Boolean)) announce("Instructions saved");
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
      // The file holds what Save sent: Clawtrate's section as read, then the person's text. A file
      // too long to edit is read only in part, so it never confirms a save.
      if (
        draft &&
        !now.tooLong &&
        instructionContent(now, now.text) === instructionContent(draft.base, draft.text)
      ) {
        setDraft(file, { text: now.text, base: now });
        setOutcomes((current) => ({ ...current, [file]: { kind: "written", at: Date.now() } }));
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
    const read = reads?.find((each) => each.name === file);
    if (!read) return;
    setDraft(file, { text: read.text, base: read });
    setOutcomes((current) => ({ ...current, [file]: undefined }));
  };
  return {
    announce,
    on,
    place,
    agent,
    online,
    canEdit,
    needsAdmin,
    granted,
    missing,
    reads,
    readError,
    retry: () => setRevision((n) => n + 1),
    draftOf,
    setDraft,
    outcomes,
    setOutcomes,
    saving,
    setSaving,
    changed,
    anyTooLong,
    tooLongErrorOf,
    live,
    saveFile,
    save,
    saveOne,
    discard,
    checkAgain,
  };
}

export function BotInstructions({
  botId,
  name,
  connection,
  info,
  visible,
  announce,
  onBack,
  personalityFirst = false,
}: {
  botId: string;
  name: string;
  connection: ConnectionState;
  info: HostInfo;
  visible: boolean;
  announce: (text: string) => void;
  onBack: () => void;
  personalityFirst?: boolean;
}) {
  const [preview, setPreview] = useState(personalityFirst);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus(), []);
  const editor = useInstructionsEditor({ botId, connection, info, visible, announce });
  const {
    place,
    agent,
    online,
    canEdit,
    needsAdmin,
    granted,
    missing,
    reads,
    readError,
    retry,
    draftOf,
    setDraft,
    outcomes,
    setOutcomes,
    saving,
    setSaving,
    changed,
    anyTooLong,
    tooLongErrorOf,
    live,
    saveFile,
    save,
    checkAgain,
  } = editor;

  const field = (read: InstructionRead) => {
    const draft = draftOf(read);
    const outcome = outcomes[read.name];
    const tooLongError = canEdit ? tooLongErrorOf(draft.base, draft.text) : null;
    const id = `instructions-${read.name.replace(".", "-")}`;
    const document =
      connection.engine &&
      read.name === "SOUL.md" &&
      !read.tooLong &&
      (personalityFirst || isJobDocument(read.text.replace(/\n$/, "")));
    return (
      <section
        key={read.name}
        className="instructions-file"
        data-testid={`instructions-${read.name}`}
      >
        {document ? (
          <div className="instructions-preview-head">
            <span className="b-group" id={id + "-title"}>
              {FILE_TITLE[read.name]}
            </span>
            <button
              type="button"
              className="button"
              data-size="sm"
              aria-controls={id}
              onClick={() => setPreview(!preview)}
            >
              {preview ? "Source" : "Preview"}
            </button>
          </div>
        ) : (
          <label htmlFor={id} className="b-group">
            {FILE_TITLE[read.name]}
          </label>
        )}
        {document && preview ? (
          <Personality text={draft.text} id={id} />
        ) : read.tooLong ? (
          <>
            <p className="b-hint">{FILE_TITLE[read.name]} is too long to edit here.</p>
            <pre className="instructions-text" id={id}>
              {read.text}
            </pre>
          </>
        ) : canEdit ? (
          <textarea
            id={id}
            className="input instructions-text"
            aria-labelledby={document ? id + "-title" : undefined}
            value={draft.text}
            readOnly={saving}
            rows={Math.min(Math.max(draft.text.split("\n").length + 1, 4), 18)}
            spellCheck={false}
            onChange={(event) => {
              setDraft(read.name, { text: event.target.value, base: draft.base });
              if (outcome?.kind === "written" || outcome?.kind === "failed")
                setOutcomes((current) => ({ ...current, [read.name]: undefined }));
            }}
          />
        ) : (
          <pre className="instructions-text" id={id}>
            {read.missing ? "" : read.text}
          </pre>
        )}
        {outcome?.kind === "written" && (
          <p className="b-hint" role="status">
            {FILE_TITLE[read.name]}: saved, read back at {clock(outcome.at)}
          </p>
        )}
        {tooLongError ? (
          <p className="b-field-error" role="alert">
            {tooLongError}
          </p>
        ) : outcome?.kind === "failed" ? (
          <p className="b-field-error" role="alert">
            {outcome.error}
          </p>
        ) : null}
        {outcome?.kind === "unknown" && (
          <>
            <p className="b-hint">{FILE_TITLE[read.name]}: couldn't check</p>
            <Note tone="warn">
              Clawtrate couldn't read {FILE_TITLE[read.name]} back: {outcome.error} Your text is
              kept here. Check again only reads it.{" "}
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={() => void checkAgain(read.name)}
              >
                Check again
              </button>
            </Note>
          </>
        )}
        {outcome?.kind === "changed" && (
          <>
            <p className="b-hint">
              {FILE_TITLE[read.name]}: changed on {place.where}
            </p>
            <Note tone="warn" testId={`instructions-changed-${read.name}`}>
              <b>
                {FILE_TITLE[read.name]} changed on {place.where}{" "}
                {outcome.again ? "again." : "while you were editing."}
              </b>{" "}
              Your text is kept here. {place.Where} now has:
              <pre className="instructions-text">{outcome.now.missing ? "" : outcome.now.text}</pre>
              <span className="b-actions">
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  disabled={
                    saving ||
                    !canEdit ||
                    outcome.now.tooLong ||
                    tooLongErrorOf(outcome.now, draft.text) !== null
                  }
                  onClick={async () => {
                    setSaving(true);
                    const done = await saveFile(read.name, draft.text, outcome.now, true);
                    if (!live.current) return;
                    setSaving(false);
                    if (done) announce("Instructions saved");
                  }}
                >
                  Save mine over it
                </button>
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  disabled={saving}
                  onClick={() => {
                    setDraft(read.name, { text: outcome.now.text, base: outcome.now });
                    setOutcomes((current) => ({ ...current, [read.name]: undefined }));
                  }}
                >
                  {place.theirs}
                </button>
              </span>
            </Note>
          </>
        )}
      </section>
    );
  };

  return (
    <div data-testid="instructions-page">
      <div className="b-subhead">
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Back to settings"
          onClick={onBack}
        >
          <BackIcon />
        </button>
        <h3 ref={title} tabIndex={-1}>
          Instructions
        </h3>
        <InfoTip id="instructions-about" about={`${name}'s instructions`} />
      </div>
      <InfoCard id="instructions-about">
        {instructionsAbout(name, agent)}
        {needsAdmin ? ` Changing ${name}'s instructions needs admin access.` : ""}
      </InfoCard>
      {granted && <GrantedBar />}
      {!online && <p className="b-hint">Connect to {place.where} to read the instructions.</p>}
      {missing && (
        <p role="alert">
          {missing.title} {missing.reason}
        </p>
      )}
      {!missing && online && !reads && !readError && <p role="status">Loading instructions…</p>}
      {!missing && readError && !reads && (
        <p role="alert">
          Couldn't read the instructions. {readError}{" "}
          <button type="button" className="button" onClick={retry}>
            Try again
          </button>
        </p>
      )}
      {!missing && reads && (personalityFirst ? [...reads].reverse() : reads).map(field)}
      {!missing && reads && canEdit && (
        <div className="b-actions">
          {changed.length > 0 && (
            <button
              type="button"
              className="button"
              disabled={saving}
              onClick={() => {
                for (const read of changed) setDraft(read.name, { text: read.text, base: read });
                setOutcomes({});
              }}
            >
              Discard changes
            </button>
          )}
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={saving || changed.length === 0 || anyTooLong}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      )}
    </div>
  );
}
