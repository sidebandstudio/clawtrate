// Settings › Computers › the computer in use: this device marked as the owner's own there. A row
// says whether it is, asks for the mark, or takes it back. The sheet, opened by a press here alone,
// asks for that computer's password once the host found it to be the one known (`MarkPassword.tsx`),
// or shows the code, where it is typed and how it ended, as the engine says it. The host asks the
// engine and builds the line for Terminal (`host/owner-mark.ts`): this screen only shows it, or asks
// by the computer's id for it to be opened. The code is held here while its sheet is open, and
// nowhere else. Closing the sheet lets the code run out.
import type { OwnMark as Mark, OwnMarkAsk, OwnMarkCode, OwnMarkEnd } from "@clawtrate/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge } from "../bridge.tsx";
import { CommandLine } from "../ConnectScreen.tsx";
import { CopyFace, useCopied } from "../copied.tsx";
import { CheckIcon } from "../icons.tsx";
import { clock, PhoneSheetHead } from "../PhoneCodeSheet.tsx";
import { MarkPassword, type Asks, type Tried } from "./MarkPassword.tsx";
import { leavesOtherWays, OWN_MARK_ROW, OWN_MARK_WORDS as W } from "./own-mark-words.ts";
import { outcomeNote, type Note } from "./PairedDevices.tsx";
import { PAIRED_WORDS } from "./paired-device-words.ts";

type Made = Extract<OwnMarkCode, { kind: "made" }>;
/**
 * The sheet: the password asked for, of the computer it was pressed for, or the code, until its
 * request ended, and then only how.
 */
export type Sheet = { asks: Asks; homeId: string } | Ended;
/** `failed`: the look before the password; a try that failed is tried again in its own field. */
type Ended = { code: Made } | { end: OwnMarkEnd } | { tried: Tried | "failed" };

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
  told,
  opened = false,
  announce,
}: {
  here: string;
  there: string;
  network?: string | undefined;
  homeId: string | undefined;
  connectedOn: string | null;
  told?: number | undefined;
  opened?: boolean;
  announce: ((text: string) => void) | null;
}) {
  const bridge = useBridge();
  const [mark, setMark] = useState<Mark>({ kind: "none" });
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [pending, setPending] = useState<"ask" | "code" | "drop" | null>(null);
  const row = useRef<HTMLDivElement>(null);
  // Another connection: what was read, said or pressed on the last one is over. A sheet stays, to
  // say that its code went with it.
  const [shownFor, setShownFor] = useState(connectedOn);
  if (shownFor !== connectedOn) {
    setShownFor(connectedOn);
    setMark({ kind: "none" });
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
      const read = await bridge.invoke({ type: "ownMark" }).catch((): Mark => ({ kind: "none" }));
      if (lived !== life.current || mine !== asked.current) return read;
      if (!keep || read.kind !== "none") setMark(read);
      // Marked while nothing could be heard of it: an open sheet says so all the same. One that asks
      // for the password says itself how that ended.
      if (read.kind === "mine")
        setSheet((open) => (open === null || "asks" in open ? open : { end: "marked" }));
      return read;
    },
    [bridge],
  );
  useEffect(() => {
    if (connectedOn !== null) void load();
  }, [connectedOn, told, load]);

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

  const marked = () => {
    setSheet((open) => (open === null ? null : { end: "marked" }));
    announce?.(W.marked(here, there));
    void load();
  };
  /** The mark, asked for the way this computer takes it. */
  const markIt = () => {
    if (pending !== null || mark.kind !== "offered") return;
    void (mark.by === "password" ? askPassword() : makeCode());
  };
  /** Whether that computer is the one known, and whose password it takes. */
  const look = (homeId: string): Promise<OwnMarkAsk> =>
    bridge.invoke({ type: "ownMarkAsk", homeId }).catch((): OwnMarkAsk => ({ kind: "failed" }));
  const askPassword = async () => {
    if (homeId === undefined) return;
    const lived = life.current;
    setNote(null);
    setPending("ask");
    const answer = await look(homeId);
    if (lived !== life.current) return;
    setPending(null);
    if (answer.kind === "asks") return setSheet({ asks: answer, homeId });
    // Said in the sheet, as it has the other ways under it.
    if (leavesOtherWays(answer.kind)) return setSheet({ tried: answer.kind });
    const read = await load();
    // What keeps it from being marked at all the row says itself.
    if (lived !== life.current || read.kind !== "offered") return;
    // It may fail at every press, as with SSH settings this app can't follow: Terminal can still do it.
    if (answer.kind === "failed") return setSheet({ tried: answer.kind });
    setNote({ text: W.tried(answer.kind, here, there), alert: true });
  };
  /** After a try that failed: what the open sheet says is looked at again. */
  const askAgain = async (homeId: string) => {
    const answer = await look(homeId);
    if (answer.kind === "failed") return;
    const next = answer.kind === "asks" ? { asks: answer, homeId } : { tried: answer.kind };
    setSheet((open) => (open !== null && "asks" in open ? next : open));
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
  const listed = connectedOn !== null && mark.kind !== "none";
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
                aria-label={mine || pending !== null ? undefined : W.title(here)}
                aria-disabled={pending !== null || undefined}
                onClick={() => void (mine ? drop() : markIt())}
              >
                {mine
                  ? pending === "drop"
                    ? W.unmarking
                    : W.unmark
                  : pending === "code"
                    ? W.making
                    : pending === "ask"
                      ? W.checking
                      : W.makeCode}
              </button>
            )}
          </div>
        </div>
      )}
      {sheet !== null && (
        <MarkSheet
          sheet={sheet}
          here={here}
          there={there}
          network={network}
          homeId={homeId}
          fallbackFocus={row}
          live={connectedOn !== null}
          making={pending === "code"}
          failed={note?.text ?? null}
          onMarked={marked}
          onTried={(tried) => {
            setSheet((open) => (open === null ? null : { tried }));
            // The connection may be back by now, and know.
            if (tried === "unknown") void load();
          }}
          onFailed={(id) => void askAgain(id)}
          onNewCode={() => void makeCode()}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  );
}

/**
 * The sheet a press opened, over Settings or over the page of a device that waits for the mark. The
 * password's part stays until the host answered, whatever becomes of the connection meanwhile: the
 * engine closes it once it marked the device.
 */
export function MarkSheet({
  sheet,
  here,
  there,
  network,
  homeId,
  fallbackFocus,
  live,
  making,
  failed,
  onMarked,
  onTried,
  onFailed,
  onNewCode,
  onClose,
}: {
  sheet: Sheet;
  here: string;
  there: string;
  network: string | undefined;
  homeId: string | undefined;
  fallbackFocus: RefObject<HTMLElement | null>;
  live: boolean;
  making: boolean;
  failed: string | null;
  onMarked: () => void;
  onTried: (how: Tried) => void;
  /** Nothing changed on that computer, and it can be tried again. */
  onFailed: (homeId: string) => void;
  onNewCode: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      kind="confirm"
      labelledBy="own-mark-title"
      fallbackFocus={fallbackFocus}
      onClose={onClose}
      testId="own-mark-sheet"
    >
      {"asks" in sheet ? (
        <MarkPassword
          here={here}
          there={there}
          homeId={sheet.homeId}
          asks={sheet.asks}
          onMarked={onMarked}
          onTried={onTried}
          onFailed={() => onFailed(sheet.homeId)}
          onOver={onClose}
          onClose={onClose}
        />
      ) : (
        <SheetBody
          sheet={sheet}
          here={network ?? here}
          there={network ?? there}
          homeId={homeId}
          live={live}
          making={making}
          failed={failed}
          onNewCode={onNewCode}
          onClose={onClose}
        />
      )}
    </Dialog>
  );
}

/** What the sheet has once no password is asked for: a code, or how it ended. */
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
  sheet: Ended;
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
  const screen = "code" in sheet ? sheet.code.id : "tried" in sheet ? sheet.tried : sheet.end;
  // A sheet that changes its content moves focus to its title.
  useEffect(() => {
    body.current?.querySelector<HTMLElement>("h2")?.focus();
  }, [screen]);
  return (
    <div
      className="b-confirm other-sheet phone-sheet"
      data-screen={"code" in sheet ? "code" : screen}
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
      ) : "tried" in sheet ? (
        <TriedPanel
          tried={sheet.tried}
          here={here}
          there={there}
          making={making}
          failed={failed}
          onOtherWays={onNewCode}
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

/** Why the password marked nothing, and where that computer wants more, the other ways. */
function TriedPanel({
  tried,
  here,
  there,
  making,
  failed,
  onOtherWays,
}: {
  tried: Tried | "failed";
  here: string;
  there: string;
  making: boolean;
  failed: string | null;
  onOtherWays: () => void;
}) {
  return (
    <>
      <p className="phone-sheet-line" role="status">
        {W.tried(tried, here, there)}
      </p>
      {failed !== null && (
        <p className="phone-stop" role="alert">
          {failed}
        </p>
      )}
      {(tried === "failed" || leavesOtherWays(tried)) && (
        <div className="b-actions phone-sheet-foot">
          <button
            type="button"
            className="button"
            aria-disabled={making || undefined}
            onClick={onOtherWays}
          >
            {making ? W.making : W.otherWays}
          </button>
        </div>
      )}
    </>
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
