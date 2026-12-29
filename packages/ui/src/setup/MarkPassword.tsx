// Mark this Mac as yours with the password of the computer it is marked on: the part of the sheet
// (`MarkSheet` in `OwnMark.tsx`) that asks for it. It shows only after a press, once that computer was
// found to be the one known (`ownMarkAsk`), and names the account whose password it is. A press sends
// what was typed and leaves a new, empty field. The field is emptied as it goes, too: when the sheet
// is closed, or the host says that nothing may be asked for any more, as when this computer sleeps.
// What isn't done yet there is then not done. A connection that went is said in the sheet.
import type { OwnMarkAsk, OwnMarkEnd, OwnMarkTry } from "@clawtrate/core";
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { PhoneSheetHead } from "../PhoneCodeSheet.tsx";
import { OWN_MARK_WORDS as W } from "./own-mark-words.ts";
import { PAIRED_WORDS } from "./paired-device-words.ts";

/** How a try ended that is not tried again in the same field. */
export type Tried = Exclude<OwnMarkTry["kind"], "marked" | "wrong" | "failed" | "stopped">;

/** What the host found, with which the password may be asked for. */
export type Asks = Extract<OwnMarkAsk, { kind: "asks" }>;

/** `there`: the computer as a sentence names it, `homeId` its id. `here`: this one. */
export function MarkPassword({
  here,
  there,
  homeId,
  asks: { id, account, sends },
  onMarked,
  onTried,
  onFailed,
  onOver,
  onClose,
}: {
  here: string;
  there: string;
  homeId: string;
  asks: Asks;
  /** It is marked, the sheet still open or not. */
  onMarked: () => void;
  onTried: (how: Tried) => void;
  /** Nothing changed, and it can be tried again: what is said of the mark may be another by now. */
  onFailed: () => void;
  /** The host takes no password any more: what was typed is gone. */
  onOver: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const ids = useId();
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [filled, setFilled] = useState(false);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** Presses so far: each leaves a field of its own. */
  const [presses, setPresses] = useState(0);
  const busy = useRef(false);
  const over = useRef<OwnMarkEnd | null>(null);
  /** An input that goes, as at each press, is left empty. */
  const holds = useCallback((input: HTMLInputElement) => {
    field.current = input;
    return () => {
      input.value = "";
      field.current = null;
    };
  }, []);

  const send = (input: HTMLInputElement): Promise<OwnMarkTry> => {
    const password = input.value;
    input.value = "";
    return bridge.invoke({ type: "ownMarkPassword", homeId, password });
  };
  const leave = (how: OwnMarkEnd) => (how === "lost" ? onTried("lost") : onOver());
  const press = async () => {
    const input = field.current;
    if (busy.current || input === null || input.value === "") return;
    busy.current = true;
    const sent = send(input).catch((): OwnMarkTry => ({ kind: "failed" }));
    setFilled(false);
    setProblem(null);
    setRunning(true);
    setPresses((n) => n + 1);
    const { kind } = await sent;
    busy.current = false;
    if (kind === "marked") return onMarked();
    if (kind !== "wrong" && kind !== "failed" && kind !== "stopped") return onTried(kind);
    if (over.current !== null) return leave(over.current);
    setRunning(false);
    if (kind !== "wrong") onFailed();
    setProblem(kind === "wrong" ? W.wrongPassword : W.tried("failed", here, there));
  };
  const ended = useEffectEvent((how: OwnMarkEnd) => {
    over.current = how;
    // One that runs has nothing in the field, and says itself how it ended.
    if (!busy.current) leave(how);
  });
  useEffect(() => {
    let here = true;
    over.current = null;
    const end = (how: OwnMarkEnd) => {
      if (here) ended(how);
    };
    void bridge.invoke({ type: "ownMarkEnd", id }).then(end, () => end("replaced"));
    return () => {
      here = false;
    };
  }, [bridge, id]);
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      // Not where React only mounts it a second time.
      queueMicrotask(() => {
        if (!shown.current) void bridge.invoke({ type: "ownMarkStop" }).catch(() => {});
      });
    };
  }, [bridge]);
  // The field that was pressed from is gone: the keyboard waits on the button, then in the new field.
  useEffect(() => {
    if (presses > 0) (running ? button : field).current?.focus();
  }, [running, presses]);

  return (
    <form
      className="b-confirm other-sheet phone-sheet"
      data-screen="password"
      onSubmit={(event) => {
        event.preventDefault();
        void press();
      }}
    >
      <PhoneSheetHead title={W.title(here)} id="own-mark-title" onClose={onClose} />
      <p id={`${ids}-line`} className="own-mark-asks">
        {W.enterPassword(there, account)}
      </p>
      <div className="other-field">
        <input
          key={presses}
          ref={holds}
          type="password"
          aria-label={W.password}
          aria-describedby={`${ids}-line ${ids}-once`}
          aria-invalid={problem !== null || undefined}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          disabled={running}
          data-b-focus=""
          data-testid="own-mark-password"
          onChange={(event) => setFilled(event.target.value !== "")}
        />
      </div>
      {problem !== null && (
        <p className="b-field-error" role="alert">
          {problem}
        </p>
      )}
      <p className="other-fine" id={`${ids}-once`}>
        {W.usedOnce}
      </p>
      {sends && <p className="other-fine">{PAIRED_WORDS.markEmails}</p>}
      <p className="visually-hidden" role="status">
        {running && W.marking}
      </p>
      <div className="b-actions">
        <button type="button" className="button" data-variant="quiet" onClick={onClose}>
          {W.cancel}
        </button>
        <button
          ref={button}
          type="submit"
          className="button"
          data-variant="primary"
          aria-disabled={running || !filled || undefined}
        >
          {running ? W.marking : W.makeCode}
        </button>
      </div>
    </form>
  );
}
