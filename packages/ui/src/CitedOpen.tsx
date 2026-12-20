// Under an answer that names a row or a page of a file the person asked about: one quiet button
// that opens the file in the Work pane there (#3864), beside the conversation. The file is the
// newest the bot handed over by that name; one the conversation no longer has, or whose content is
// gone, is never offered as current, and the line says so instead.

import { useContext } from "react";
import { useBridge } from "./bridge.tsx";
import { FileIcon } from "./icons.tsx";
import { shownStamp } from "./stamp.ts";
import { CITED_WORDS, useGone, type Cited } from "./work/cited-place.ts";
import { WorkLinksContext } from "./work/links.tsx";
import { opens, rowOf, type Handed } from "./work/reader-steps.ts";

export function CitedOpen({
  taskKey,
  cited,
  handed: all,
}: {
  taskKey: string;
  cited: Cited;
  /** The files the bot handed over in this conversation, in its order. */
  handed: readonly Handed[];
}) {
  const bridge = useBridge();
  const open = useContext(WorkLinksContext)?.openArtifact;
  const handed = all.filter((each) => each.file.name === cited.name).at(-1);
  const file = handed && opens(handed.file) ? handed.file : null;
  const gone = useGone(file);
  if (!open) return null;
  if (!handed || !file || gone)
    return (
      <p className="cited-place" data-testid="cited-gone">
        {handed && (file === null || gone)
          ? CITED_WORDS.gone(cited.name)
          : CITED_WORDS.notHere(cited.name)}
      </p>
    );
  return (
    <p className="cited-place">
      <button
        type="button"
        className="button"
        data-size="sm"
        data-testid="cited-open"
        aria-label={CITED_WORDS.openName(cited.name, cited.at)}
        title={CITED_WORDS.openName(cited.name, cited.at)}
        onClick={() =>
          open({
            taskKey,
            file,
            sentAt: handed.sentAt,
            shown: shownStamp(bridge.getState().connection),
            rowId: rowOf(file),
            at: cited.at,
          })
        }
      >
        <FileIcon aria-hidden="true" />
        {CITED_WORDS.open(cited.at)}
      </button>
    </p>
  );
}
