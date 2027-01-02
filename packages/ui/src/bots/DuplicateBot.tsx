// Duplicate <Bot> (docs/design/bots.md section 24, F-048): the dialog reads the bot, asks for the
// copy's name, and on the person's Duplicate makes the copy once, whole, in one write; the copy
// then opens. The dialog belongs to the engine it opened on: back on that one it reads the bot again
// and goes on, and on another it keeps the name and offers nothing (#7150). A copy that stopped half
// way stays with its engine too (`HalfWay.tsx`).

import {
  ACCOUNT_CHANGED,
  copyName,
  gatewayStamp,
  nameTaken,
  randomId,
  sameStamp,
  type Bot,
  type BotCopyOutcome,
  COPY_NEEDS_CHECK,
  COPY_REPLACED,
  type BotCopySource,
  type CopySelection,
  type ConnectionState,
  type GatewayAccount,
  type ReadStamp,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import { featureUpdate } from "../feature-update.tsx";
import { CloseIcon } from "../icons.tsx";
import { botNotYet } from "./asks-not-yet.ts";
import {
  elsewhereLine,
  keptForLine,
  duplicateReason,
  copyUnavailable,
  defaultCopyName,
  NAME_LABEL,
} from "./copy-words.ts";
import { newestOnly } from "./delete-words.ts";
import { keptSheet, sheetKey, useKeptSheet } from "../kept-sheets.ts";
import { Dialog } from "./Dialog.tsx";
import { HalfWay, pressedOn, type Press } from "./HalfWay.tsx";
import { leftAt, leftBy, madeWords, onNow, readStampOf, type HalfWayAt } from "./half-way-words.ts";
import { Note, Wait } from "./parts.tsx";
import { botListStamp } from "../stamp.ts";
import { machineName } from "../format.ts";

type Phase =
  | { at: "reading" }
  | { at: "read-failed"; message: string }
  | { at: "form"; source: BotCopySource; note: string | null }
  | { at: "making"; source: BotCopySource }
  /** It isn't known whether the copy was made, or nothing was sent. */
  | { at: "half-way"; source: BotCopySource; press: Press; why: HalfWayAt };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function DuplicateBot({
  bot,
  bots,
  connection,
  onClose,
}: {
  bot: CopySelection;
  /** The bots the app holds: whether the engine's refusal is of the name. */
  bots: readonly Bot[];
  connection: ConnectionState;
  /** Unused: the copy's account was the gateway's to choose. */
  accounts?: GatewayAccount[];
  /** `open`: the copy to open, once it is made. `said`: as for Import a bot. */
  onClose: (open: string | null, said?: string) => void;
}) {
  const bridge = useBridge();
  const [phase, setPhase] = useState<Phase>({ at: "reading" });
  const [keptAs] = useState(() =>
    connection.gatewayId === null
      ? null
      : sheetKey(connection.gatewayId, bot.id, "duplicate-bot", bot.id),
  );
  const [first] = useState(() => defaultCopyName(bot.name, bots));
  const [name, setName] = useState(() => (keptAs && keptSheet<string>(keptAs)) ?? first);
  const over = useKeptSheet(
    keptAs,
    name === first || phase.at === "making" || phase.at === "half-way" ? null : name,
  );
  /** Made, or cancelled. */
  const end = (open: string | null, said?: string) => {
    over();
    onClose(open, said);
  };
  // The engine's refusal of the copy, said under the name until the name is edited.
  const [refused, setRefused] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (refused !== null) nameRef.current?.focus();
  }, [refused]);
  const [said, setSaid] = useState("");
  // The connection the dialog is on: its identity, the target and the connection's start. The same
  // engine on a new one takes its place. On another engine the form waits, and where the first
  // connection named none, nobody can say that this is it: it ends.
  const origin = useRef<ReadStamp>(readStampOf(connection));
  const [from] = useState(() => machineName(connection));
  // As now, for what ends after a wait.
  const latest = useRef(connection);
  useEffect(() => {
    latest.current = connection;
  });
  const [elsewhere, setElsewhere] = useState<"gateway" | "connection" | null>(null);
  const fromElsewhere = useCallback((stamp: ReadStamp) => {
    const opened = origin.current;
    if (opened.gatewayId === null && stamp.target === opened.target) origin.current = stamp;
    if (sameStamp(stamp, origin.current) && stamp.connectedAt === origin.current.connectedAt)
      return false;
    setElsewhere(stamp.gatewayId !== origin.current.gatewayId ? "gateway" : "connection");
    return true;
  }, []);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [beginRead] = useState(newestOnly);
  const load = useCallback(() => {
    const newest = beginRead();
    const seen = bot.source && { source: bot.source };
    bridge.invoke({ type: "readBotCopy", botId: bot.id, ...seen }).then(
      (source) => {
        if (!live.current || !newest() || fromElsewhere(source.stamp)) return;
        setPhase({ at: "form", source, note: null });
      },
      (error: unknown) =>
        live.current && newest() && setPhase({ at: "read-failed", message: message(error) }),
    );
  }, [bridge, bot.id, bot.source, fromElsewhere, beginRead]);
  useEffect(load, [load]);
  // A copy on its way, or half way, is told by its own answer.
  const isSent = phase.at === "making" || phase.at === "half-way";
  const online = connection.status === "connected";
  useEffect(() => {
    const now = readStampOf(latest.current);
    const opened = origin.current;
    if (opened.gatewayId === null) {
      if (now.target !== opened.target || now.connectedAt !== opened.connectedAt)
        setElsewhere((was) => was ?? "connection");
      return;
    }
    if (now.gatewayId === null || !online) return;
    if (now.gatewayId !== opened.gatewayId) return setElsewhere("gateway");
    setElsewhere(null);
    if (sameStamp(now, opened) && now.connectedAt === opened.connectedAt) return;
    origin.current = now;
    if (!isSent) load();
    // `isSent` is read as the connection changes, never a reason by itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.gatewayId, connection.target, connection.connectedAt, online, load]);

  const sourceName = "source" in phase ? phase.source.name : bot.name;
  const busy = phase.at === "making";
  const machines = useClawtrateSelector((state) => state.workMachines);
  const machine = machines?.find((each) => each.id === bot.worksOn);
  const here = bots.find((each) => each.id === bot.id);
  const notYet = useClawtrateSelector((state) => {
    if (bot.worksOn && state.connection.engine && !botListStamp(state.connection, state.discovery))
      return "Waiting for the latest bot list…";
    return here && (here.permissions === "ask" || machine?.asksNotYet?.limited)
      ? botNotYet(state, here)
      : null;
  });
  // The list is read again after a reconnect. The engine itself refuses a bot of its own that went.
  const changed = here
    ? here.worksOn !== bot.worksOn ||
      (bot.source &&
        (bot.source.createdAt !== here.createdAt || bot.source.botSequence !== here.botSequence))
    : bot.worksOn !== undefined;
  const why = changed
    ? `${bot.name} changed. Close this dialog and open Duplicate again.`
    : duplicateReason(here ?? { name: bot.name }, connection, machines);

  const halfWay = (source: BotCopySource, press: Press, why: HalfWayAt) => {
    if (live.current) setPhase({ at: "half-way", source, press, why });
  };
  /** The form again, on the connection there is now, for a copy refused after a reconnect. */
  const refusedNow = (source: BotCopySource, message: string) => {
    const stamp = readStampOf(latest.current);
    origin.current = stamp;
    setElsewhere(null);
    ended({ ...source, stamp }, null, { kind: "not-sent", message });
  };
  const ended = (source: BotCopySource, press: Press | null, outcome: BotCopyOutcome) => {
    if (!live.current) return;
    if (press !== null) {
      const at = leftAt(outcome, press.earlier);
      if (at !== null) return halfWay(source, press, at);
      if (outcome.kind === "not-sent") return refusedNow(source, outcome.message);
    }
    if (
      outcome.kind === "not-sent" &&
      (outcome.message === COPY_REPLACED || outcome.message === COPY_NEEDS_CHECK)
    ) {
      setPhase({ at: "read-failed", message: outcome.message });
      return;
    }
    // A name another bot has, by the list the app holds, is said under the name. Anything else
    // is said above Duplicate, where it was pressed.
    if (outcome.kind === "not-sent" && nameTaken(bots, "", name)) {
      setPhase({ at: "form", source, note: null });
      setRefused(outcome.message);
      setSaid(`Couldn't duplicate ${source.name}`);
    } else if (outcome.kind === "made") {
      end(outcome.plan.botId);
    } else if (outcome.kind !== "unconfirmed") {
      let reason = outcome.message;
      if (outcome.kind === "refused" && /^agent "[^"]+" already exists$/.test(reason))
        reason = "That name is already in use. Choose another name.";
      if (outcome.kind === "account-changed" && reason === ACCOUNT_CHANGED)
        reason = "The accounts changed. Close this dialog and open Duplicate again.";
      setPhase({
        at: "form",
        source,
        note: `Couldn't duplicate ${source.name}. ${reason}`,
      });
      setSaid(`Couldn't duplicate ${source.name}`);
    }
  };

  // One try of a press: sent once, on the connection there is now, and always under its own id.
  const send = (source: BotCopySource, pressed: Press) => {
    const press = onNow(pressed, latest.current);
    setRefused(null);
    setPhase({ at: "making", source });
    bridge
      .invoke({
        type: "duplicateBot",
        botId: bot.id,
        ...(bot.worksOn && { worksOn: bot.worksOn }),
        ...(bot.source && { source: bot.source }),
        stamp: press.stamp,
        name: press.name,
        copy: [],
        job: "",
        commandId: press.id,
      })
      .then(
        (outcome) => ended(source, press, outcome),
        (error: unknown) => halfWay(source, press, leftBy(error, press.earlier)),
      );
  };
  // Duplicate: a press of its own.
  const duplicate = (source: BotCopySource) => {
    const named = copyName(name);
    if (named === null) return;
    send(source, { ...pressedOn(connection), id: randomId(), name: named, copyOf: bot.id });
  };

  /** Nothing is typed here to wait with. */
  const isEnded = elsewhere !== null && phase.at !== "making" && phase.at !== "form";
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target =
      phase.at === "form"
        ? rootRef.current?.querySelector<HTMLElement>("[data-b-focus]")
        : phase.at === "read-failed" || phase.at === "half-way" || isEnded
          ? rootRef.current?.querySelector<HTMLElement>("h2")
          : null;
    target?.focus();
  }, [phase.at, isEnded]);

  const close = (open: string | null = null) => {
    if (!busy) end(open);
  };
  const closeButton = (label = "Close") => (
    <button type="button" className="button" disabled={busy} onClick={() => close()}>
      {label}
    </button>
  );

  let body: ReactNode;
  let foot: ReactNode;
  if (phase.at === "half-way") {
    // Its own, below.
  } else if (isEnded) {
    body = (
      <Note tone="warn" testId="copy-elsewhere">
        <p>{elsewhereLine(elsewhere)}</p>
      </Note>
    );
    foot = <div className="b-actions b-delete-actions">{closeButton()}</div>;
  } else if (phase.at === "reading") {
    body = <Wait>{`Reading ${bot.name}…`}</Wait>;
    foot = <div className="b-actions b-delete-actions">{closeButton("Cancel")}</div>;
  } else if (phase.at === "read-failed") {
    const update = phase.message.endsWith(COPY_NEEDS_CHECK)
      ? featureUpdate("duplicate", from)
      : null;
    body = (
      <Note tone="danger">
        <p>
          <b>Couldn&apos;t read {bot.name}.</b> {update?.line ?? phase.message}
        </p>
      </Note>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        {closeButton("Cancel")}
        {update
          ? update.button
          : !phase.message.includes(COPY_REPLACED) && (
              <button
                type="button"
                className="button"
                onClick={() => (setPhase({ at: "reading" }), load())}
              >
                Read again
              </button>
            )}
      </div>
    );
  } else {
    const source = phase.source;
    const making = phase.at === "making";
    const named = copyName(name);
    const nameRefused = phase.at === "form" && refused !== null;
    const canSend =
      !making &&
      !nameRefused &&
      elsewhere === null &&
      !why &&
      notYet === null &&
      named !== null &&
      sameStamp(gatewayStamp(connection), source.stamp) &&
      connection.connectedAt === source.stamp.connectedAt;
    body = (
      <>
        {!making && elsewhere !== null && (
          <Note tone="warn" testId="copy-elsewhere">
            <p>{elsewhere === "gateway" ? keptForLine(from) : elsewhereLine(elsewhere)}</p>
          </Note>
        )}
        <label className="b-field">
          <span>{NAME_LABEL}</span>
          <input
            ref={nameRef}
            className="input b-copy-name"
            type="text"
            value={name}
            maxLength={256}
            disabled={making}
            data-b-focus=""
            data-testid="copy-name"
            aria-invalid={nameRefused ? true : undefined}
            data-refused={nameRefused ? "" : undefined}
            aria-describedby={nameRefused ? "b-copy-name-error" : undefined}
            onChange={(event) => {
              setName(event.target.value);
              setRefused(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229)
                return;
              event.preventDefault();
              // The press that opened the dialog, still held, makes no copy (#5578).
              if (canSend && !event.repeat) duplicate(source);
            }}
          />
        </label>
        {machine && !why && <p>The copy will also work on {machine.name}.</p>}
        {nameRefused && (
          <p className="b-field-error" id="b-copy-name-error" role="alert">
            {refused}
          </p>
        )}
      </>
    );
    foot = (
      <>
        {!making && elsewhere === null && why && (
          <Note tone="warn">
            <p>{why}</p>
          </Note>
        )}
        {!making && elsewhere === null && !why && notYet !== null && (
          <Note tone="warn" testId="copy-not-yet">
            <p>{notYet}</p>
          </Note>
        )}
        {/* What kept the copy from being made, above the press that asked. */}
        {phase.at === "form" && phase.note && (
          <Note tone="danger" testId="copy-note">
            <p>{phase.note}</p>
          </Note>
        )}
        <div className="b-actions b-delete-actions">
          {closeButton("Cancel")}
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={!canSend}
            onClick={() => duplicate(source)}
            data-testid="copy-send"
          >
            {making ? "Duplicating…" : "Duplicate"}
          </button>
        </div>
      </>
    );
  }

  return (
    <Dialog kind="copy" labelledBy="b-copy-title" onClose={() => close()} testId="duplicate-bot">
      <div className="b-sheet" ref={rootRef} aria-busy={phase.at === "reading" || busy}>
        <header className="b-head">
          <h2 id="b-copy-title" tabIndex={-1}>
            Duplicate {sourceName}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label="Close"
            title="Close (Esc)"
            disabled={busy}
            onClick={() => close()}
          >
            <CloseIcon />
          </button>
        </header>
        {phase.at === "half-way" ? (
          <HalfWay
            press={phase.press}
            at={phase.why}
            connection={connection}
            needs={copyUnavailable(sourceName, "needs-admin")!}
            onFound={(copy) => end(copy, madeWords(phase.press.name))}
            onRefused={(message) => refusedNow(phase.source, message)}
            cannotRetry={why ?? notYet}
            onRetry={(earlier) => send(phase.source, { ...phase.press, earlier })}
            onClose={() => close()}
            onSay={setSaid}
          />
        ) : (
          <>
            <div className="b-body">{body}</div>
            <footer className="b-foot">{foot}</footer>
          </>
        )}
        <p className="visually-hidden" role="status" aria-live="polite">
          {said}
        </p>
      </div>
    </Dialog>
  );
}
