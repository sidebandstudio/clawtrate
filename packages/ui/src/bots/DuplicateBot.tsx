// Duplicate <Bot> (docs/design/bots.md section 24, F-048): the dialog reads the bot, offers a
// checklist of what to copy, lists what is never copied, and on the person's Duplicate makes
// the copy once. Then it shows one row per write, each from what the read after it returned,
// and ends one of three ways: every setting as chosen, some still to see to (Check again only
// reads; Try again writes only rows still at their starting values), or not made. A create whose
// answer didn't come is followed only by reading. The dialog belongs to the gateway and the
// connection it opened on: once either changes, it offers nothing more.

import {
  cleanJob,
  copyName,
  gatewayStamp,
  nameTaken,
  parseModelRef,
  sameStamp,
  type Bot,
  type BotCopyOutcome,
  type BotCopySource,
  type ConnectionState,
  type CopyItem,
  type CopyPlan,
  type GatewayAccount,
  type ReadStamp,
  type HostInfo,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useBridge } from "../bridge.tsx";
import { CloseIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import {
  elsewhereLine,
  checklist,
  COPIED_HEADING,
  copyEnding,
  copyOffer,
  defaultCopyName,
  GATEWAY_CHOOSES,
  gatewayChoosesLine,
  keptAlone,
  limitsLeftOutLines,
  reviewable,
  NAME_LABEL,
  NOT_COPIED_HEADING,
  notCopied,
  refusedLine,
  sourceAfterAccountChange,
  reviewLines,
  rowLabel,
  rowWord,
  ROWS_LEAD,
  sharedAccounts,
  UNLINKED_LINE,
  unconfirmedLine,
} from "./copy-words.ts";
import { newestOnly } from "./delete-words.ts";
import { Dialog } from "./Dialog.tsx";
import { AdminBar, JobField, Note, Wait } from "./parts.tsx";
import { jobGiven } from "./setup-ask.ts";
import { engineMachine } from "../format.ts";

type Phase =
  | { at: "reading" }
  | { at: "read-failed"; message: string }
  | { at: "form"; source: BotCopySource; note: { lead?: string; text: string } | null }
  | { at: "making"; source: BotCopySource }
  | {
      at: "unconfirmed";
      source: BotCopySource;
      listed: boolean | null;
      botId: string | null;
      checking?: boolean;
    }
  | {
      at: "result";
      source: BotCopySource;
      plan: CopyPlan;
      working?: "check" | "retry";
      error?: string;
    };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** The account choice for a model whose account the source keeps alone: unchosen, an id, or none. */
type Choice = { chosen: false } | { chosen: true; account: string | null };

export function DuplicateBot({
  bot,
  bots,
  connection,
  info,
  accounts,
  onClose,
}: {
  bot: { id: string; name: string };
  /** The bots the app holds: whether the engine's refusal is of the name. */
  bots: readonly Pick<Bot, "id" | "name">[];
  connection: ConnectionState;
  info: HostInfo;
  accounts: GatewayAccount[];
  /** `open`: the copy to open, when the person chose "Open". */
  onClose: (open: string | null) => void;
}) {
  const bridge = useBridge();
  const [phase, setPhase] = useState<Phase>({ at: "reading" });
  const [name, setName] = useState(defaultCopyName(bot.name));
  // On the engine, its refusal of the copy, said under the name until the name is edited.
  const [refused, setRefused] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (refused !== null) nameRef.current?.focus();
  }, [refused]);
  // What the copy is for: the source's, read with it, until the person changes it.
  const [job, setJob] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<CopyItem>>(
    () => new Set<CopyItem>(["picture", "model", "instructions", "tools"]),
  );
  const [choice, setChoice] = useState<Choice>({ chosen: false });
  const [review, setReview] = useState<string | null>(null);
  const [said, setSaid] = useState("");
  // Where the dialog opened: the gateway, the target and the connection's start. Another of any
  // of them, a reconnect to the same gateway included, ends it.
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
  const kept = "source" in phase ? keptAlone(phase.source, accounts) : null;
  const shared = "source" in phase ? sharedAccounts(phase.source, accounts) : [];
  const offer = copyOffer(connection, info);
  // The engine copies the bot whole in one write: the dialog is its name, and the copy opens.
  const engine = connection.engine === true;
  const on = engineMachine(connection);
  const busy =
    phase.at === "making" ||
    (phase.at === "result" && phase.working !== undefined) ||
    (phase.at === "unconfirmed" && phase.checking === true);

  const ended = (source: BotCopySource, outcome: BotCopyOutcome) => {
    if (!live.current) return;
    // On the engine, a name another bot has, by the list the app holds, is said under the name.
    // Anything else is said above Duplicate, where it was pressed.
    if (outcome.kind === "not-sent" && engine && nameTaken(bots, "", name)) {
      setPhase({ at: "form", source, note: null });
      setRefused(outcome.message);
      setSaid(`Couldn't duplicate ${source.name}`);
    } else if (outcome.kind === "not-sent") {
      setPhase({
        at: "form",
        source,
        note: { text: `Couldn't duplicate ${source.name}. ${outcome.message}` },
      });
      setSaid(`Couldn't duplicate ${source.name}`);
    } else if (outcome.kind === "refused") {
      const line = refusedLine(outcome.message);
      setPhase({ at: "form", source, note: { lead: line.lead, text: line.rest } });
      setSaid("The gateway didn't make the copy");
    } else if (outcome.kind === "account-changed") {
      // Asked again with what is true now: the bot and its accounts read afresh, nothing chosen.
      setChoice({ chosen: false });
      void bridge.send({ type: "refreshAccounts" }).catch(() => {});
      // Always back to the form: a fresh read from elsewhere leaves the dialog's own source, and
      // the notice of the changed connection with its Close.
      bridge.invoke({ type: "readBotCopy", botId: bot.id }).then(
        (fresh) =>
          live.current &&
          setPhase({
            at: "form",
            source: sourceAfterAccountChange(source, fresh, fromElsewhere(fresh.stamp)),
            note: { text: outcome.message },
          }),
        () =>
          live.current &&
          setPhase({
            at: "form",
            source: sourceAfterAccountChange(source, null, false),
            note: { text: outcome.message },
          }),
      );
      setSaid(outcome.message);
    } else if (outcome.kind === "unconfirmed") {
      setPhase({ at: "unconfirmed", source, listed: outcome.listed, botId: outcome.botId });
      setSaid("Couldn't confirm creation");
    } else if (engine) {
      onClose(outcome.plan.botId);
    } else {
      setPhase({ at: "result", source, plan: outcome.plan });
      setSaid(copyEnding(outcome.plan, source.name).announce);
    }
  };

  // The dialog's one create: what is ticked now, once. Nothing here sends it again.
  const send = (source: BotCopySource) => {
    const named = copyName(name);
    if (named === null) return;
    const wanted = engine ? "" : cleanJob(job ?? source.job ?? "");
    if (wanted === "" && !engine) return;
    const items = [...(engine ? [] : ticked)].filter((item) =>
      checklist(source, accounts, ticked).some((each) => each.item === item),
    );
    if (items.includes("model") && kept && !choice.chosen) return;
    setRefused(null);
    setPhase({ at: "making", source });
    bridge
      .invoke({
        type: "duplicateBot",
        botId: bot.id,
        stamp: source.stamp,
        name: named,
        copy: items,
        ...(items.includes("model") && kept && choice.chosen ? { account: choice.account } : {}),
        job: wanted,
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

  const again = (source: BotCopySource, plan: CopyPlan, how: "check" | "retry") => {
    setPhase({ at: "result", source, plan, working: how });
    bridge
      .invoke(how === "check" ? { type: "checkBotCopy", plan } : { type: "retryBotCopy", plan })
      .then(
        (next) => {
          if (!live.current) return;
          setPhase({ at: "result", source, plan: next });
          setSaid(copyEnding(next, source.name).announce);
        },
        (error: unknown) =>
          live.current && setPhase({ at: "result", source, plan, error: message(error) }),
      );
  };

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target =
      phase.at === "form" && !elsewhere
        ? rootRef.current?.querySelector<HTMLElement>("[data-b-focus]")
        : phase.at === "result" ||
            phase.at === "read-failed" ||
            phase.at === "unconfirmed" ||
            elsewhere
          ? rootRef.current?.querySelector<HTMLElement>("h2")
          : null;
    target?.focus();
  }, [phase.at, elsewhere]);

  const close = (open: string | null = null) => {
    if (!busy) onClose(open);
  };
  const closeButton = (label = "Close", quiet = false) => (
    <button
      type="button"
      className="button"
      data-variant={quiet ? "quiet" : undefined}
      disabled={busy}
      onClick={() => close()}
    >
      {label}
    </button>
  );

  let title = `Duplicate ${sourceName}`;
  let body: ReactNode;
  let foot: ReactNode;
  if (elsewhere && phase.at !== "making") {
    body = (
      <Note tone="warn" testId="copy-elsewhere">
        <p>{elsewhereLine(elsewhere, engine)}</p>
      </Note>
    );
    foot = <div className="b-actions b-delete-actions">{closeButton()}</div>;
  } else if (phase.at === "reading") {
    body = <Wait>{engine ? `Reading ${bot.name}…` : `Reading ${bot.name} from the gateway…`}</Wait>;
    foot = <div className="b-actions b-delete-actions">{closeButton("Cancel", true)}</div>;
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
        {closeButton("Cancel", true)}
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
        {closeButton("Close", phase.listed !== true)}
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
  } else if (phase.at === "result") {
    const ending = copyEnding(phase.plan, phase.source.name);
    title = ending.title;
    body = (
      <>
        {ending.warning && (
          <Note tone="warn" testId="copy-limits">
            <p>{ending.warning}</p>
          </Note>
        )}
        <p className="b-delete-lead">{ending.line}</p>
        <p className="b-hint b-copy-lead">{ROWS_LEAD}</p>
        <ul className="b-copy-rows" data-testid="copy-rows">
          {phase.plan.rows.map((row) => (
            <li key={row.key} data-status={row.status}>
              <span className="b-copy-row-label">{rowLabel(row, phase.plan.name)}</span>
              <span className="b-copy-row-word">{rowWord(row)}</span>
              {reviewable(row) && (
                <>
                  <button
                    type="button"
                    className="button b-copy-review"
                    data-variant="quiet"
                    data-size="sm"
                    aria-expanded={review === row.key}
                    onClick={() => setReview((was) => (was === row.key ? null : row.key))}
                  >
                    Review change
                  </button>
                  {review === row.key && (
                    <span className="b-copy-review-lines">
                      {reviewLines(row).map((line) => (
                        <span key={line}>{line}</span>
                      ))}
                    </span>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
        {phase.working && (
          <Wait>{phase.working === "check" ? "Reading the copy again…" : "Writing again…"}</Wait>
        )}
        {phase.error && (
          <Note tone="danger">
            <p>{phase.error}</p>
          </Note>
        )}
        {ending.after && <p className="b-hint b-copy-after">{ending.after}</p>}
      </>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        {closeButton(
          ending.check || ending.retry || !ending.open ? "Leave it as it is" : "Close",
          true,
        )}
        {ending.check && (
          <button
            type="button"
            className="button"
            data-variant="quiet"
            disabled={busy}
            onClick={() => again(phase.source, phase.plan, "check")}
          >
            Check again
          </button>
        )}
        {ending.retry && offer === "ready" && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => again(phase.source, phase.plan, "retry")}
          >
            Try again
          </button>
        )}
        {ending.open && (
          <button
            type="button"
            className="button"
            disabled={busy}
            onClick={() => close(phase.plan.botId)}
          >
            Open {phase.plan.name}
          </button>
        )}
      </div>
    );
  } else {
    const source = phase.source;
    const making = phase.at === "making";
    const items = engine ? [] : checklist(source, accounts, ticked);
    const needsChoice =
      ticked.has("model") && kept !== null && items.some((each) => each.item === "model");
    const named = copyName(name);
    const nameRefused = phase.at === "form" && refused !== null;
    const jobText = job ?? source.job ?? "";
    const canSend =
      !making &&
      !nameRefused &&
      offer === "ready" &&
      named !== null &&
      (engine || jobGiven(jobText)) &&
      sameStamp(gatewayStamp(connection), source.stamp) &&
      connection.connectedAt === source.stamp.connectedAt &&
      (!needsChoice || choice.chosen);
    const ref = parseModelRef(source.model);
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
            aria-describedby={
              nameRefused
                ? "b-copy-name-error"
                : !engine && phase.at === "form" && phase.note
                  ? "b-copy-note"
                  : undefined
            }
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
        {!engine && phase.at === "form" && phase.note && (
          <div id="b-copy-note">
            <Note tone="danger" testId="copy-note">
              <p>
                {phase.note.lead && <b>{phase.note.lead}</b>} {phase.note.text}
              </p>
            </Note>
          </div>
        )}
        {!engine && (
          <JobField value={jobText} onChange={setJob} disabled={making} testId="copy-job" />
        )}
        {!engine && (
          <h3 className="b-group b-copy-heading">
            {COPIED_HEADING} <InfoTip id="b-copy-unlinked" about="copies" />
          </h3>
        )}
        {!engine && <InfoCard id="b-copy-unlinked">{UNLINKED_LINE(source.name)}</InfoCard>}
        <ul className="b-copy-checks" data-testid="copy-checks" hidden={engine}>
          {items.map((each) => (
            <li key={each.item}>
              <label className="b-delete-check b-copy-check">
                <input
                  type="checkbox"
                  checked={ticked.has(each.item)}
                  disabled={making}
                  aria-describedby={`b-copy-line-${each.item}`}
                  onChange={(event) =>
                    setTicked((was) => {
                      const next = new Set(was);
                      if (event.target.checked) next.add(each.item);
                      else next.delete(each.item);
                      return next;
                    })
                  }
                />
                <span>
                  {each.label}
                  <span className="b-hint b-copy-line" id={`b-copy-line-${each.item}`}>
                    {each.line}
                  </span>
                </span>
              </label>
              {each.item === "tools" &&
                limitsLeftOutLines(source).map((line) => (
                  <p key={line} className="b-hint b-copy-leftout">
                    {line}
                  </p>
                ))}
              {each.more && (
                <>
                  <InfoTip id={`b-copy-more-${each.item}`} about={each.label} />
                  <InfoCard id={`b-copy-more-${each.item}`}>{each.more}</InfoCard>
                </>
              )}
              {each.item === "model" && needsChoice && (
                <div
                  className="b-copy-accounts"
                  role="radiogroup"
                  aria-label="Account for the copy"
                >
                  {[
                    ...shared.map((account) => ({
                      id: account.id as string | null,
                      title: account.label ?? account.id,
                      line: null as string | null,
                    })),
                    {
                      id: null,
                      title: GATEWAY_CHOOSES,
                      line: gatewayChoosesLine(ref ? `${ref.provider}/${ref.model}` : "its model"),
                    },
                  ].map((option) => (
                    <label key={option.id ?? "gateway"} className="b-delete-check b-copy-check">
                      <input
                        type="radio"
                        name="b-copy-account"
                        disabled={making}
                        checked={choice.chosen && choice.account === option.id}
                        onChange={() => setChoice({ chosen: true, account: option.id })}
                      />
                      <span>
                        {option.title}
                        {option.line && <span className="b-hint b-copy-line">{option.line}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
        {!engine && <h3 className="b-group">{NOT_COPIED_HEADING}</h3>}
        {!engine && (
          <ul className="b-list" data-testid="copy-not">
            {notCopied(source, accounts).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
      </>
    );
    foot = (
      <>
        {!making && offer === "needs-admin" && (
          <AdminBar
            connection={connection}
            info={info}
            need={`Duplicating ${source.name} needs admin access.`}
          />
        )}
        {!making && offer === "offline" && (
          <Note tone="warn">
            <p>
              Not connected to {on ?? "the gateway"}. Duplicating {source.name} needs the
              connection.
            </p>
          </Note>
        )}
        {/* On the engine, what kept the copy from being made, above the press that asked. */}
        {engine && phase.at === "form" && phase.note && (
          <Note tone="danger" testId="copy-note">
            <p>
              {phase.note.lead && <b>{phase.note.lead}</b>} {phase.note.text}
            </p>
          </Note>
        )}
        <div className="b-actions b-delete-actions">
          {closeButton("Cancel", true)}
          <button
            type="button"
            className="button"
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
            {title}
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
