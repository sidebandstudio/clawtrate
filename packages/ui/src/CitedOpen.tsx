// Under an answer that names a row or a page of the file its question quoted (#3880): one button
// that opens the file in the Work pane there, beside the conversation. A file the engine answered
// is gone, or one no longer in this conversation, is never offered: the line says so instead.
// While the conversation's older part isn't loaded, the press reads the task's files of that name
// sent before the question first, and opens only the one there is. One sent since, before the answer,
// is in that list too: the loaded part holds only its newest files, so it may be missing there while
// the question isn't (#5262), and the answer may be about it. With more than one, the line says so,
// over a button for each with when it was sent and its size, newest first (the newest 200): the one
// chosen opens at the same place (#4223). When the list can't be read to its end, nothing opens, not
// even a file of that name that is loaded, since an older one may not be: the button stays, and
// the line says the files couldn't be loaded. A press on a chat left, a connection changed, or
// another file chosen (#4223) before the list came opens nothing.

import { gatewayStamp, type HandedFileList } from "@clawtrate/core";
import { useContext, useEffect, useRef, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { stampTime } from "./format.ts";
import { FileIcon } from "./icons.tsx";
import { shownStamp, type ShownStamp } from "./stamp.ts";
import { CITED_WORDS, loadedFiles, pressChoice, useKept, type Cited } from "./work/cited-place.ts";
import { formatSize } from "./work/files-format.ts";
import type { ArtifactRequest } from "./work/artifact-request.ts";
import { choose, WorkLinksContext } from "./work/links.tsx";
import { rowOf, type Handed } from "./work/reader-steps.ts";

/**
 * What an offer is: what a press found holds while the offer stays the same. The files loaded are no
 * part of it: a person scrolls up to compare the files, and what a press read was all of them.
 */
const offerKey = (cited: Cited) =>
  cited.kind === "open" ? JSON.stringify([cited.name, cited.at, cited.before]) : null;

/** The files of one name shown before "2 more". */
const FILES_SHOWN = 3;

/** When a file was sent, and its size: "Today 9:41 AM · 507 B". */
const sentWords = ({ file, sentAt }: Handed) =>
  [sentAt === null ? "" : stampTime(sentAt), formatSize(file.sizeBytes)]
    .filter(Boolean)
    .join(" · ");

/** The files of one name, newest first, each a button that opens it at the place named. */
function CitedFiles({
  cited,
  files,
  onOpen,
}: {
  cited: Extract<Cited, { kind: "open" }>;
  files: readonly Handed[];
  onOpen: (handed: Handed) => void;
}) {
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  // The button pressed is gone: the first file it brought takes the focus it had.
  useEffect(() => {
    if (all) list.current?.querySelectorAll("button")[FILES_SHOWN]?.focus();
  }, [all]);
  const shown = all ? files : files.slice(0, FILES_SHOWN);
  return (
    <ul ref={list} className="cited-files" aria-label={cited.name}>
      {shown.map((each) => (
        <li key={each.file.artifactId}>
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`${CITED_WORDS.openName(cited.name, cited.at)}, ${sentWords(each)}`}
            onClick={() => onOpen(each)}
          >
            <FileIcon aria-hidden="true" />
            {sentWords(each)}
          </button>
        </li>
      ))}
      {shown.length < files.length && (
        <li>
          <button type="button" className="button" data-size="sm" onClick={() => setAll(true)}>
            {CITED_WORDS.more(files.length - shown.length)}
          </button>
        </li>
      )}
    </ul>
  );
}

const sameStamp = (a: ShownStamp, b: ShownStamp) =>
  a.gatewayId === b.gatewayId && a.target === b.target && a.connectedAt === b.connectedAt;

export function CitedOpen({
  taskKey,
  cited,
  answerId,
}: {
  taskKey: string;
  cited: Cited;
  answerId: string;
}) {
  const bridge = useBridge();
  const open = useContext(WorkLinksContext)?.openArtifact;
  // The file a press opened from the part not loaded: once it is found to be gone, the line says so
  // as for a loaded one (#4223).
  const [opened, setOpened] = useState<{ key: string; file: Handed } | null>(null);
  const [found, setFound] = useState<{
    key: string;
    said: "many" | "not-here" | "unread";
    /** The files of that name, newest first, when there are several. */
    files?: Handed[];
  } | null>(null);
  const reading = useRef(false);
  const newest = useRef<() => boolean>(() => true);
  const mounted = useRef(false);
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const key = offerKey(cited);
  const now = found?.key === key ? found : null;
  const check = cited.kind === "open" && cited.check;
  // Once the conversation is loaded from its start, there is nothing left to read.
  const said = now?.said === "unread" && !check ? null : (now?.said ?? null);
  // Until a press has read the list, an older file of that name may still be there.
  const loaded = check ? [] : loadedFiles(cited);
  const files = opened?.key === key ? [opened.file] : (now?.files ?? loaded);
  const kept = useKept(files);
  const gone = files.length > 0 && kept.length === 0;
  // The button the person pressed is gone: the line in its place takes the focus it had. Focus
  // the person has moved elsewhere since stays there.
  useEffect(() => {
    if (said && document.activeElement === document.body) line.current?.focus();
  }, [said]);
  if (!open) return null;
  const many = said === "many" && !gone;
  const words = (
    <p
      ref={line}
      className="cited-place"
      data-testid={many ? "cited-many" : "cited-gone"}
      tabIndex={said ? -1 : undefined}
    >
      {many
        ? CITED_WORDS.many(cited.name)
        : gone
          ? CITED_WORDS.gone(cited.name)
          : CITED_WORDS.notHere(cited.name)}
    </p>
  );
  if (cited.kind === "not-here" || gone || said === "not-here") return words;
  const opening = (
    handed: Handed,
    shown: ShownStamp,
  ): Omit<ArtifactRequest, "nonce" | "openedOn"> => ({
    taskKey,
    file: handed.file,
    sentAt: handed.sentAt,
    shown,
    rowId: rowOf(handed.file),
    at: cited.at,
  });
  if (many)
    return (
      <>
        {words}
        <CitedFiles
          cited={cited}
          files={kept}
          onOpen={(each) => open(opening(each, shownStamp(bridge.getState().connection)))}
        />
      </>
    );
  const press = async () => {
    const connection = bridge.getState().connection;
    const shown = shownStamp(connection);
    if (!cited.check && cited.earlier) {
      setFound({ key: offerKey(cited)!, said: "many", files: loadedFiles(cited) });
      return;
    }
    if (!cited.check) {
      open(opening(cited.handed, shown));
      return;
    }
    // One read at a time: a press while the list is read is only the newest choice again.
    newest.current = choose();
    if (reading.current) return;
    reading.current = true;
    setFound(null);
    let list: HandedFileList | null;
    try {
      list = await bridge.invoke({
        type: "listHandedFiles",
        key: taskKey,
        stamp: gatewayStamp(connection),
        named: { title: cited.name, before: cited.before, until: answerId },
      });
    } catch {
      list = null;
    }
    reading.current = false;
    if (!mounted.current || !newest.current()) return;
    if (!sameStamp(shown, shownStamp(bridge.getState().connection))) return;
    const choice = pressChoice(cited, list);
    if (choice && "open" in choice) {
      setOpened({ key: offerKey(cited)!, file: choice.open });
      open(opening(choice.open, shown));
    } else {
      const why = choice === null ? "unread" : "many" in choice ? "many" : "not-here";
      const several = choice && "many" in choice ? { files: choice.many } : {};
      setFound({ key: offerKey(cited)!, said: why, ...several });
    }
  };
  const label = CITED_WORDS.openName(cited.name, cited.at);
  return (
    <p className="cited-place">
      <button
        type="button"
        className="button"
        data-size="sm"
        data-testid="cited-open"
        aria-label={label}
        title={label}
        onClick={() => void press()}
      >
        <FileIcon aria-hidden="true" />
        {CITED_WORDS.open(cited.at)}
      </button>
      {said === "unread" && <span role="status">{CITED_WORDS.unread}</span>}
    </p>
  );
}
