// A bot's notes, those it wrote for itself and those brought over, last on its Memory page: listed
// by name and day, and each opened in the reader its other files open in (`work/Reader.tsx`).
// Nothing here changes one.

import type { ConnectionState, MemoryFile } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { stampTime } from "../format.ts";
import { ChevronIcon } from "../icons.tsx";
import { Reader } from "../work/Reader.tsx";
import { ReadingContext } from "../work/reading.ts";
import { MemoryList } from "./BotMemory.tsx";
import {
  BACK_TO_MEMORY,
  noteName,
  noteOrigin,
  NOTES,
  notesLine,
  noteTime,
  noteTitle,
  ownNotes,
} from "./memory-groups.ts";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The group: nothing of it while the bot has no notes. */
export function BotNotes({
  botId,
  name,
  connection,
  visible,
  activity,
  onRead,
  onOpen,
}: {
  botId: string;
  name: string;
  connection: ConnectionState;
  /** The list is read again each time it is. */
  visible: boolean;
  activity: string;
  /** The list read last is drawn. */
  onRead: () => void;
  onOpen: (note: MemoryFile, row: HTMLElement) => void;
}) {
  const bridge = useBridge();
  const [notes, setNotes] = useState<MemoryFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const online = connection.status === "connected";
  useEffect(() => {
    if (!online || !visible) return;
    let active = true;
    bridge.invoke({ type: "listMemory", botId }).then(
      ({ files }) => {
        if (!active) return;
        setNotes(ownNotes(files));
        setError(null);
      },
      (failed: unknown) => active && setError(errorText(failed)),
    );
    return () => {
      active = false;
    };
  }, [bridge, botId, online, visible, revision, activity, connection.connectedAt]);
  useEffect(onRead, [notes]); // eslint-disable-line react-hooks/exhaustive-deps
  if (notes.length === 0 && error === null) return null;
  return (
    <section data-group="notes">
      <h4 className="b-group">{NOTES}</h4>
      <p className="b-hint">{notesLine(name, notes)}</p>
      {error !== null && (
        <p role="alert">
          Couldn't read this. {error}{" "}
          <button type="button" className="button" onClick={() => setRevision((at) => at + 1)}>
            Try again
          </button>
        </p>
      )}
      <MemoryList
        facts
        items={notes}
        row={(note) => {
          const origin = noteOrigin(note, noteTime);
          return (
            <div key={note.path}>
              <button
                type="button"
                className="b-open"
                disabled={!online}
                onClick={(event) => onOpen(note, event.currentTarget)}
              >
                <span className="b-open-body">
                  <span className="b-row-main">
                    <span>{noteName(note.path)}</span>
                    {origin !== null && <small>{origin}</small>}
                  </span>
                  {origin === null && note.modifiedAt !== null && (
                    <span className="b-open-value">
                      <span>{noteTime(note.modifiedAt)}</span>
                    </span>
                  )}
                </span>
                <ChevronIcon />
              </button>
            </div>
          );
        }}
      />
    </section>
  );
}

const nothing = () => {};

/** One note, in the reader. */
export function NotePage({
  botId,
  name,
  note,
  visible,
  revision,
  announce,
  onBack,
}: {
  botId: string;
  name: string;
  note: MemoryFile;
  visible: boolean;
  revision: string;
  announce: (message: string) => void;
  onBack: () => void;
}) {
  const bridge = useBridge();
  const title = useRef<HTMLHeadingElement>(null);
  const [now] = useState(() => Date.now());
  useEffect(() => title.current?.focus(), []);
  const file = noteTitle(note.path);
  const folder = noteName(note.path).split("/").slice(0, -1).join("/");
  return (
    <div
      data-testid="note-page"
      onKeyDown={(event) => {
        // The reader's Back says so, as in Files.
        if (!(event.metaKey || event.ctrlKey) || event.key !== "[") return;
        event.preventDefault();
        onBack();
      }}
    >
      {/* The page beside keeps its width: only a file open in the pane asks for the reading one. */}
      <ReadingContext.Provider value={nothing}>
        <Reader
          bridge={bridge}
          visible={visible}
          revision={revision}
          source={{
            ...{ kind: "workspace", botId, path: note.path, name: `${file}.md` },
            ...{ folder, size: null, key: null },
          }}
          bot={name}
          transcript={undefined}
          list={null}
          now={now}
          initialView={null}
          focusStep={null}
          backLabel={BACK_TO_MEMORY}
          onBack={onBack}
          onShowInChat={null}
          announce={announce}
          headingRef={title}
          heading={file}
          dated={(at) => {
            // Written since it was listed, it is no longer as it came.
            const { broughtAt: _came, ...changed } = { ...note, modifiedAt: at };
            const shown = Math.trunc(at) === note.modifiedAt ? note : changed;
            return noteOrigin(shown, (each) => stampTime(each, now)) ?? stampTime(at, now);
          }}
        />
      </ReadingContext.Provider>
    </div>
  );
}
