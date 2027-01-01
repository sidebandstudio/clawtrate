// The files a routine keeps, in its editor: those its instruction names in the open chat, each to
// remove, one the person adds from this computer, a choice between files of one name, and one that
// is gone, to choose again. Every file here is the engine's, named by the id of its exact bytes.

import {
  MAX_ROUTINE_FILES,
  type GatewayStamp,
  type RoutineChatFile,
  type RoutineFile,
  type RoutineFilesNamed,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { sizeWords } from "../bots/file-words.ts";
import { FileIcon, PlusIcon } from "../icons.tsx";
import type { Draft } from "./draft.ts";
import { viewerZone, when } from "./schedule.ts";
import type { RoutineFiles } from "./useRoutineFiles.ts";
import { fileLabel, nameKey, ROUTINE_FILES } from "./words.ts";

/** How long the person has stopped typing before the chat's files are looked at. */
const PAUSE_MS = 300;
const NONE: RoutineFilesNamed = { uses: [], choose: [] };

const asFile = ({ id, name, type, size }: RoutineChatFile): RoutineFile => ({
  id,
  name,
  type,
  size,
});

/** The engine lists the newest first. Keep that order even when times and sizes round alike. */
export function fileChoices(files: readonly RoutineChatFile[], now: number, more = 0) {
  const zone = viewerZone();
  const labels = files.map((file) =>
    ROUTINE_FILES.one(file, when(file.at, now, zone), sizeWords(file.size)),
  );
  return files.map((file, index) => {
    const label = labels[index]!;
    return {
      file,
      label:
        labels.indexOf(label) === labels.lastIndexOf(label)
          ? label
          : `${label} · ${index + 1} of ${files.length + more}, newest first`,
    };
  });
}

/**
 * What an instruction names in the chat `chat`, read once the person stops typing; the last answer
 * stays until the next. `settled`: the answer is for these words. Nothing is read with no `chat`.
 * `again` reads it once more, as after a save the engine refused for a file no longer there. `chosen`:
 * the ids of the files newly chosen for the routine `routineId`, asked about too, and `on`, what its bot
 * runs on, which changes the answer.
 */
export function useNamedFiles(
  chat: string | null,
  text: string,
  stamp: GatewayStamp,
  { chosen, routineId, on }: { chosen: string[]; routineId: string | null; on: string },
) {
  const bridge = useBridge();
  const files = chosen.slice(0, MAX_ROUTINE_FILES);
  const asked =
    chat === null || (!text.trim() && files.length === 0)
      ? null
      : JSON.stringify([text, files, routineId, on]);
  const [answer, setAnswer] = useState<{
    chat: string;
    asked: string;
    look: number;
    found: RoutineFilesNamed | null;
  } | null>(null);
  const [look, setLook] = useState(0);
  useEffect(() => {
    if (chat === null || asked === null) return;
    let live = true;
    const settle = (found: RoutineFilesNamed | null) => {
      if (live) setAnswer({ chat, asked, look, found });
    };
    const read = {
      ...({ type: "readRoutineFiles", key: chat, text, stamp } as const),
      ...(files.length > 0 && { files }),
      ...(routineId !== null && { routineId }),
    };
    const timer = setTimeout(
      () =>
        void bridge.invoke(read).then(
          (found) => settle(found),
          () => settle(null),
        ),
      PAUSE_MS,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // `asked` holds what is read. `stamp` is made each render; the editor closes when what it names
    // changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat, asked, look, bridge]);
  const current = asked !== null && answer?.chat === chat ? answer : null;
  return {
    found: current?.found ?? NONE,
    failed: current !== null && current.found === null,
    settled: asked === null || (current?.asked === asked && current.look === look),
    again: useCallback(() => setLook((each) => each + 1), []),
  };
}

/**
 * The files a save of the draft would keep, `files`, and what it can't yet: names in the chat only
 * the person can tell apart, and `held`, why its bot can't run with one of them. A name the draft has
 * a file of already, or was told to leave out, is not looked at again.
 */
export function draftFiles(draft: Pick<Draft, "files" | "without">, found: RoutineFilesNamed) {
  const own = draft.files ?? [];
  const settled = new Set([...own.map((file) => nameKey(file.name)), ...(draft.without ?? [])]);
  const open = ({ name }: { name: string }) => !settled.has(nameKey(name));
  const files = [...own, ...found.uses.filter(open).map(asFile)];
  return {
    files,
    choose: found.choose.filter(open),
    more: found.more ?? 0,
    held: files.some(({ id }) => found.held?.files.includes(id)) ? found.held?.why : undefined,
  };
}

/** What of the files stops a save, before any request; `asNew`: it makes a routine. */
export function filesProblem(
  { files, choose, more, held }: ReturnType<typeof draftFiles>,
  asNew: boolean,
): string | undefined {
  if (choose[0]) return `Choose which ${choose[0].name} to use.`;
  // A new routine never starts out missing a file; one that is already made may be kept so.
  const lost = asNew ? files.find((file) => file.lost) : undefined;
  if (lost) return `Choose ${fileLabel(lost, files)} again, or remove it.`;
  if (more > 0) return ROUTINE_FILES.more(more);
  if (held !== undefined) return held;
  return files.length > MAX_ROUTINE_FILES
    ? `A routine keeps at most ${MAX_ROUTINE_FILES} files. Remove ${files.length - MAX_ROUTINE_FILES}.`
    : undefined;
}

/** The draft with `name` left out: the words may still name it. */
const leaveOut = (draft: Draft, name: string): Draft => ({
  ...draft,
  without: [...(draft.without ?? []), nameKey(name)],
});

/** The place of the files while a routine's own aren't read: none is listed, added or removed. */
export function UnreadFiles({
  read,
  error,
  stays,
  onRetry,
  onLeaveOut,
}: {
  read: RoutineFiles;
  error: string | undefined;
  /** A save now leaves them, and looks for none the instructions name. */
  stays: boolean;
  onRetry: (retry: () => void) => void;
  /** For a routine still to be made: go on without them. */
  onLeaveOut?: (() => void) | undefined;
}) {
  return (
    <div
      className="r-field r-files"
      role="group"
      aria-labelledby="e-files"
      {...(error ? { "aria-describedby": "e-files-error" } : {})}
      tabIndex={-1}
      data-field="files"
      data-testid="files"
    >
      <span className="r-label" id="e-files">
        {ROUTINE_FILES.label}
      </span>
      <div aria-live="polite" className="r-files-body">
        {read.status !== "error" ? (
          <p className="r-hint">
            {read.status === "ready" ? ROUTINE_FILES.changed : ROUTINE_FILES.loading}
          </p>
        ) : (
          <>
            <p className="r-hint">
              {ROUTINE_FILES.unread} {read.error}
            </p>
            {stays && <p className="r-hint">{ROUTINE_FILES.asTheyAre}</p>}
            <div className="r-inline">
              <button
                type="button"
                className="button"
                data-size="sm"
                onClick={() => onRetry(read.retry)}
              >
                Try again
              </button>
              {onLeaveOut && (
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  data-variant="quiet"
                  onClick={onLeaveOut}
                >
                  {ROUTINE_FILES.leaveOut}
                </button>
              )}
            </div>
          </>
        )}
      </div>
      {error && (
        <p className="r-error" id="e-files-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** The editor keeps this even while the discard question takes the form's place. */
export type Upload = { name: string } | { problem: string } | null;

export function Files({
  draft,
  found,
  failed,
  chat,
  chatName,
  botName,
  now,
  stamp,
  readOnly,
  error,
  onDraft,
  upload,
  onUpload,
}: {
  draft: Draft;
  found: RoutineFilesNamed;
  /** The chat's files couldn't be read. */
  failed: boolean;
  /** The chat files are named from and added to; null for none. */
  chat: string | null;
  /** That chat's title, or null for the bot's own chat. */
  chatName: string | null;
  botName: string;
  now: number;
  stamp: GatewayStamp;
  readOnly: boolean;
  error: string | undefined;
  onDraft: (change: (draft: Draft) => Draft) => void;
  upload: Upload;
  onUpload: (next: Upload) => void;
}) {
  const bridge = useBridge();
  const picker = useRef<HTMLInputElement>(null);
  /** The lost file the next one chosen stands in for; null to add one. */
  const replaces = useRef<string | null>(null);
  const adding = upload && "name" in upload ? upload.name : null;
  const problem = upload && "problem" in upload ? upload.problem : null;
  const { files, choose, held } = draftFiles(draft, found);
  const described = [held && "e-files-held", error && "e-files-error"].filter(Boolean).join(" ");

  const pick = (lost: string | null) => {
    replaces.current = lost;
    picker.current?.click();
  };
  const add = async (file: File | undefined) => {
    const lost = replaces.current;
    if (file === undefined || chat === null || adding !== null) return;
    onUpload({ name: file.name });
    try {
      const type = file.type || "application/octet-stream";
      const data = await file.arrayBuffer().catch(() => {
        throw new Error(ROUTINE_FILES.moved(file.name));
      });
      const held = await bridge.attach({ name: file.name, type, data });
      const added = await bridge.invoke({
        type: "addRoutineFile",
        key: chat,
        attachmentId: held.id,
        stamp,
      });
      // Also while the editor asks whether to discard, in this form's place: Keep editing has it.
      onDraft((each) => {
        // Moved to another bot meanwhile: the file is in this one's chat.
        if (each.botId !== draft.botId) return each;
        const own = each.files ?? [];
        return {
          ...each,
          files: own.some((one) => one.id === lost)
            ? own.map((one) => (one.id === lost ? added : one))
            : [...own, added],
        };
      });
      onUpload(null);
    } catch (cause) {
      onUpload({ problem: cause instanceof Error ? cause.message : String(cause) });
    }
  };
  const remove = (file: RoutineFile) =>
    onDraft((each) => {
      const own = each.files ?? [];
      const next = own.some(({ id }) => id === file.id)
        ? { ...each, files: own.filter(({ id }) => id !== file.id) }
        : each;
      return found.uses.some(({ name }) => nameKey(name) === nameKey(file.name))
        ? leaveOut(next, file.name)
        : next;
    });

  return (
    <div
      className="r-field r-files"
      role="group"
      aria-labelledby="e-files"
      {...(described ? { "aria-describedby": described } : {})}
      tabIndex={-1}
      data-field="files"
      data-testid="files"
    >
      <span className="r-label" id="e-files">
        {ROUTINE_FILES.label}
      </span>
      <div aria-live="polite" className="r-files-body">
        {files.length > 0 && (
          <ul className="r-file-list" aria-label={ROUTINE_FILES.label}>
            {files.map((file) => (
              <li key={file.id} data-lost={file.lost}>
                <FileIcon aria-hidden="true" />
                <span className="r-file-name">
                  {file.lost ? (
                    <>
                      <bdi>{fileLabel(file, files)}</bdi> is missing.
                    </>
                  ) : (
                    <>
                      Uses <bdi>{fileLabel(file, files)}</bdi>
                    </>
                  )}
                </span>
                {!readOnly && (
                  <>
                    {file.lost && chat !== null && (
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        data-b-focus=""
                        disabled={adding !== null}
                        aria-label={`Choose ${fileLabel(file, files)} again`}
                        onClick={() => pick(file.id)}
                      >
                        Choose again
                      </button>
                    )}
                    <button
                      type="button"
                      className="button"
                      data-size="sm"
                      data-variant="quiet"
                      aria-label={`Remove ${fileLabel(file, files)}`}
                      onClick={() => remove(file)}
                    >
                      Remove
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        {held && (
          <p className="r-error" id="e-files-held">
            {held}
          </p>
        )}
        {!readOnly &&
          choose.map(({ name, files: same, more }) => (
            <div
              key={nameKey(name)}
              className="r-file-choice"
              role="group"
              aria-label={ROUTINE_FILES.which(name)}
            >
              <p>{ROUTINE_FILES.which(name)}</p>
              {fileChoices(same, now, more).map(({ file, label }) => (
                <button
                  key={file.id}
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() =>
                    onDraft((each) => ({ ...each, files: [...(each.files ?? []), asFile(file)] }))
                  }
                >
                  {label}
                </button>
              ))}
              {more !== undefined && <p className="r-hint">{ROUTINE_FILES.older(more)}</p>}
              <button
                type="button"
                className="button"
                data-size="sm"
                data-variant="quiet"
                onClick={() => onDraft((each) => leaveOut(each, name))}
              >
                {ROUTINE_FILES.none}
              </button>
            </div>
          ))}
        {(found.uses.length > 0 || found.choose.length > 0) && (
          <p className="r-hint">{ROUTINE_FILES.from(chatName, botName)}</p>
        )}
        {failed && <p className="r-hint">{ROUTINE_FILES.failed}</p>}
        {adding !== null && <p className="r-hint">Adding {adding}…</p>}
        {problem !== null && <p className="r-error">{problem}</p>}
      </div>
      {error && (
        <p className="r-error" id="e-files-error">
          {error}
        </p>
      )}
      {!readOnly && chat !== null && (
        <>
          <input
            ref={picker}
            type="file"
            hidden
            data-testid="routine-file"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              void add(file);
            }}
          />
          <button
            type="button"
            className="button r-file-add"
            data-size="sm"
            data-variant="quiet"
            disabled={adding !== null || files.length >= MAX_ROUTINE_FILES}
            onClick={() => pick(null)}
          >
            <PlusIcon aria-hidden="true" />
            {ROUTINE_FILES.add}
          </button>
        </>
      )}
    </div>
  );
}
