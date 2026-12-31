// Export <Bot> (docs/design/bots.md section 26, F-049): the dialog reads the bot, shows exactly
// what the file will hold and what it never holds, and on "Export file…" builds the bytes from
// the values shown and the files ticked, and hands them to the host's save dialog (a browser
// downloads). It only reads, so every tier has it. Nothing is uploaded or sent anywhere: the
// file goes only where the person saves it. "Try again" after a failed save sends the same bytes.
// The files the owner gave the bot (#3870) are each read once chosen, and Export waits for them and
// for a file of at most 5 MB.

import {
  botFileBytes,
  botFileName,
  GIVEN_FILE_READING,
  GIVEN_FILES_NEED,
  GIVEN_FILES_TOO_LARGE,
  givenFileLine,
  givenFilesHeading,
  givenFileUnread,
  MAX_BOT_FILE_BYTES,
  NO_GIVEN_FILES,
  writeBotFile,
  type BotExportRead,
  COPY_NEEDS_CHECK,
  COPY_REPLACED,
  type CopySelection,
  type BotFile,
  type GatewayAccount,
  type SaveResult,
} from "@clawtrate/core";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { sameShown } from "../stamp.ts";
import { useBridge } from "../bridge.tsx";
import { featureUpdate } from "../feature-update.tsx";
import { Saved } from "../SavedPlace.tsx";
import { CloseIcon, ChevronIcon } from "../icons.tsx";
import { newestOnly } from "./delete-words.ts";
import { pictureAgain } from "./AvatarPicker.tsx";
import { Dialog } from "./Dialog.tsx";
import {
  CHANGED_SINCE,
  CHOOSE_HEADING,
  EXPORT_INTRO,
  ENGINE_EXPORT_INTRO,
  engineChangedSince,
  EXPORT_WARNING,
  exportFacts,
  exportFileLine,
  HIDE,
  HOLDS_HEADING,
  INSTRUCTION_NAMES,
  instructionFileLine,
  jobLeftOut,
  NEVER_HEADING,
  NEVER_LINES,
  saveView,
  shownBytesKey,
  SHOW,
  sizeWords,
  WAITING_SAVE,
  type SaveView,
} from "./file-words.ts";
import { JOB_ROW } from "./JobRow.tsx";
import { CAME_WITH_IMPORT } from "./knowledge-words.ts";
import { Note, Wait } from "./parts.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";

type Picture = { type: string; width: number; height: number } | null;
type Phase =
  | { at: "reading" }
  | { at: "read-failed"; message: string }
  | { at: "review"; read: BotExportRead; picture: Picture; changed: boolean }
  | { at: "saving"; read: BotExportRead; picture: Picture; bytes: Uint8Array }
  | {
      at: "saved";
      read: BotExportRead;
      picture: Picture;
      bytes: Uint8Array;
      view: SaveView;
    };

/** A file the owner gave the bot, once chosen: its text, null while it is read. */
type Given = ReadonlyMap<string, string | null>;
const textsOf = (given: Given) =>
  [...given]
    .flatMap(([name, text]) => (text === null ? [] : [{ name, text }]))
    .sort((a, b) => (a.name < b.name ? -1 : 1));

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What was read, with the bot's picture drawn again: what is shown is what the file will hold. */
async function withPictureAgain(read: BotExportRead): Promise<BotExportRead> {
  const { picture } = read;
  if (picture?.kind !== "inline" && picture?.kind !== "large") return read;
  const again = await pictureAgain(picture.url);
  if (typeof again !== "string") return { ...read, picture: { kind: "inline", ...again } };
  return {
    ...read,
    picture: { kind: "unfit", ...(again === "too-large" ? { tooLarge: true as const } : {}) },
  };
}

/** The picture's type and decoded size, from the page's own decoder; null when it doesn't decode. */
function decodePicture(read: BotExportRead): Promise<Picture> {
  const picture = read.picture;
  if (picture?.kind !== "inline") return Promise.resolve(null);
  const type = /^data:([^;]+);/.exec(picture.url)?.[1]?.toLowerCase() ?? "";
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () =>
      resolve(
        image.naturalWidth > 0
          ? { type, width: image.naturalWidth, height: image.naturalHeight }
          : null,
      );
    image.onerror = () => resolve(null);
    image.src = picture.url;
  });
}

export function ExportBot({
  bot,
  accounts,
  version,
  on,
  onClose,
}: {
  bot: CopySelection;
  accounts: GatewayAccount[];
  /** This app's version, for the file's `writtenBy`. */
  version: string;
  /** On the engine, the machine the bot lives on. */
  on?: string | undefined;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const [openedOn] = useState(() => bridge.getState().connection);
  const selected = useMemo(
    () => ({ botId: bot.id, ...(bot.source && { source: bot.source }) }),
    [bot.id, bot.source],
  );
  const [phase, setPhase] = useState<Phase>({ at: "reading" });
  const [chosen, setChosen] = useState<Set<"AGENTS.md" | "SOUL.md">>(() => new Set());
  const [given, setGiven] = useState<Given>(() => new Map());
  // Those that couldn't be read when they were chosen.
  const [unread, setUnread] = useState<ReadonlySet<string>>(() => new Set());
  const [said, setSaid] = useState("");
  // What the bot is for, as the file will hold it: its text behind Show.
  const [jobShown, setJobShown] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [beginRead] = useState(newestOnly);
  // Each given file's reads: one that a later tick, untick or reload overtook changes nothing.
  const turns = useRef(new Map<string, ReturnType<typeof newestOnly>>());
  const beginGiven = useCallback((name: string) => {
    const begin = turns.current.get(name) ?? newestOnly();
    turns.current.set(name, begin);
    return begin();
  }, []);
  // `before`: the values shown, so a reload that changes the selected bytes says so.
  const load = useCallback(
    (before: { key: string } | null = null) => {
      const newest = beginRead();
      const latest = new Map([...given.keys()].map((name) => [name, beginGiven(name)] as const));
      bridge.invoke({ type: "readBotExport", ...selected }).then(
        async (raw) => {
          const read = await withPictureAgain(raw);
          const picture = await decodePicture(read);
          // The chosen files the bot still has, read again; one that can't be read isn't chosen.
          let replaced = false;
          const again = await Promise.all(
            (read.references ?? [])
              .filter((file) => given.has(file.name))
              .map(({ name }) =>
                bridge.invoke({ type: "readBotReference", ...selected, name }).then(
                  ({ text }) => ({ name, text }),
                  (error: unknown) => {
                    if (message(error).includes(COPY_REPLACED)) replaced = true;
                    return null;
                  },
                ),
              ),
          );
          if (!live.current || !newest()) return;
          if (replaced) {
            setPhase({ at: "read-failed", message: COPY_REPLACED });
            return;
          }
          const stillGiven = new Map(
            again.flatMap((file) => (file === null ? [] : [[file.name, file.text] as const])),
          );
          // One ticked or unticked since this reload began stays as it is now.
          const here = (read.references ?? []).map(({ name }) => name);
          const reread = new Set(here.filter((name) => latest.get(name)?.()));
          // Nor does a read still on its way bring back one the bot no longer has.
          for (const name of turns.current.keys()) if (!here.includes(name)) beginGiven(name);
          setGiven(
            (was) =>
              new Map(
                here.flatMap((name) => {
                  const text = (reread.has(name) ? stillGiven : was).get(name);
                  return text === undefined ? [] : [[name, text] as const];
                }),
              ),
          );
          setUnread(new Set());
          setPhase({
            at: "review",
            read,
            picture,
            changed:
              before !== null &&
              before.key !== shownBytesKey(read, [...chosen], textsOf(stillGiven)),
          });
        },
        (error: unknown) =>
          live.current && newest() && setPhase({ at: "read-failed", message: message(error) }),
      );
    },
    [bridge, selected, beginRead, beginGiven, chosen, given],
  );
  // Read once when the dialog opens; Reload reads again.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    load();
  }, [load]);

  // The saved contents come only from the values shown and the files ticked.
  const fileOf = (read: BotExportRead, picture: Picture): BotFile => ({
    writtenBy: `Clawtrate ${version}`,
    name: read.name,
    label: read.label,
    picture: read.picture?.kind === "inline" && picture ? read.picture.url : null,
    model: read.model,
    effort: read.effort,
    job: read.job,
    instructions: Object.fromEntries(
      [...chosen].flatMap((name) => {
        const file = read.files[name];
        return file.state === "present" ? [[name, file.text]] : [];
      }),
    ),
    references: textsOf(given),
  });
  const shown = phase.at === "review" ? phase : null;
  const size = useMemo(
    () =>
      shown === null || given.size === 0
        ? 0
        : botFileBytes(fileOf(shown.read, shown.picture)).length,
    // The file is made of these, as shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown?.read, shown?.picture, given, chosen],
  );
  const tooLarge = size > MAX_BOT_FILE_BYTES;

  const choose = (name: string, on: boolean) => {
    const put = (text: string | null | undefined) =>
      setGiven((was) => {
        const next = new Map(was);
        if (text === undefined) next.delete(name);
        else next.set(name, text);
        return next;
      });
    const failed = (is: boolean) =>
      setUnread((was) => {
        const next = new Set(was);
        if (is) next.add(name);
        else next.delete(name);
        return next;
      });
    const latest = beginGiven(name);
    failed(false);
    if (!on) return put(undefined);
    put(null);
    bridge.invoke({ type: "readBotReference", ...selected, name }).then(
      ({ text }) => {
        if (live.current && latest()) put(text);
      },
      (error: unknown) => {
        if (!live.current || !latest()) return;
        if (message(error).includes(COPY_REPLACED)) {
          beginRead();
          setPhase({ at: "read-failed", message: COPY_REPLACED });
          return;
        }
        put(undefined);
        failed(true);
      },
    );
  };

  const save = async (read: BotExportRead, picture: Picture, bytes: Uint8Array) => {
    // What is shown is what is saved: a reload still on its way changes nothing any more.
    beginRead();
    setPhase({ at: "saving", read, picture, bytes });
    // Check the original bot before saving, including a retry. Keep exactly the bytes reviewed.
    if (selected.source) {
      try {
        // No files to compare: only the bot itself must still be there.
        await bridge.invoke({ type: "checkBotReferences", names: [], ...selected });
        if (!live.current) return;
      } catch (error) {
        if (live.current) setPhase({ at: "read-failed", message: message(error) });
        return;
      }
    }
    const name = botFileName(read.name);
    const done = (result: SaveResult | "download") => {
      if (!live.current) return;
      const view = saveView(result, bytes.length);
      setPhase({ at: "saved", read, picture, bytes, view });
      setSaid(view.title);
    };
    if (!bridge.save) {
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      const url = URL.createObjectURL(new Blob([copy.buffer], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.rel = "noopener";
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      done("download");
      return;
    }
    const buffer = new ArrayBuffer(bytes.length);
    new Uint8Array(buffer).set(bytes);
    bridge
      .save({ name, data: buffer })
      .then(done, (error: unknown) =>
        done({ status: "failed", message: message(error), target: "unknown" }),
      );
  };

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target =
      phase.at === "saved" || phase.at === "read-failed"
        ? rootRef.current?.querySelector<HTMLElement>("h2")
        : null;
    target?.focus();
  }, [phase.at]);

  const busy = phase.at === "saving";
  const close = () => {
    if (!busy) onClose();
  };
  const name = "read" in phase ? phase.read.name : bot.name;
  let title = `Export ${name}`;
  let body: ReactNode;
  let foot: ReactNode;
  if (phase.at === "reading") {
    body = (
      <Wait>
        Reading {bot.name} from {on ?? "the gateway"}…
      </Wait>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        <button type="button" className="button" onClick={close}>
          Cancel
        </button>
      </div>
    );
  } else if (phase.at === "read-failed") {
    const update = phase.message.endsWith(COPY_NEEDS_CHECK)
      ? featureUpdate("export", openedOn.computer)
      : null;
    body = (
      <Note tone="danger">
        <p>
          <b>Couldn&apos;t read {bot.name}.</b> {update?.line ?? phase.message}
          {!update && !phase.message.includes(COPY_REPLACED) && " Try again."}
        </p>
      </Note>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        <button type="button" className="button" onClick={close}>
          Cancel
        </button>
        {update
          ? sameShown(openedOn, bridge.getState().connection) &&
            openedOn.pairingId === bridge.getState().connection.pairingId &&
            update.button
          : !phase.message.includes(COPY_REPLACED) && (
              <button
                type="button"
                className="button"
                onClick={() => {
                  setPhase({ at: "reading" });
                  load();
                }}
              >
                Try again
              </button>
            )}
      </div>
    );
  } else if (phase.at === "saved") {
    title = phase.view.title;
    const { line, place } = phase.view;
    body =
      line || place ? (
        <p className="b-delete-lead">
          <Saved words={line ?? ""} place={place} announce={setSaid} />
        </p>
      ) : null;
    foot = (
      <div className="b-actions b-delete-actions">
        {phase.view.done ? (
          <button type="button" className="button" onClick={close} data-testid="export-done">
            Done
          </button>
        ) : (
          <>
            <button type="button" className="button" onClick={close}>
              Close
            </button>
            <button
              type="button"
              className="button"
              onClick={() => void save(phase.read, phase.picture, phase.bytes)}
            >
              Try again
            </button>
          </>
        )}
      </div>
    );
  } else {
    const { read, picture } = phase;
    const facts = exportFacts(read, accounts, picture);
    body = (
      <>
        {/* Only the engine's read names a default: there, no gateway is named. */}
        <p className="b-hint b-export-intro">
          {read.defaultModel !== undefined ? ENGINE_EXPORT_INTRO : EXPORT_INTRO}
        </p>
        {phase.at === "review" && phase.changed && (
          <Note tone="warn" testId="export-changed">
            <p>{read.defaultModel !== undefined ? engineChangedSince(read.name) : CHANGED_SINCE}</p>
          </Note>
        )}
        <h3 className="b-group">{HOLDS_HEADING}</h3>
        <dl className="b-export-facts" data-testid="export-facts">
          {facts.map(([what, value]) => (
            <div key={what}>
              <dt>{what}</dt>
              <dd>
                {what === "Picture" && read.picture?.kind === "inline" && picture && (
                  <img className="b-export-picture" src={read.picture.url} alt="" />
                )}
                {value}
              </dd>
            </div>
          ))}
          <div data-testid="export-job">
            <dt>{JOB_ROW}</dt>
            <dd>
              {read.job === null ? (
                jobLeftOut(read, chosen.has("SOUL.md"))
              ) : (
                <>
                  <button
                    type="button"
                    className="unfold"
                    aria-expanded={jobShown}
                    onClick={() => setJobShown((was) => !was)}
                  >
                    {jobShown ? HIDE : SHOW}
                    <ChevronIcon className="unfold-chevron" />
                  </button>
                  {jobShown && <span className="b-export-job">{read.job}</span>}
                </>
              )}
            </dd>
          </div>
        </dl>
        <h3 className="b-group">{CHOOSE_HEADING}</h3>
        <ul className="b-copy-checks" data-testid="export-files">
          {(["AGENTS.md", "SOUL.md"] as const).map((file) => {
            const state = read.files[file];
            return (
              <li key={file}>
                <label className="b-delete-check b-copy-check">
                  <input
                    type="checkbox"
                    checked={chosen.has(file) && state.state === "present"}
                    disabled={state.state !== "present" || busy}
                    onChange={(event) =>
                      setChosen((was) => {
                        const next = new Set(was);
                        if (event.target.checked) next.add(file);
                        else next.delete(file);
                        return next;
                      })
                    }
                  />
                  {/* Only the engine's read names a default: there, no gateway is named. */}
                  <span>{exportFileLine(file, state, read.defaultModel !== undefined)}</span>
                </label>{" "}
                <InfoTip
                  id={`b-export-file-${file === "AGENTS.md" ? "agents" : "soul"}`}
                  about={INSTRUCTION_NAMES[file]}
                />
                <InfoCard id={`b-export-file-${file === "AGENTS.md" ? "agents" : "soul"}`}>
                  {instructionFileLine(file)}
                </InfoCard>
                {chosen.has(file) && state.state === "present" && (
                  <pre className="b-export-text" data-testid={`export-text-${file}`}>
                    {state.text}
                  </pre>
                )}
              </li>
            );
          })}
        </ul>
        {read.references !== undefined && read.references.length > 0 && (
          <>
            <h3 className="b-group">{givenFilesHeading(read.name)}</h3>
            <ul className="b-copy-checks" data-testid="export-given">
              {read.references.map((file) => {
                const text = given.get(file.name);
                return (
                  <li key={file.name}>
                    <label className="b-delete-check b-copy-check">
                      <input
                        type="checkbox"
                        checked={text !== undefined}
                        disabled={busy}
                        onChange={(event) => choose(file.name, event.target.checked)}
                      />
                      <span>
                        {givenFileLine(file.name, sizeWords(file.size))}
                        {file.imported && ` · ${CAME_WITH_IMPORT}`}
                      </span>
                    </label>
                    {text === null && <Wait>{GIVEN_FILE_READING}</Wait>}
                    {typeof text === "string" && <pre className="b-export-text">{text}</pre>}
                    {unread.has(file.name) && (
                      <p className="b-field-error" role="alert">
                        {givenFileUnread(file.name)}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
            <p className="b-hint">{given.size === 0 ? NO_GIVEN_FILES : GIVEN_FILES_NEED}</p>
          </>
        )}
        <Note tone="warn">
          <p>{EXPORT_WARNING}</p>
        </Note>
        <h3 className="b-group">{NEVER_HEADING}</h3>
        <ul className="b-list" data-testid="export-never">
          {NEVER_LINES.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {tooLarge && (
          <Note tone="danger" testId="export-too-large">
            <p>{GIVEN_FILES_TOO_LARGE}</p>
          </Note>
        )}
        {busy && <Wait>{WAITING_SAVE}</Wait>}
      </>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => load({ key: shownBytesKey(read, [...chosen], textsOf(given)) })}
        >
          Reload from {on ?? "gateway"}
        </button>
        <button
          type="button"
          className="button"
          data-variant="primary"
          disabled={busy || tooLarge || [...given.values()].includes(null)}
          data-testid="export-save"
          onClick={() => {
            try {
              void save(read, picture, writeBotFile(fileOf(read, picture)));
            } catch (error) {
              setPhase({ at: "read-failed", message: message(error) });
            }
          }}
        >
          Export file…
        </button>
      </div>
    );
  }

  return (
    <Dialog kind="copy" labelledBy="b-export-title" onClose={close} testId="export-bot">
      <div className="b-sheet" ref={rootRef} aria-busy={phase.at === "reading" || busy}>
        <header className="b-head">
          <h2 id="b-export-title" tabIndex={-1}>
            {title}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label="Close"
            title="Close (Esc)"
            disabled={busy}
            onClick={close}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body">{body}</div>
        <footer className="b-foot">{foot}</footer>
        <p className="visually-hidden" role="status" aria-live="polite">
          {said}
        </p>
      </div>
    </Dialog>
  );
}
