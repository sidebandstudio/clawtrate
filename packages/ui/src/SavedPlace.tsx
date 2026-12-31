// After a save on this computer: what it said, and the button that shows the file in its folder. The
// page holds the host's receipt for the place, never the path (`SavedPlace`). A browser's download
// has none, so there the words stand alone.

import type { SavedPlace } from "@clawtrate/core";
import { useRef, useState } from "react";
import { useBridge } from "./bridge.tsx";
import type { DownloadOutcome } from "./work/download.ts";

const MISSING = "Couldn’t find the saved file.";

type Props = {
  words: string;
  place?: SavedPlace | undefined;
  /** Says that the file is no longer there, where the words stand in no live region. */
  announce?: ((text: string) => void) | undefined;
};

export function Saved({ words, place, announce }: Props) {
  const bridge = useBridge();
  if (!place || !bridge.showPicture) return words;
  const show = (id: string) => bridge.showPicture!(id);
  return <SavedHere key={place.id} {...{ words, place, announce, show }} />;
}

function SavedHere({
  words,
  place,
  announce,
  show,
}: Props & { place: SavedPlace; show: (id: string) => Promise<boolean> }) {
  const [missing, setMissing] = useState(false);
  const line = useRef<HTMLSpanElement>(null);
  const press = () => {
    const gone = () => {
      // The button goes with this. Focus on it stays on the line.
      if (line.current?.contains(document.activeElement)) line.current.focus();
      setMissing(true);
      announce?.(MISSING);
    };
    void show(place.id).then((found) => {
      if (!found) gone();
    }, gone);
  };
  return (
    <span className="saved-line" ref={line} tabIndex={-1}>
      {missing ? (
        MISSING
      ) : (
        <>
          {words && <span>{words}</span>}
          <button type="button" className="button" data-size="sm" onClick={press}>
            {place.showLabel}
          </button>
        </>
      )}
    </span>
  );
}

/** What a file's Copy or Save says on screen: why it failed, or where the file was saved. */
export type FileNote = string | { words: string; place: SavedPlace } | null;

export function saveNote(result: DownloadOutcome): FileNote {
  if (!result.ok) return `${result.announcement} ${result.detail ?? ""}`;
  return result.place ? { words: result.announcement, place: result.place } : null;
}

export function FileNoteLine({
  note,
  announce,
}: {
  note: FileNote;
  announce: (text: string) => void;
}) {
  if (!note) return null;
  if (typeof note === "string")
    return (
      <p className="files-alert" role="status">
        {note}
      </p>
    );
  // The save was announced already, so this line is no live region.
  return (
    <p className="files-alert" data-tone="quiet">
      <Saved {...note} announce={announce} />
    </p>
  );
}
