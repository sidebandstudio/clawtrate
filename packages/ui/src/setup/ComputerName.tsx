// Settings › Computers › another computer: the Name row of its first card, with Rename beside it.
// The name is the person's own for it, kept on this computer only. An empty field goes back to the
// computer's own name.
import { isDeviceName, type MachineResult } from "@clawtrate/core";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { MACHINES_WORDS as W } from "./machine-words.ts";
import { PAIRED_WORDS as P } from "./paired-device-words.ts";

/**
 * The row for `computer`, null for one with no name of its own to go back to. What is typed is held
 * by the page, so it stays when the card around the row changes with the computer's state. `onGone`:
 * it isn't listed any more.
 */
export function useComputerName({
  computer: { homeId, name, ownName, called },
  announce,
  onGone,
}: {
  computer: {
    homeId?: string;
    /** As a sentence has it inside, with its short code when it has one (`homeInside`). */
    name: string;
    ownName?: string;
    called?: string;
  };
  announce: ((text: string) => void) | null;
  onGone: () => void;
}): ReactNode {
  const bridge = useBridge();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [of, setOf] = useState(homeId);
  if (of !== homeId) {
    setOf(homeId);
    setDraft(null);
    setSaving(false);
    setProblem(null);
  }
  // The computer whose page is open: an answer for another one, or after the page, does nothing.
  const open = useRef(homeId);
  useLayoutEffect(() => {
    open.current = homeId;
    return () => {
      open.current = undefined;
    };
  }, [homeId]);
  const field = useRef<HTMLInputElement>(null);
  const rename = useRef<HTMLButtonElement>(null);
  // The keyboard goes into the field as it opens, stays in it, or on Rename, when the card around
  // the row changes, and goes back to Rename as the field closes: never away from where the person
  // put it meanwhile. Whether Rename has it is read while the card it is in is still there.
  const onRename = rename.current !== null && document.activeElement === rename.current;
  const drawn = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const was = drawn.current;
    const now = field.current ?? rename.current;
    if (now === was) return;
    drawn.current = now;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    if (now === field.current || was?.tagName === "INPUT" || onRename) now?.focus();
  });
  const id = useId();

  if (homeId === undefined || ownName === undefined) return null;

  const close = () => {
    setDraft(null);
    setProblem(null);
  };
  const save = () => {
    if (saving || draft === null) return;
    const typed = draft.trim();
    const next = typed === "" || typed === ownName ? null : typed;
    if (next === (called ?? null)) return close();
    if (next !== null && !isDeviceName(next))
      return setProblem(P.refused("name", name, "rename", ""));
    setProblem(null);
    setSaving(true);
    const answered = (result: MachineResult | undefined) => {
      if (open.current !== homeId) return;
      setSaving(false);
      if (result?.state === "renamed") {
        close();
        announce?.(P.renamed(next ?? ownName));
      } else if (result?.state === "not-found") onGone();
      else
        setProblem(
          result?.state === "save-failed"
            ? P.refused("other", name, "rename", "")
            : P.unknown(name, "rename"),
        );
    };
    bridge
      .invoke({ type: "otherComputerRename", homeId, name: next })
      .then(answered, () => answered(undefined));
  };

  // What an empty field goes back to stays in sight while a new name is typed.
  const own = called !== undefined && <small id={`${id}-own`}>{W.ownName(ownName)}</small>;
  const about = [own && `${id}-own`, problem !== null && `${id}-problem`].filter(Boolean);
  return (
    <>
      <div className="settings-card-row pd-row" data-testid="computer-name">
        {draft !== null ? (
          <form
            className="pd-rename"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <input
              ref={field}
              className="input"
              type="text"
              aria-label={P.nameField(name)}
              aria-invalid={problem !== null || undefined}
              aria-describedby={about.join(" ") || undefined}
              autoComplete="off"
              spellCheck={false}
              placeholder={ownName}
              value={draft}
              readOnly={saving}
              onChange={(event) => {
                if (!saving) setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                // Escape closes the field, not Settings; not while its name is being saved.
                event.preventDefault();
                event.stopPropagation();
                if (!saving) close();
              }}
            />
            <span className="pd-acts">
              <button
                type="submit"
                className="button"
                data-variant="primary"
                aria-disabled={saving || undefined}
              >
                {saving ? P.saving : P.save}
              </button>
              <button
                type="button"
                className="button"
                aria-disabled={saving || undefined}
                onClick={() => {
                  if (!saving) close();
                }}
              >
                {P.cancel}
              </button>
            </span>
            {own}
          </form>
        ) : (
          <>
            <span className="settings-card-text">
              <span className="settings-card-title">{W.nameRow}</span>
              <small>{called ?? ownName}</small>
              {own}
            </span>
            <span className="pd-acts">
              <button
                type="button"
                className="button"
                data-size="sm"
                ref={rename}
                aria-label={`${P.rename} ${name}`}
                onClick={() => setDraft(called ?? "")}
              >
                {P.rename}
              </button>
            </span>
          </>
        )}
      </div>
      {problem !== null && (
        <p
          id={`${id}-problem`}
          className="form-error"
          role="alert"
          data-testid="computer-name-problem"
        >
          {problem}
        </p>
      )}
    </>
  );
}
