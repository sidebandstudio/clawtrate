// Duplicate <Bot> (docs/design/bots.md section 24, F-048): the dialog reads the bot, asks for the
// copy's name, and on the person's Duplicate makes the copy once, whole, in one write; the copy
// then opens. A create whose answer didn't come is followed only by reading. The dialog belongs
// to the connection it opened on: once it changes, it offers nothing more.

import {
  ACCOUNT_CHANGED,
  copyName,
  gatewayStamp,
  nameTaken,
  sameStamp,
  type Bot,
  type BotCopyOutcome,
  type BotCopySource,
  type ConnectionState,
  type GatewayAccount,
  type ReadStamp,
  type HostInfo,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import {
  elsewhereLine,
  copyOffer,
  defaultCopyName,
  NAME_LABEL,
  unconfirmedLine,
} from "./copy-words.ts";
import { newestOnly } from "./delete-words.ts";
import { Dialog } from "./Dialog.tsx";
import { Note, Wait } from "./parts.tsx";
import { machineName } from "../format.ts";

type Phase =
  | { at: "reading" }
  | { at: "read-failed"; message: string }
  | { at: "form"; source: BotCopySource; note: string | null }
  | { at: "making"; source: BotCopySource }
  | {
      at: "unconfirmed";
      source: BotCopySource;
      listed: boolean | null;
      botId: string | null;
      checking?: boolean;
    };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function DuplicateBot({
  bot,
  bots,
  connection,
  info,
  onClose,
}: {
  bot: { id: string; name: string };
  /** The bots the app holds: whether the engine's refusal is of the name. */
  bots: readonly Pick<Bot, "id" | "name">[];
  connection: ConnectionState;
  info: HostInfo;
  /** Unused: the copy's account was the gateway's to choose. */
  accounts?: GatewayAccount[];
  /** `open`: the copy to open, once it is made or the person chose "Open". */
  onClose: (open: string | null) => void;
}) {
  const bridge = useBridge();
  const [phase, setPhase] = useState<Phase>({ at: "reading" });
  const [name, setName] = useState(defaultCopyName(bot.name));
  // The engine's refusal of the copy, said under the name until the name is edited.
  const [refused, setRefused] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (refused !== null) nameRef.current?.focus();
  }, [refused]);
  const [said, setSaid] = useState("");
  // Where the dialog opened: the connection's identity, the target and the connection's start.
  // Another of any of them, a reconnect to the same engine included, ends it.
  const origin = useRef<ReadStamp>({
    ...gatewayStamp(connection),
    connectedAt: connection.connectedAt,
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
  useEffect(() => {
    const opened = origin.current;
    if (
      opened.gatewayId !== null &&
      connection.gatewayId !== null &&
      connection.gatewayId !== opened.gatewayId
    )
      setElsewhere("gateway");
    else if (connection.target !== opened.target || connection.connectedAt !== opened.connectedAt)
      setElsewhere((was) => was ?? "connection");
  }, [connection.gatewayId, connection.target, connection.connectedAt]);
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
    bridge.invoke({ type: "readBotCopy", botId: bot.id }).then(
      (source) => {
        if (!live.current || !newest() || fromElsewhere(source.stamp)) return;
        setPhase({ at: "form", source, note: null });
      },
      (error: unknown) =>
        live.current && newest() && setPhase({ at: "read-failed", message: message(error) }),
    );
  }, [bridge, bot.id, fromElsewhere, beginRead]);
  useEffect(load, [load]);

  const sourceName = "source" in phase ? phase.source.name : bot.name;
  const offer = copyOffer(connection, info);
  const on = machineName(connection);
  const busy = phase.at === "making" || (phase.at === "unconfirmed" && phase.checking === true);

  const ended = (source: BotCopySource, outcome: BotCopyOutcome) => {
    if (!live.current) return;
    // A name another bot has, by the list the app holds, is said under the name. Anything else
    // is said above Duplicate, where it was pressed.
    if (outcome.kind === "not-sent" && nameTaken(bots, "", name)) {
      setPhase({ at: "form", source, note: null });
      setRefused(outcome.message);
      setSaid(`Couldn't duplicate ${source.name}`);
    } else if (outcome.kind === "unconfirmed") {
      setPhase({ at: "unconfirmed", source, listed: outcome.listed, botId: outcome.botId });
      setSaid("Couldn't confirm creation");
    } else if (outcome.kind === "made") {
      onClose(outcome.plan.botId);
    } else {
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

  // The dialog's one create, once. Nothing here sends it again.
  const send = (source: BotCopySource) => {
    const named = copyName(name);
    if (named === null) return;
    setRefused(null);
    setPhase({ at: "making", source });
    bridge
      .invoke({
        type: "duplicateBot",
        botId: bot.id,
        stamp: source.stamp,
        name: named,
        copy: [],
        job: "",
      })
      .then(
        (outcome) => ended(source, outcome),
        // No outcome came back, so nothing says the copy wasn't made: Check again reads, only.
        () => ended(source, { kind: "unconfirmed", name: named, listed: null, botId: null }),
      );
  };

  const findAgain = (source: BotCopySource) => {
    setPhase((was) => (was.at === "unconfirmed" ? { ...was, checking: true } : was));
    bridge.invoke({ type: "findBotCopy", name: copyName(name) ?? name, stamp: source.stamp }).then(
      (outcome) => ended(source, outcome),
      () =>
        live.current &&
        setPhase((was) =>
          was.at === "unconfirmed" ? { ...was, checking: false, listed: null } : was,
        ),
    );
  };

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target =
      phase.at === "form" && !elsewhere
        ? rootRef.current?.querySelector<HTMLElement>("[data-b-focus]")
        : phase.at === "read-failed" || phase.at === "unconfirmed" || elsewhere
          ? rootRef.current?.querySelector<HTMLElement>("h2")
          : null;
    target?.focus();
  }, [phase.at, elsewhere]);

  const close = (open: string | null = null) => {
    if (!busy) onClose(open);
  };
  const closeButton = (label = "Close") => (
    <button type="button" className="button" disabled={busy} onClick={() => close()}>
      {label}
    </button>
  );

  let body: ReactNode;
  let foot: ReactNode;
  if (elsewhere && phase.at !== "making") {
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
    body = (
      <Note tone="danger">
        <p>
          <b>Couldn&apos;t read {bot.name}.</b> {phase.message}
        </p>
      </Note>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        {closeButton("Cancel")}
        <button
          type="button"
          className="button"
          onClick={() => (setPhase({ at: "reading" }), load())}
        >
          Read again
        </button>
      </div>
    );
  } else if (phase.at === "unconfirmed") {
    body = (
      <Note tone="warn" testId="copy-unconfirmed">
        <p>{unconfirmedLine(copyName(name) ?? name, phase.listed, on)}</p>
      </Note>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        {closeButton()}
        {phase.listed === true && phase.botId ? (
          <button type="button" className="button" onClick={() => close(phase.botId)}>
            Open
          </button>
        ) : (
          <button
            type="button"
            className="button"
            disabled={phase.checking}
            onClick={() => findAgain(phase.source)}
          >
            Check again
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
      offer === "ready" &&
      named !== null &&
      sameStamp(gatewayStamp(connection), source.stamp) &&
      connection.connectedAt === source.stamp.connectedAt;
    body = (
      <>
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
              if (canSend) send(source);
            }}
          />
        </label>
        {nameRefused && (
          <p className="b-field-error" id="b-copy-name-error" role="alert">
            {refused}
          </p>
        )}
      </>
    );
    foot = (
      <>
        {!making && offer === "offline" && (
          <Note tone="warn">
            <p>
              Not connected to {on}. Duplicating {source.name} needs the connection.
            </p>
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
            onClick={() => send(source)}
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
        <div className="b-body">{body}</div>
        <footer className="b-foot">{foot}</footer>
        <p className="visually-hidden" role="status" aria-live="polite">
          {said}
        </p>
      </div>
    </Dialog>
  );
}
