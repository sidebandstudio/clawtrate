// Under an answer that names a row or a page of the file its question quoted (#3880): one button
// that opens the file in the Work pane there, beside the conversation. A file the engine answered
// is gone, or one no longer in this conversation, is never offered: the line says so instead.
// While the conversation's older part isn't loaded, the press reads the task's files of that name
// sent before the question first, and opens only the one there is: with more than one, the line says
// so. When they can't all be read, nothing opens, not even a file of that name that is loaded, since
// an older one may not be: the button stays, and the line says the files couldn't be loaded. A press
// on a chat left, a connection changed, or another file chosen (#4223) before the list came opens
// nothing.

import { gatewayStamp, type ChatFile, type HandedFileList } from "@clawtrate/core";
import { useContext, useEffect, useRef, useState } from "react";
import { useBridge } from "./bridge.tsx";
import { FileIcon } from "./icons.tsx";
import { shownStamp, type ShownStamp } from "./stamp.ts";
import { CITED_WORDS, pressChoice, useGone, type Cited } from "./work/cited-place.ts";
import type { ArtifactRequest } from "./work/artifact-request.ts";
import { choose, WorkLinksContext } from "./work/links.tsx";
import { rowOf, type Handed } from "./work/reader-steps.ts";

/** What an offer is: a line a press found holds only while the offer stays the same. */
const offerKey = (cited: Cited) =>
  cited.kind === "open"
    ? JSON.stringify([cited.name, cited.at, cited.handed?.file.artifactId ?? null, cited.check])
    : null;

const sameStamp = (a: ShownStamp, b: ShownStamp) =>
  a.gatewayId === b.gatewayId && a.target === b.target && a.connectedAt === b.connectedAt;

export function CitedOpen({ taskKey, cited }: { taskKey: string; cited: Cited }) {
  const bridge = useBridge();
  const open = useContext(WorkLinksContext)?.openArtifact;
  // The file a press opened from the part not loaded: once it is found to be gone, the line says so
  // as for a loaded one (#4223).
  const [opened, setOpened] = useState<{ key: string; file: ChatFile } | null>(null);
  const loaded = cited.kind === "open" ? (cited.handed?.file ?? null) : null;
  const gone = useGone(opened && opened.key === offerKey(cited) ? opened.file : loaded);
  const [found, setFound] = useState<{
    key: string;
    said: "many" | "not-here" | "unread";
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
  const said = found && found.key === offerKey(cited) ? found.said : null;
  // The button the person pressed is gone: the line in its place takes the focus it had. Focus
  // the person has moved elsewhere since stays there.
  useEffect(() => {
    if (said && document.activeElement === document.body) line.current?.focus();
  }, [said]);
  if (!open) return null;
  if (cited.kind === "not-here" || gone || (said && said !== "unread"))
    return (
      <p
        ref={line}
        className="cited-place"
        data-testid={said === "many" ? "cited-many" : "cited-gone"}
        tabIndex={said ? -1 : undefined}
      >
        {said === "many"
          ? CITED_WORDS.many(cited.name)
          : gone
            ? CITED_WORDS.gone(cited.name)
            : CITED_WORDS.notHere(cited.name)}
      </p>
    );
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
  const press = async () => {
    const connection = bridge.getState().connection;
    const shown = shownStamp(connection);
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
        named: { title: cited.name, before: cited.before },
      });
    } catch {
      list = null;
    }
    reading.current = false;
    if (!mounted.current || !newest.current()) return;
    if (!sameStamp(shown, shownStamp(bridge.getState().connection))) return;
    const choice = pressChoice(cited, list);
    if (choice && "open" in choice) {
      setOpened({ key: offerKey(cited)!, file: choice.open.file });
      open(opening(choice.open, shown));
    } else {
      const why = choice === null ? "unread" : "many" in choice ? "many" : "not-here";
      setFound({ key: offerKey(cited)!, said: why });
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
