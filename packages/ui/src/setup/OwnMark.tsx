// Settings › Computers › the computer in use: this device marked as the owner's own there. A row
// says whether it is, makes a code to be marked with, or takes the mark back; the sheet shows the
// code, where it is typed and how it ended, as the engine says it. The host asks the engine and
// builds the line for Terminal (`host/owner-mark.ts`): this screen only shows it, or asks by the
// computer's id for it to be opened. The code is held here while its sheet is open, and nowhere
// else. Closing the sheet lets the code run out.
import {
  noDeviceMarkWords,
  type OwnMark as Mark,
  type OwnMarkCode,
  type OwnMarkEnd,
} from "@clawtrate/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge } from "../bridge.tsx";
import { CommandLine } from "../ConnectScreen.tsx";
import { CopyFace, useCopied } from "../copied.tsx";
import { CheckIcon } from "../icons.tsx";
import { clock, PhoneSheetHead } from "../PhoneCodeSheet.tsx";
import { OWN_MARK_ROW, OWN_MARK_WORDS as W } from "./own-mark-words.ts";
import { outcomeNote, type Note } from "./paired-devices.ts";
import { PAIRED_WORDS } from "./paired-device-words.ts";

type Made = Extract<OwnMarkCode, { kind: "made" }>;
/** The sheet: the code, until its request ended, and then only how. */
type Sheet = { code: Made } | { end: OwnMarkEnd };

/** "ABCD EFGH": a code in two halves, as it is easiest to type. */
const halves = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;

/**
 * `there`: the computer as a sentence names it, and `homeId` its id where it has one. `here`: this
 * one. `network`: this Mac's name on the network, where its own background engine marks it: the sheet
 * says that one, for the person to compare with what Terminal asks. `connectedOn`: the connection it
 * is on; null while it isn't connected, when only a sheet already open shows. `told`: how many times the engine told this device of a mark; at each its own
 * mark is read again, whichever window made the code and however the connection went meanwhile.
 * `opened`: Settings was opened for this row, so it takes the keyboard once it is there.
 */
export function OwnMark({
  here,
  there,
  network,
  homeId,
  connectedOn,
  noDeviceMark = false,
  told,
  opened = false,
  announce,
}: {
  here: string;
  there: string;
  network?: string | undefined;
  homeId: string | undefined;
  connectedOn: string | null;
  noDeviceMark?: boolean;
  told?: number | undefined;
  opened?: boolean;
  announce: ((text: string) => void) | null;
}) {
  const bridge = useBridge();
  const [mark, setMark] = useState<Mark>({ kind: "none", unread: true });
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [pending, setPending] = useState<"code" | "drop" | null>(null);
  const row = useRef<HTMLDivElement>(null);
  // Another connection: what was read, said or pressed on the last one is over. A sheet stays, to
  // say that its code went with it.
  const [shownFor, setShownFor] = useState(connectedOn);
  if (shownFor !== connectedOn) {
    setShownFor(connectedOn);
    setMark({ kind: "none", unread: true });
    setNote(null);
    setPending(null);
  }
  // The connection's own lifetime, counted on: an answer from before it changed does nothing here.
  const life = useRef(0);
  const asked = useRef(0);
  const leave = useCallback(() => {
    life.current++;
  }, []);
  useLayoutEffect(() => leave, [connectedOn, leave]);

  /** `keep`: the row stays when nothing is offered any more, to say why no code came. */
  const load = useCallback(
    async (keep = false): Promise<Mark> => {
      const lived = life.current;
      const mine = ++asked.current;
      const read = await bridge
        .invoke({ type: "ownMark" })
        .catch((): Mark => ({ kind: "none", unread: true }));
      if (lived !== life.current || mine !== asked.current) return read;
      if (!keep || read.kind !== "none") setMark(read);
      // Marked while nothing could be heard of it: an open sheet says so all the same.
      if (read.kind === "mine") setSheet((open) => (open === null ? null : { end: "marked" }));
      return read;
    },
    [bridge],
  );
  useEffect(() => {
    if (connectedOn !== null) void load();
  }, [connectedOn, told, noDeviceMark, load]);

  /** The code waiting now, whose end is still heard with its sheet closed. */
  const waiting = useRef<string | null>(null);
  useEffect(
    () => () => {
      waiting.current = null;
    },
    [],
  );
  const follow = async (id: string) => {
    waiting.current = id;
    const end = await bridge.invoke({ type: "ownMarkEnd", id }).catch((): OwnMarkEnd => "lost");
    if (waiting.current !== id) return;
    waiting.current = null;
    setSheet((open) => (open === null ? null : { end }));
    if (end === "marked") {
      announce?.(W.marked(here, there));
      void load();
    } else if (end === "gone") void load();
  };

  const makeCode = async () => {
    if (pending !== null) return;
    const lived = life.current;
    setNote(null);
    setPending("code");
    const made = await bridge
      .invoke({ type: "ownMarkCode" })
      .catch((): OwnMarkCode => ({ kind: "failed" }));
    if (lived !== life.current) return;
    if (made.kind === "failed") {
      // Refused once it is marked, too: then the row, or the sheet, says that instead.
      const read = await load(true);
      if (lived !== life.current) return;
      setPending(null);
      if (read.kind !== "mine") setNote({ text: W.codeFailed(there), alert: true });
      return;
    }
    setPending(null);
    setSheet({ code: made });
    void follow(made.id);
  };

  const drop = async () => {
    if (pending !== null) return;
    const lived = life.current;
    setNote(null);
    setPending("drop");
    const answer = await bridge
      .invoke({ type: "ownMarkDrop" })
      .catch(() => ({ kind: "unknown" }) as const);
    if (lived !== life.current) return;
    if (answer.kind === "done") announce?.(PAIRED_WORDS.unmarked(W.mine(here)));
    // A line that starts with it names it as one does.
    const name = answer.kind === "failed" ? W.mine(here) : here;
    setNote(outcomeNote(answer, "unmark", name, there, "listed"));
    await load();
    if (lived === life.current) setPending(null);
  };

  const mine = mark.kind === "mine";
  const listed = connectedOn !== null && (mark.kind !== "none" || (noDeviceMark && !mark.unread));
  const toRow = useRef(opened);
  useEffect(() => {
    if (!listed || !toRow.current) return;
    toRow.current = false;
    row.current?.scrollIntoView?.({ block: "center" });
    (row.current?.querySelector("button") ?? row.current)?.focus({ preventScroll: true });
  }, [listed]);
  return (
    <>
      {listed && (
        <div className="facts settings-card" data-testid={OWN_MARK_ROW} ref={row} tabIndex={-1}>
          <div className="settings-card-row pd-row">
            <span className="settings-card-text">
              <span className="settings-card-title">{mine ? W.mine(here) : W.title(here)}</span>
              <small>
                {mine
                  ? W.yours
                  : mark.kind === "unconfirmable"
                    ? W.unconfirmable(there)
                    : mark.kind === "not-administrator"
                      ? W.notAdministrator(there)
                      : mark.kind === "none"
                        ? noDeviceMarkWords(there)
                        : W.line(here, there)}
              </small>
              {note !== null && sheet === null && (
                <small role={note.alert ? "alert" : "status"}>{note.text}</small>
              )}
            </span>
            {(mine || mark.kind === "offered") && (
              <button
                type="button"
                className="button"
                aria-label={mine || pending === "code" ? undefined : W.title(here)}
                aria-disabled={pending !== null || undefined}
                onClick={() => void (mine ? drop() : makeCode())}
              >
                {mine
                  ? pending === "drop"
                    ? W.unmarking
                    : W.unmark
                  : pending === "code"
                    ? W.making
                    : W.makeCode}
              </button>
            )}
          </div>
        </div>
      )}
      {sheet !== null && (
        <Dialog
          kind="confirm"
          labelledBy="own-mark-title"
          fallbackFocus={row}
          onClose={() => setSheet(null)}
          testId="own-mark-sheet"
        >
          <SheetBody
            sheet={sheet}
            here={network ?? here}
            there={network ?? there}
            homeId={homeId}
            live={connectedOn !== null}
            making={pending === "code"}
            failed={note?.text ?? null}
            onNewCode={() => void makeCode()}
            onClose={() => setSheet(null)}
          />
        </Dialog>
      )}
    </>
  );
}

function SheetBody({
  sheet,
  here,
  there,
  homeId,
  live,
  making,
  failed,
  onNewCode,
  onClose,
}: {
  sheet: Sheet;
  here: string;
  there: string;
  homeId: string | undefined;
  live: boolean;
  making: boolean;
  failed: string | null;
  onNewCode: () => void;
  onClose: () => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const screen = "code" in sheet ? sheet.code.id : sheet.end;
  // A sheet that changes its content moves focus to its title.
  useEffect(() => {
    body.current?.querySelector<HTMLElement>("h2")?.focus();
  }, [screen]);
  return (
    <div
      className="b-confirm other-sheet phone-sheet"
      data-screen={"code" in sheet ? "code" : sheet.end}
      ref={body}
    >
      <PhoneSheetHead title={W.title(here)} id="own-mark-title" onClose={onClose} />
      {"code" in sheet ? (
        <CodePanel
          key={sheet.code.id}
          code={sheet.code}
          here={here}
          there={there}
          homeId={homeId}
        />
      ) : sheet.end === "marked" ? (
        <>
          <div className="phone-sheet-joined" role="status">
            <span className="phone-sheet-mark" aria-hidden="true">
              <CheckIcon />
            </span>
            <p className="phone-sheet-scan">{W.marked(here, there)}</p>
          </div>
          <div className="b-actions phone-sheet-foot">
            <button type="button" className="button" data-variant="primary" onClick={onClose}>
              {W.done}
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="phone-sheet-line" role="status">
            {W.ended(sheet.end, here, there)}
          </p>
          {failed !== null && (
            <p className="phone-stop" role="alert">
              {failed}
            </p>
          )}
          {/* A new code needs the connection back, and a device that can still be marked. */}
          {live && sheet.end !== "gone" && (
            <div className="b-actions phone-sheet-foot">
              <button
                type="button"
                className="button"
                data-variant="primary"
                aria-disabled={making || undefined}
                onClick={onNewCode}
              >
                {making ? W.making : W.newCode}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The code, and where it is typed. */
export function CodePanel({
  code: { code, expiresAt, by, app, name, command, opens },
  here,
  there,
  homeId,
}: {
  code: Made;
  here: string;
  there: string;
  homeId: string | undefined;
}) {
  const bridge = useBridge();
  const { copied, copy } = useCopied();
  const [opening, setOpening] = useState(false);
  const [notOpened, setNotOpened] = useState(false);
  const open = async (id: string) => {
    if (opening) return;
    setNotOpened(false);
    setOpening(true);
    const opened = await bridge.invoke({ type: "ownMarkTerminal", homeId: id }).catch(() => false);
    setOpening(false);
    setNotOpened(!opened);
  };
  return (
    <>
      <p className="phone-sheet-scan">
        {by === "app" ? W.inApp(here, there, name) : W.inTerminal(there)}
      </p>
      <p className="own-mark-code" data-testid="own-mark-code">
        <span aria-hidden="true">{halves(code)}</span>
        {/* Read aloud one letter at a time. */}
        <span className="visually-hidden">{[...code].join(", ")}</span>
      </p>
      <p className="phone-sheet-line">{W.goodUntil(clock(expiresAt))}</p>
      {by === "terminal" &&
        (command === null ? (
          <p className="phone-sheet-line">{W.noCommand(there)}</p>
        ) : opens && homeId !== undefined ? (
          <>
            {notOpened && (
              <p className="phone-stop" role="alert">
                {W.notOpened}
              </p>
            )}
            <div className="b-actions phone-sheet-foot">
              <button type="button" className="button" onClick={() => void copy(command.line)}>
                <CopyFace copied={copied}>{W.copy}</CopyFace>
              </button>
              <span className="visually-hidden" role="status" aria-live="polite">
                {copied ? W.copied : ""}
              </span>
              <button
                type="button"
                className="button"
                data-variant="primary"
                aria-disabled={opening || undefined}
                onClick={() => void open(homeId)}
              >
                {opening ? W.opening : W.openTerminal}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="phone-sheet-line">
              {command.reaches ? W.runHere(here) : W.runThere(there)}
            </p>
            <CommandLine command={command.line} label={W.copy} />
          </>
        ))}
      {app && <p className="phone-sheet-line own-mark-or">{W.orInApp(here, there, name)}</p>}
    </>
  );
}
