// Import a bot (docs/design/bots.md section 26, F-265): the person chooses a Clawtrate file; the
// page reads it in its order (its size before anything else, then the checks of `readBotFile`), and
// the first failure refuses the whole file with its reason alone. Its picture is then drawn again
// small, and one that can't be used is left out. A file that passes is reviewed: that picture, the
// name to give the bot, each instruction file in full as text, the settings that will be written
// and what is left out, and what a file never carries. Nothing is created until Add Bot. Then the
// host reads the file, with that picture, itself, and the same writes and read-backs as Duplicate
// follow, with the same rows. The dialog belongs to the gateway and connection it opened on.

import {
  avatarFor,
  cleanJob,
  COMES_WITH_HEADING,
  comesWithLine,
  copyName,
  firstUnseen,
  gatewayStamp,
  givenFileLine,
  importUnseenLine,
  MAX_BOT_FILE_BYTES,
  madeWithout,
  mayBeWithout,
  readBotFile,
  sameStamp,
  shownExactly,
  type BotCopyOutcome,
  type BotFile,
  type ConnectionState,
  type CopyPlan,
  type ReadStamp,
  type ImportModelCheck,
  type PictureLost,
  utf8Bytes,
  withPicture,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Creature } from "../Avatar.tsx";
import { useBridge } from "../bridge.tsx";
import { CloseIcon, ChevronIcon } from "../icons.tsx";
import { copyOffer, refusedLine, unconfirmedLine } from "./copy-words.ts";
import { copyResultView, CopyResultFoot } from "./CopyResult.tsx";
import { pictureAgain } from "./AvatarPicker.tsx";
import { Dialog } from "./Dialog.tsx";
import {
  DROP_LIMIT,
  ENGINE_DROP_LIMIT,
  ENGINE_REVIEW_NOTE,
  LABEL_CUT,
  labelCut,
  DROP_LINE,
  fileRows,
  HIDE,
  IMPORT_FROM,
  IMPORT_INTRO,
  IMPORT_TITLE,
  INSTRUCTION_NAMES,
  instructionFileLine,
  MODELS_UNREAD_LINE,
  NEVER_LINES,
  NO_ACCOUNT_LINE,
  engineNoAccountLine,
  NOT_CREATED_TITLE,
  pictureLeftOut,
  readingLine,
  REFUSED_LEAD,
  refusedRest,
  REVIEW_NOTE,
  reviewLine,
  reviewTitle,
  settingsRow,
  SHOW,
  shownBot,
  sizeRefusal,
  sizeWords,
  WITHOUT_MODEL,
} from "./file-words.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { JobField, Note, Wait } from "./parts.tsx";
import { JOB_PROMPT, jobGiven } from "./setup-ask.ts";
import { engineMachine } from "../format.ts";

/** `file`, and `bytes` as the host reads it, with its picture drawn again; `lost`: without it, and why. */
type Chosen = { fileName: string; bytes: Uint8Array; file: BotFile; lost: PictureLost | null };
type Phase =
  | { at: "choose"; refused: string | null }
  | { at: "reading"; fileName: string }
  | {
      at: "review";
      chosen: Chosen;
      check: ImportModelCheck | null;
      note: { lead?: string; text: string } | null;
    }
  | { at: "adding"; chosen: Chosen }
  | {
      at: "unconfirmed";
      chosen: Chosen;
      listed: boolean | null;
      botId: string | null;
      checking?: boolean;
    }
  /** Made, without some of the file's files for the bot: `line` names them. */
  | { at: "not-added"; botId: string; line: string }
  | { at: "result"; chosen: Chosen; plan: CopyPlan; working?: "check" | "retry"; error?: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** On the engine a bot's job is its `SOUL.md`: the file's, when it has one, becomes it. */
const soulOf = (file: BotFile): string | null => {
  const soul = file.instructions["SOUL.md"];
  return soul !== undefined && soul.trim() !== "" ? soul : null;
};

/**
 * A text of the file as it is, but each character that wouldn't show, or that changes the order of
 * the rest, written as its code, and said to be: what the person reads is what the bot gets.
 */
function FileText({ text, bot }: { text: string; bot: string }) {
  const unseen = firstUnseen(text);
  return (
    <>
      {unseen !== undefined && <p className="b-hint">{importUnseenLine(bot, unseen)}</p>}
      <pre className="b-export-text">{shownExactly(text)}</pre>
    </>
  );
}

export function ImportBot({
  connection,
  onClose,
}: {
  connection: ConnectionState;
  /** `open`: the new bot to open, when the person chose "Open". */
  onClose: (open: string | null) => void;
}) {
  const bridge = useBridge();
  const [phase, setPhase] = useState<Phase>({ at: "choose", refused: null });
  const [name, setName] = useState("");
  // What the new bot is for: the file's, or empty for a file without one; the person can change it.
  const [job, setJob] = useState("");
  const [said, setSaid] = useState("");
  const [over, setOver] = useState(false);
  // The person chose to go on without the file's model, the gateway's models unread.
  const [withoutModel, setWithoutModel] = useState(false);
  // The instruction texts the person opened with Show.
  const [shown, setShown] = useState<Set<string>>(() => new Set());
  const input = useRef<HTMLInputElement>(null);
  // The review's model check, kept for a review shown again after Add Bot was refused.
  const checked = useRef<ImportModelCheck | null>(null);
  // Where the dialog opened: the gateway, the target and the connection's start then. Another of
  // any of them, a reconnect to the same gateway included, ends the dialog.
  const [origin] = useState<ReadStamp>(() => ({
    ...gatewayStamp(connection),
    connectedAt: connection.connectedAt,
  }));
  const elsewhere =
    (origin.gatewayId !== null &&
      connection.gatewayId !== null &&
      connection.gatewayId !== origin.gatewayId) ||
    connection.target !== origin.target ||
    connection.connectedAt !== origin.connectedAt;
  // The stamp a write carries: the one opened on, or, when that gateway hadn't named itself, the
  // name it gave since on the same target.
  const stamp: ReadStamp =
    origin.gatewayId === null && connection.target === origin.target
      ? { ...gatewayStamp(connection), connectedAt: origin.connectedAt }
      : origin;
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const offer = copyOffer(connection);
  const engine = connection.engine === true;
  const on = engineMachine(connection);

  // Read a chosen file in its order; nothing of a refused file is used or shown but its reason.
  const take = async (picked: File) => {
    setPhase({ at: "reading", fileName: picked.name });
    const refuse = (reason: string) => {
      if (!live.current) return;
      setPhase({ at: "choose", refused: reason });
      setSaid("Clawtrate can't read this file");
    };
    if (picked.size > MAX_BOT_FILE_BYTES) return refuse(sizeRefusal(picked.size));
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await picked.arrayBuffer());
    } catch (error) {
      return refuse(message(error));
    }
    const read = readBotFile(bytes);
    if (!read.ok && read.without === undefined) return refuse(read.reason);
    let { file, lost }: { file: BotFile; lost: PictureLost | null } = read.ok
      ? { file: read.file, lost: null }
      : read.without!;
    if (file.picture !== null) {
      const again = await pictureAgain(file.picture);
      if (!live.current) return;
      const picture = typeof again === "string" ? null : again.url;
      const drawn = withPicture(bytes, picture);
      // Drawn again, a picture can take more room than it had, and the file still has its limit.
      if (typeof again === "string") lost = again;
      else if (drawn.length > MAX_BOT_FILE_BYTES) lost = "too-large";
      else bytes = drawn;
      file = { ...file, picture: lost === null ? picture : null };
    }
    if (lost !== null) bytes = withPicture(bytes, null);
    const chosen = { fileName: picked.name, bytes, file, lost };
    setName(file.name);
    setJob(file.job ?? "");
    setShown(new Set());
    setSaid("Showing what the file would create");
    checkModel(chosen);
  };

  // The review's model check: the host reads the gateway's models first when they aren't yet.
  // Shown as reading until it answers; Try again asks it again.
  const checkModel = (chosen: Chosen) => {
    const file = chosen.file;
    checked.current = null;
    setWithoutModel(false);
    setPhase({ at: "review", chosen, check: null, note: null });
    bridge.invoke({ type: "checkBotImport", model: file.model, effort: file.effort }).then(
      (check) => {
        checked.current = check;
        if (live.current)
          setPhase((was) =>
            was.at === "review" && was.chosen === chosen ? { ...was, check } : was,
          );
      },
      () => {
        const check: ImportModelCheck = {
          model: file.model === null ? "none" : "unknown",
          effort: file.effort ? "unknown" : "none",
          defaultModel: null,
        };
        checked.current = check;
        if (live.current)
          setPhase((was) =>
            was.at === "review" && was.chosen === chosen ? { ...was, check } : was,
          );
      },
    );
  };

  const ended = (chosen: Chosen, outcome: BotCopyOutcome) => {
    if (!live.current) return;
    if (outcome.kind === "not-sent" || outcome.kind === "account-changed")
      setPhase({ at: "review", chosen, check: checked.current, note: { text: outcome.message } });
    else if (outcome.kind === "refused") {
      const line = refusedLine(outcome.message);
      setPhase({
        at: "review",
        chosen,
        check: checked.current,
        note: { lead: line.lead.replace("the copy", "the bot"), text: line.rest },
      });
      setSaid("The gateway didn't make the bot");
    } else if (outcome.kind === "unconfirmed") {
      setPhase({ at: "unconfirmed", chosen, listed: outcome.listed, botId: outcome.botId });
      setSaid("Couldn't confirm creation");
    } else if (engine) {
      const { plan, notAdded, unsure } = outcome;
      if (notAdded === undefined) return onClose(plan.botId);
      const line = (unsure ? mayBeWithout : madeWithout)(plan.name, notAdded);
      setPhase({ at: "not-added", botId: plan.botId, line });
      setSaid(line);
    } else {
      setPhase({ at: "result", chosen, plan: outcome.plan });
      setSaid(
        outcome.plan.rows.every((row) => row.status === "written")
          ? `${outcome.plan.name} is ready`
          : "Some settings still need attention",
      );
    }
  };

  // Add Bot: the file handed to the host, which reads it again; sent once.
  const add = async (chosen: Chosen) => {
    const named = copyName(name);
    const soul = engine ? soulOf(chosen.file) : null;
    if (named === null || (soul === null && !jobGiven(job))) return;
    setPhase({ at: "adding", chosen });
    try {
      const buffer = new ArrayBuffer(chosen.bytes.length);
      new Uint8Array(buffer).set(chosen.bytes);
      const attached = await bridge.attach({
        name: "bot.json",
        type: "application/json",
        data: buffer,
      });
      const outcome = await bridge.invoke({
        type: "importBot",
        attachmentId: attached.id,
        stamp,
        name: named,
        ...(checked.current?.model === "unknown" && withoutModel ? { withoutModel: true } : {}),
        job: soul === null ? cleanJob(job) : "",
        // The review above lists them.
        ...(chosen.file.references === undefined ? {} : { references: true }),
      });
      ended(chosen, outcome);
    } catch {
      // No outcome came back: nothing says the bot wasn't made. Check again reads, only.
      ended(chosen, { kind: "unconfirmed", name: named, listed: null, botId: null });
    }
  };

  const findAgain = (chosen: Chosen) => {
    setPhase((was) => (was.at === "unconfirmed" ? { ...was, checking: true } : was));
    bridge.invoke({ type: "findBotCopy", name: copyName(name) ?? name, stamp }).then(
      (outcome) => ended(chosen, outcome),
      () =>
        live.current &&
        setPhase((was) =>
          was.at === "unconfirmed" ? { ...was, checking: false, listed: null } : was,
        ),
    );
  };

  const again = (chosen: Chosen, plan: CopyPlan, how: "check" | "retry") => {
    setPhase({ at: "result", chosen, plan, working: how });
    bridge
      .invoke(how === "check" ? { type: "checkBotCopy", plan } : { type: "retryBotCopy", plan })
      .then(
        (next) => live.current && setPhase({ at: "result", chosen, plan: next }),
        (error: unknown) =>
          live.current && setPhase({ at: "result", chosen, plan, error: message(error) }),
      );
  };

  const busy =
    phase.at === "adding" ||
    (phase.at === "result" && phase.working !== undefined) ||
    (phase.at === "unconfirmed" && phase.checking === true);
  const close = (open: string | null = null) => {
    if (!busy) onClose(open);
  };
  const closeButton = (label = "Close"): ReactNode => (
    <button type="button" className="button" disabled={busy} onClick={() => close()}>
      {label}
    </button>
  );

  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const target =
      phase.at === "review" || phase.at === "choose"
        ? rootRef.current?.querySelector<HTMLElement>("[data-b-focus]")
        : phase.at === "result" || phase.at === "unconfirmed" || phase.at === "not-added"
          ? rootRef.current?.querySelector<HTMLElement>("h2")
          : null;
    target?.focus();
  }, [phase.at]);

  let title = IMPORT_TITLE;
  let body: ReactNode;
  let foot: ReactNode;
  if (elsewhere && phase.at !== "adding" && phase.at !== "not-added") {
    body = (
      <Note tone="warn" testId="import-elsewhere">
        <p>
          The connection to {on ?? "the gateway"} changed since this dialog opened, so it no longer
          applies. Nothing more was sent.
        </p>
      </Note>
    );
    foot = <div className="b-actions b-delete-actions">{closeButton()}</div>;
  } else if (phase.at === "choose" || phase.at === "reading") {
    body = (
      <>
        <p className="b-hint b-export-intro">{IMPORT_INTRO}</p>
        {phase.at === "choose" && phase.refused && (
          <Note tone="danger" testId="import-refused">
            <p>
              <b>{REFUSED_LEAD}</b> {refusedRest(phase.refused)}
            </p>
          </Note>
        )}
        <div
          className="b-drop"
          data-over={over || undefined}
          data-testid="import-drop"
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            const picked = event.dataTransfer.files[0];
            if (picked && phase.at === "choose") void take(picked);
          }}
        >
          {phase.at === "reading" ? (
            <Wait>{readingLine(phase.fileName)}</Wait>
          ) : (
            <>
              <p>{DROP_LINE}</p>
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-b-focus=""
                onClick={() => input.current?.click()}
              >
                {phase.refused ? "Choose another file…" : "Choose file…"}
              </button>
              <p className="b-hint">{engine ? ENGINE_DROP_LIMIT : DROP_LIMIT}</p>
            </>
          )}
          <input
            ref={input}
            type="file"
            accept=".json,application/json"
            hidden
            data-testid="import-input"
            onChange={(event) => {
              const picked = event.target.files?.[0];
              event.target.value = "";
              if (picked) void take(picked);
            }}
          />
        </div>
      </>
    );
    foot = <div className="b-actions b-delete-actions">{closeButton("Cancel")}</div>;
  } else if (phase.at === "not-added") {
    const { botId } = phase;
    body = (
      <Note tone="warn" testId="import-not-added">
        <p>{phase.line}</p>
      </Note>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        {closeButton()}
        <button
          type="button"
          className="button"
          data-variant="primary"
          onClick={() => close(botId)}
        >
          Open
        </button>
      </div>
    );
  } else if (phase.at === "unconfirmed") {
    body = (
      <Note tone="warn" testId="copy-unconfirmed">
        <p>{unconfirmedLine(copyName(name) ?? name, phase.listed, on)}</p>
        {/* They are given only once the bot is known to be made. */}
        {phase.listed === true && phase.chosen.file.references !== undefined && (
          <p>
            {madeWithout(
              copyName(name) ?? name,
              phase.chosen.file.references.map((file) => file.name),
            )}
          </p>
        )}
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
            onClick={() => findAgain(phase.chosen)}
          >
            Check again
          </button>
        )}
      </div>
    );
  } else if (phase.at === "result") {
    const view = copyResultView({
      plan: phase.plan,
      sourceName: IMPORT_FROM,
      working: phase.working,
      error: phase.error,
    });
    const plan = phase.plan;
    title = view.title;
    body = view.body;
    foot = (
      <CopyResultFoot
        plan={plan}
        sourceName={IMPORT_FROM}
        busy={busy}
        canRetry={offer === "ready"}
        onAgain={(how) => again(phase.chosen, phase.plan, how)}
        onOpen={() => close(plan.botId)}
        onClose={() => close()}
      />
    );
  } else {
    const { chosen } = phase;
    const file = chosen.file;
    const adding = phase.at === "adding";
    const check = phase.at === "review" ? phase.check : null;
    const settings = settingsRow(file, check, engine);
    const soul = engine ? soulOf(file) : null;
    // On the engine the job is written to `SOUL.md`, so that file has no row of its own.
    const rows = fileRows(file).filter((row) => !engine || row.name !== "SOUL.md");
    const named = copyName(name);
    const bot = shownBot(named ?? file.name);
    // What the new bot will show: its picture, or the creature the picture is of.
    const avatar = file.picture === null ? null : avatarFor({ id: "", avatarUrl: file.picture });
    const canAdd =
      !adding &&
      offer === "ready" &&
      named !== null &&
      (soul !== null || jobGiven(job)) &&
      check !== null &&
      (check.model !== "unknown" || withoutModel) &&
      sameStamp(gatewayStamp(connection), stamp);
    title = reviewTitle(file.name);
    body = (
      <>
        {avatar?.kind === "image" && <img className="b-import-picture" src={avatar.url} alt="" />}
        {avatar?.kind === "creature" && (
          <span className="b-import-picture">
            <Creature choice={avatar.choice} />
          </span>
        )}
        <label className="b-field">
          <span>Name</span>
          <input
            className="input"
            type="text"
            value={name}
            maxLength={256}
            disabled={adding}
            data-b-focus=""
            data-testid="import-name"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        {soul === null ? (
          <JobField value={job} onChange={setJob} disabled={adding} testId="import-job" />
        ) : (
          <div className="b-field" data-testid="import-job">
            <span>{JOB_PROMPT}</span>
            <FileText text={soul} bot={bot} />
          </div>
        )}
        {phase.at === "review" && phase.note && (
          <Note tone="danger" testId="import-note">
            <p>
              {phase.note.lead && <b>{phase.note.lead}</b>} {phase.note.text}
            </p>
          </Note>
        )}
        <p className="b-hint b-import-line">{reviewLine(file, chosen.fileName)}</p>
        {chosen.lost && <p className="b-hint">{pictureLeftOut(chosen.lost)}</p>}
        {engine && labelCut(file.label) && <p className="b-hint">{LABEL_CUT}</p>}
        <Note>
          <p>{engine ? ENGINE_REVIEW_NOTE : REVIEW_NOTE}</p>
        </Note>
        {check?.model === "unknown" && (
          <Note tone="warn" testId="import-models-unread">
            <p>{MODELS_UNREAD_LINE}</p>
            <label className="b-delete-check">
              <input
                type="checkbox"
                checked={withoutModel}
                disabled={adding}
                onChange={(event) => setWithoutModel(event.target.checked)}
                data-testid="import-without-model"
              />
              <span>{WITHOUT_MODEL}</span>
            </label>
            <button
              type="button"
              className="button"
              disabled={adding}
              onClick={() => checkModel(chosen)}
            >
              Try again
            </button>
          </Note>
        )}
        <div className="b-import-rows" data-testid="import-rows">
          {rows.map((row) => {
            const open = shown.has(row.name);
            const info = `b-import-file-${row.name === "AGENTS.md" ? "agents" : "soul"}`;
            return (
              <div key={row.name} className="b-import-row" data-testid={`import-file-${row.name}`}>
                <p className="b-import-file">
                  <span>{row.title}</span>
                  {row.text !== null && (
                    <button
                      type="button"
                      className="unfold"
                      aria-expanded={open}
                      onClick={() =>
                        setShown((was) => {
                          const next = new Set(was);
                          if (open) next.delete(row.name);
                          else next.add(row.name);
                          return next;
                        })
                      }
                    >
                      {open ? HIDE : SHOW}
                      <ChevronIcon className="unfold-chevron" />
                    </button>
                  )}
                  <InfoTip id={info} about={INSTRUCTION_NAMES[row.name]} />
                </p>
                <InfoCard id={info}>{instructionFileLine(row.name)}</InfoCard>
                {open && row.text !== null && <FileText text={row.text} bot={bot} />}
              </div>
            );
          })}
          {file.references !== undefined && (
            <div className="b-import-row" data-testid="import-given">
              <h3 className="b-group">{COMES_WITH_HEADING}</h3>
              <p className="b-hint">{comesWithLine(bot)}</p>
              {file.references.map((each) => {
                const key = `given:${each.name}`;
                const open = shown.has(key);
                return (
                  <div key={key} data-testid={`import-given-${each.name}`}>
                    <p className="b-import-file">
                      <span>
                        {givenFileLine(each.name, sizeWords(utf8Bytes(each.text).length))}
                      </span>
                      <button
                        type="button"
                        className="unfold"
                        aria-label={`${open ? HIDE : SHOW} ${each.name}`}
                        aria-expanded={open}
                        onClick={() =>
                          setShown((was) => {
                            const next = new Set(was);
                            if (open) next.delete(key);
                            else next.add(key);
                            return next;
                          })
                        }
                      >
                        {open ? HIDE : SHOW}
                        <ChevronIcon className="unfold-chevron" />
                      </button>
                    </p>
                    {open && <FileText text={each.text} bot={bot} />}
                  </div>
                );
              })}
            </div>
          )}
          <details className="b-import-row">
            <summary>{settings.title}</summary>
            <ul className="b-list">
              {settings.lines.map((line) => (
                <li key={line.what}>
                  {line.what} · {line.word}
                </li>
              ))}
            </ul>
            {settings.after && <p className="b-hint">{settings.after}</p>}
          </details>
          <details className="b-import-row">
            <summary>{NOT_CREATED_TITLE}</summary>
            <ul className="b-list">
              {NEVER_LINES.map((line) => (
                <li key={line}>{line}</li>
              ))}
              <li>{engine ? engineNoAccountLine(file.name) : NO_ACCOUNT_LINE}</li>
            </ul>
          </details>
        </div>
      </>
    );
    foot = (
      <>
        {!adding && offer === "offline" && (
          <Note tone="warn">
            <p>Not connected to {on ?? "the gateway"}. Adding a bot needs the connection.</p>
          </Note>
        )}
        <div className="b-actions b-delete-actions">
          {closeButton("Cancel")}
          <button
            type="button"
            className="button"
            data-variant="primary"
            disabled={!canAdd}
            onClick={() => void add(chosen)}
            data-testid="import-add"
          >
            {adding ? "Adding…" : "Add Bot"}
          </button>
        </div>
      </>
    );
  }

  return (
    <Dialog kind="copy" labelledBy="b-import-title" onClose={() => close()} testId="import-bot">
      <div className="b-sheet" ref={rootRef} aria-busy={phase.at === "reading" || busy}>
        <header className="b-head">
          <h2 id="b-import-title" tabIndex={-1}>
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
