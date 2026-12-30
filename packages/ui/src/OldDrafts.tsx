// On This Mac's own engine, the drafts of this chat an older build kept under the engine's address
// of each launch (#2608): one quiet line above the composer saying they are there, opening to each
// copy's words and linked tasks, with Use and Discard. Nothing goes into the composer, and nothing
// is sent, until the person chooses; Use adds that copy to the draft, and the others stay.

import { useContext, useState } from "react";
import { flushSync } from "react-dom";
import type { AddDraft } from "./Composer.tsx";
import { answerPress } from "./draft-answers.ts";
import { ChevronIcon } from "./icons.tsx";
import { discardStale, retireStale, staleDrafts, type StaleDraft } from "./legacy-drafts.ts";
import { ThreadChipFace, ThreadLinksContext, useThreadChip } from "./ThreadLink.tsx";

export const oldDraftsWords = (count: number) =>
  count === 1 ? "A draft from before the update" : `${count} drafts from before the update`;

function read(taskKey: string): StaleDraft[] {
  try {
    return staleDrafts(localStorage, taskKey);
  } catch {
    return [];
  }
}

export function OldDrafts({
  scope,
  taskKey,
  addDraft,
  onAnnounce,
}: {
  /** Where this chat's draft is kept now (`draftScopeOf`). */
  scope: string;
  taskKey: string;
  addDraft: React.RefObject<AddDraft | null>;
  onAnnounce: (text: string) => void;
}) {
  const [copies, setCopies] = useState(() => read(taskKey));
  const [open, setOpen] = useState(false);
  if (copies.length === 0) return null;
  return (
    <div className="c-composer-notes">
      <section
        className="c-composer-note old-drafts"
        data-tone="neutral"
        aria-label="Drafts from before the update"
        data-testid="old-drafts"
      >
        <button
          type="button"
          className="unfold"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {oldDraftsWords(copies.length)}
          <ChevronIcon className="unfold-chevron" />
        </button>
        {open && (
          <ul className="old-drafts-list">
            {copies.map((copy) => (
              <li key={copy.from} data-testid="old-draft">
                <div className="old-draft-body">
                  {copy.words && <p className="old-draft-words">{copy.words}</p>}
                  {copy.linked.length > 0 && (
                    <ul className="chips">
                      {copy.linked.map((key) => (
                        <LinkedTask key={key} taskKey={key} />
                      ))}
                    </ul>
                  )}
                </div>
                <div className="name-line-actions">
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    onClick={() => {
                      const add = addDraft.current;
                      if (!add || answerPress(`${scope}|${taskKey}`)) return;
                      // The composer keeps its linked tasks as it renders: the copy goes only once
                      // its draft is kept whole.
                      flushSync(() => add(copy.words, copy.linked));
                      try {
                        retireStale(localStorage, copy, `${scope}|${taskKey}`);
                      } catch {
                        // Storage may be unavailable: the copy stays listed, and nothing is lost.
                      }
                      setCopies(read(taskKey));
                      onAnnounce("Added to your draft.");
                    }}
                  >
                    Use
                  </button>
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    onClick={() => {
                      try {
                        discardStale(localStorage, copy.from);
                      } catch {
                        return;
                      }
                      setCopies(read(taskKey));
                      onAnnounce("Draft discarded.");
                    }}
                  >
                    Discard
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** A task the old copy linked, as the composer's chip draws it. */
function LinkedTask({ taskKey }: { taskKey: string }) {
  const links = useContext(ThreadLinksContext);
  const chip = useThreadChip({ gateway: links?.gatewayId ?? "", key: taskKey }, "");
  return (
    <li className="thread-link" data-state={chip.state === "open" ? undefined : chip.state}>
      <ThreadChipFace chip={chip} />
    </li>
  );
}
