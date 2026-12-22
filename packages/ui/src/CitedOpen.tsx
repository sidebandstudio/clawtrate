// Under an answer that names a row or a page of the file its question quoted (#3880): one button
// that opens the file in the Work pane there, beside the conversation. A file the engine answered
// is gone, or one no longer in this conversation, is never offered: the line says so instead.

import { useContext } from "react";
import { useBridge } from "./bridge.tsx";
import { FileIcon } from "./icons.tsx";
import { shownStamp } from "./stamp.ts";
import { CITED_WORDS, useGone, type Cited } from "./work/cited-place.ts";
import { WorkLinksContext } from "./work/links.tsx";
import { rowOf } from "./work/reader-steps.ts";

export function CitedOpen({ taskKey, cited }: { taskKey: string; cited: Cited }) {
  const bridge = useBridge();
  const open = useContext(WorkLinksContext)?.openArtifact;
  const file = cited.kind === "open" ? cited.handed.file : null;
  const gone = useGone(file);
  if (!open) return null;
  if (cited.kind === "not-here" || gone)
    return (
      <p className="cited-place" data-testid="cited-gone">
        {gone ? CITED_WORDS.gone(cited.name) : CITED_WORDS.notHere(cited.name)}
      </p>
    );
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
        onClick={() =>
          open({
            taskKey,
            file: cited.handed.file,
            sentAt: cited.handed.sentAt,
            shown: shownStamp(bridge.getState().connection),
            rowId: rowOf(cited.handed.file),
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
