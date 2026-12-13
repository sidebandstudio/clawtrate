// Export <Bot> (docs/design/bots.md section 26, F-049): the dialog reads the bot, shows exactly
// what the file will hold and what it never holds, and on "Export file…" builds the bytes from
// the values shown and the files ticked, and hands them to the host's save dialog (a browser
// downloads). It only reads, so every tier has it. Nothing is uploaded or sent anywhere: the
// file goes only where the person saves it. "Try again" after a failed save sends the same bytes.

import {
  botFileName,
  writeBotFile,
  type BotExportRead,
  type GatewayAccount,
  type SaveResult,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { CloseIcon, ChevronIcon } from "../icons.tsx";
import { newestOnly } from "./delete-words.ts";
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
  NEVER_HEADING,
  NEVER_LINES,
  saveView,
  shownBytesKey,
  SHOW,
  WAITING_SAVE,
  type SaveView,
} from "./file-words.ts";
import { JOB_ROW } from "./JobRow.tsx";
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

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
  bot: { id: string; name: string };
  accounts: GatewayAccount[];
  /** This app's version, for the file's `writtenBy`. */
  version: string;
  /** On the engine, the machine the bot lives on. */
  on?: string | undefined;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const [phase, setPhase] = useState<Phase>({ at: "reading" });
  const [chosen, setChosen] = useState<Set<"AGENTS.md" | "SOUL.md">>(() => new Set());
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
  // `before`: the values shown, so a reload that changes the selected bytes says so.
  const load = useCallback(
    (before: { key: string } | null = null) => {
      const newest = beginRead();
      bridge.invoke({ type: "readBotExport", botId: bot.id }).then(
        async (read) => {
          const picture = await decodePicture(read);
          if (!live.current || !newest()) return;
          setPhase({
            at: "review",
            read,
            picture,
            changed: before !== null && before.key !== shownBytesKey(read, [...chosen]),
          });
        },
        (error: unknown) =>
          live.current && newest() && setPhase({ at: "read-failed", message: message(error) }),
      );
    },
    [bridge, bot.id, beginRead, chosen],
  );
  // Read once when the dialog opens; Reload reads again.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    load();
  }, [load]);

  // The file from the values shown and the files ticked; the source isn't read again.
  const bytesOf = (read: BotExportRead, picture: Picture): Uint8Array =>
    writeBotFile({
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
    });

  const save = (read: BotExportRead, picture: Picture, bytes: Uint8Array) => {
    setPhase({ at: "saving", read, picture, bytes });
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
        <button type="button" className="button" data-variant="quiet" onClick={close}>
          Cancel
        </button>
      </div>
    );
  } else if (phase.at === "read-failed") {
    body = (
      <Note tone="danger">
        <p>
          <b>Couldn&apos;t read {bot.name}.</b> {phase.message} Try again.
        </p>
      </Note>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        <button type="button" className="button" data-variant="quiet" onClick={close}>
          Cancel
        </button>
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
      </div>
    );
  } else if (phase.at === "saved") {
    title = phase.view.title;
    body = phase.view.line ? <p className="b-delete-lead">{phase.view.line}</p> : null;
    foot = (
      <div className="b-actions b-delete-actions">
        {phase.view.done ? (
          <button type="button" className="button" onClick={close} data-testid="export-done">
            Done
          </button>
        ) : (
          <>
            <button type="button" className="button" data-variant="quiet" onClick={close}>
              Close
            </button>
            <button
              type="button"
              className="button"
              onClick={() => save(phase.read, phase.picture, phase.bytes)}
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
                "None"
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
        <Note tone="warn">
          <p>{EXPORT_WARNING}</p>
        </Note>
        <h3 className="b-group">{NEVER_HEADING}</h3>
        <ul className="b-list" data-testid="export-never">
          {NEVER_LINES.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        {busy && <Wait>{WAITING_SAVE}</Wait>}
      </>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        <button
          type="button"
          className="button"
          data-variant="quiet"
          disabled={busy}
          onClick={() => load({ key: shownBytesKey(read, [...chosen]) })}
        >
          Reload from {on ?? "gateway"}
        </button>
        <button
          type="button"
          className="button"
          disabled={busy}
          data-testid="export-save"
          onClick={() => {
            try {
              save(read, picture, bytesOf(read, picture));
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
