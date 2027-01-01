// Import a bot (docs/design/bots.md section 26, F-265): the person chooses a Clawtrate file; the
// page reads it in its order (its size before anything else, then the checks of `readBotFile`), and
// the first failure refuses the whole file with its reason alone. Its picture is then drawn again
// small, and one that can't be used is left out. A file that passes is reviewed: that picture, the
// name to give the bot, each instruction file in full as text, the settings that will be written
// and what is left out, and what a file never carries. Nothing is created until Add Bot. Then the
// host reads the file, with that picture, itself, and the same writes and read-backs as Duplicate
// follow, with the same rows. The dialog belongs to the gateway and connection it opened on. An Add
// Bot that stops half way stays with that engine across reconnects (`HalfWay.tsx`).

import {
  avatarFor,
  cleanJob,
  jobProblem,
  COMES_WITH_HEADING,
  comesWithLine,
  copyName,
  firstUnseen,
  gatewayStamp,
  givenFileLine,
  importUnseenLine,
  MAX_BOT_FILE_BYTES,
  NEEDS_NEWER,
  IMPORT_NEEDS_FILE_CHECK,
  madeWithout,
  removedDuringImport,
  mayBeWithout,
  readBotFile,
  sameStamp,
  shownExactly,
  type Bot,
  type BotCopyOutcome,
  type GivenToBot,
  type BotFile,
  type AccountsState,
  type ConnectionState,
  type CopyPlan,
  type ReadStamp,
  type ImportModelCheck,
  type PictureLost,
  randomId,
  utf8Bytes,
  withPicture,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { runsComputer } from "../access.ts";
import { requestAgentsPage } from "../setup/agents-page.ts";
import { ENGINE_AGENT_NAMES } from "./words.ts";
import { Creature } from "../Avatar.tsx";
import { useBridge, useClawtrateSelector } from "../bridge.tsx";
import { CloseIcon, ChevronIcon } from "../icons.tsx";
import { copyOffer, elsewhereLine, keptForLine, refusedLine } from "./copy-words.ts";
import { copyResultView, CopyResultFoot } from "./CopyResult.tsx";
import { pictureAgain } from "./AvatarPicker.tsx";
import { keptSheet, sheetKey, useKeptSheet } from "../kept-sheets.ts";
import { featureUpdate } from "../feature-update.tsx";
import { Dialog } from "./Dialog.tsx";
import { HalfWay, pressedOn, type Press } from "./HalfWay.tsx";
import { leftAt, leftBy, madeWords, onNow, readStampOf, type HalfWayAt } from "./half-way-words.ts";
import {
  DROP_LIMIT,
  ENGINE_DROP_LIMIT,
  ENGINE_REVIEW_NOTE,
  LABEL_CUT,
  labelCut,
  DROP_LINE,
  fileRows,
  FOLDER_REFUSAL,
  importAgentLine,
  HIDE,
  IMPORT_FROM,
  IMPORT_INTRO,
  IMPORT_TITLE,
  INSTRUCTION_NAMES,
  instructionFileLine,
  NEVER_LINES,
  NO_ACCOUNT_LINE,
  engineNoAccountLine,
  importUnavailable,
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
  UNREAD_REFUSAL,
} from "./file-words.ts";
import { droppedFiles, isFolder } from "../file-refusals.ts";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { AskFirstChoice } from "./AskFirstChoice.tsx";
import { addNotYetLine, asksNotYetFact, notYetOn } from "./asks-not-yet.ts";
import { JobField, Note, Wait } from "./parts.tsx";
import { JOB_PROMPT } from "./setup-ask.ts";
import { engineMachine } from "../format.ts";

/** `file`, and `bytes` as the host reads it, with its picture drawn again; `lost`: without it, and why. */
type Chosen = { fileName: string; bytes: Uint8Array; file: BotFile; lost: PictureLost | null };
/** One press of Add Bot: what it sends, as the review showed it, the same for every try. */
type Added = Press & {
  chosen: Chosen;
  job: string;
  runsOn: ImportModelCheck["runsOn"];
  permissions?: "full";
};
/** A review with changes that wasn't sent, as something else closed it (`kept-sheets.ts`). */
type Left = { chosen: Chosen; name: string; job: string; free: string | null };
type Phase =
  | { at: "choose"; refused: string | null }
  | { at: "reading"; fileName: string }
  | {
      at: "review";
      chosen: Chosen;
      check: ImportModelCheck | null;
      note: { lead?: string; text: string; refusedOn?: ReadStamp } | null;
    }
  | { at: "adding"; chosen: Chosen }
  /** It isn't known whether the bot was made, or nothing was sent (`HalfWay.tsx`). */
  | { at: "half-way"; chosen: Chosen; added: Added; why: HalfWayAt }
  /** Made, without some of the file's files for the bot: `line` names them. */
  | {
      at: "not-added";
      line: string;
      target?: {
        botId: string;
        gatewayId: string;
        sequence: number;
        commandId: string;
        directions: string;
      };
    }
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
  accounts: { accounts, models },
  onClose,
}: {
  connection: ConnectionState;
  /**
   * The accounts and models the app holds. Once a model, an account's own list or the account new
   * bots start on changes, the review checks the file's model again.
   */
  accounts: AccountsState;
  /**
   * `open`: the new bot to open, once it is made or the person chose "Open". `said`: what a screen
   * reader says of one that opens by itself, some time after its press.
   */
  onClose: (open: string | null, said?: string) => void;
}) {
  const bridge = useBridge();
  const agents = useClawtrateSelector((state) => state.engineAgents);
  const [keptAs] = useState(() =>
    connection.gatewayId === null ? null : sheetKey(connection.gatewayId, null, "import-bot"),
  );
  const [left] = useState(() => (keptAs === null ? null : keptSheet<Left>(keptAs)));
  const [phase, setPhase] = useState<Phase>(() =>
    left
      ? { at: "review", chosen: left.chosen, check: null, note: null }
      : { at: "choose", refused: null },
  );
  const [name, setName] = useState(left?.name ?? "");
  // What the new bot is for: the file's, or empty for a file without one; the person can change it.
  const [job, setJob] = useState(left?.job ?? "");
  // Full access, chosen by the person where the file's agent can't ask before changes yet.
  const [freeOn, setFreeOn] = useState<string | null>(left?.free ?? null);
  const reviewing = phase.at === "review" ? phase.chosen : null;
  const changed =
    reviewing !== null &&
    (name !== reviewing.file.name || job !== (reviewing.file.job ?? "") || freeOn !== null);
  const over = useKeptSheet(
    keptAs,
    changed ? ({ chosen: reviewing, name, job, free: freeOn } satisfies Left) : null,
  );
  /** Made, or cancelled. */
  const end = (open: string | null, said?: string) => {
    over();
    onClose(open, said);
  };
  const [said, setSaid] = useState("");
  const [dragged, setDragged] = useState(false);
  // The instruction texts the person opened with Show.
  const [shown, setShown] = useState<Set<string>>(() => new Set());
  const input = useRef<HTMLInputElement>(null);
  // The review's model check, kept for a review shown again after Add Bot was refused.
  const checked = useRef<ImportModelCheck | null>(null);
  // The connection the dialog is on: the engine, the target and the connection's start. The same
  // engine on a new one takes its place. On another engine a review waits as it is (#7150), and
  // where the first connection named none, nobody can say that this is it: it ends.
  const [origin, setOrigin] = useState<ReadStamp>(() => readStampOf(connection));
  const moved =
    connection.target !== origin.target || connection.connectedAt !== origin.connectedAt;
  if (
    moved &&
    origin.gatewayId !== null &&
    connection.gatewayId === origin.gatewayId &&
    connection.status === "connected"
  )
    setOrigin(readStampOf(connection));
  const onAnother =
    origin.gatewayId !== null &&
    connection.gatewayId !== null &&
    connection.gatewayId !== origin.gatewayId;
  const elsewhere = onAnother || (moved && origin.gatewayId === null);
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
  const [from] = useState(() => on ?? "that computer");
  // As now, for what ends after a wait.
  const latest = useRef(connection);
  useEffect(() => {
    latest.current = connection;
  });

  // Read a chosen file in its order; nothing of a refused file is used or shown but its reason.
  const take = async (picked: File) => {
    setPhase({ at: "reading", fileName: picked.name });
    const refuse = (reason: string) => {
      if (!live.current) return;
      setPhase({ at: "choose", refused: reason });
      setSaid(
        reason === NEEDS_NEWER ? featureUpdate("botFile").line : "Clawtrate can't read this file",
      );
    };
    if (isFolder(picked)) return refuse(FOLDER_REFUSAL);
    if (picked.size > MAX_BOT_FILE_BYTES) return refuse(sizeRefusal(picked.size));
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await picked.arrayBuffer());
    } catch {
      return refuse(UNREAD_REFUSAL);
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
    setFreeOn(null);
    setShown(new Set());
    setSaid("Showing what the file would create");
    checked.current = null;
    setPhase({ at: "review", chosen, check: null, note: null });
  };

  // The review's model check, asked again whenever the models, the accounts or the connection
  // change: the line follows by itself. Shown as reading until its first answer.
  const reviewed = elsewhere ? null : reviewing;
  useEffect(() => {
    if (reviewed === null) return;
    let current = true;
    const { model, effort } = reviewed.file;
    bridge.invoke({ type: "checkBotImport", model, effort }).then(
      (check) => {
        if (!current) return;
        checked.current = check;
        setPhase((was) =>
          was.at === "review" && was.chosen === reviewed ? { ...was, check } : was,
        );
      },
      // The host went away: the next change of the connection asks again.
      () => {},
    );
    return () => {
      current = false;
    };
  }, [bridge, reviewed, models, accounts, connection.status, connection.connectedAt]);

  /** The review again, saying why, on the connection there is now. */
  const refusedWith = (chosen: Chosen, note: { lead?: string; text: string }) => {
    setOrigin(readStampOf(latest.current));
    setPhase({
      at: "review",
      chosen,
      check: checked.current,
      note:
        note.text === IMPORT_NEEDS_FILE_CHECK
          ? { ...note, refusedOn: readStampOf(latest.current) }
          : note,
    });
    setSaid(
      note.text === IMPORT_NEEDS_FILE_CHECK ? featureUpdate("importFiles", on).line : note.text,
    );
  };
  const without = (
    added: Added,
    botId: string,
    named: string,
    { notAdded, unsure, removed }: GivenToBot,
  ) => {
    const line = removed
      ? removedDuringImport(named, notAdded, unsure)
      : unsure
        ? mayBeWithout(named, notAdded)
        : madeWithout(named, notAdded, false);
    const { gatewayId } = added.stamp;
    const state = bridge.getState();
    const sequence = state.bots.find((bot) => bot.id === botId)?.botSequence;
    if (
      removed ||
      unsure ||
      !gatewayId ||
      state.connection.gatewayId !== gatewayId ||
      sequence === undefined
    )
      setPhase({ at: "not-added", line });
    else
      setPhase({
        at: "not-added",
        line,
        target: {
          botId,
          gatewayId,
          sequence,
          commandId: added.id,
          directions: madeWithout(named, notAdded),
        },
      });
    setSaid(line);
  };
  const halfWay = (added: Added, why: HalfWayAt) => {
    if (live.current) setPhase({ at: "half-way", chosen: added.chosen, added, why });
  };

  const ended = (added: Added, outcome: BotCopyOutcome) => {
    const { chosen } = added;
    if (!live.current) return;
    const at = leftAt(outcome, added.earlier);
    if (at !== null || outcome.kind === "unconfirmed") halfWay(added, at ?? "lost");
    else if (outcome.kind === "not-sent" || outcome.kind === "account-changed")
      refusedWith(chosen, { text: outcome.message });
    else if (outcome.kind === "refused") {
      const line = refusedLine(outcome.message);
      refusedWith(chosen, { lead: line.lead.replace("the copy", "the bot"), text: line.rest });
      setSaid("The gateway didn't make the bot");
    } else if (engine) {
      const { plan, notAdded } = outcome;
      if (notAdded === undefined) return end(plan.botId);
      without(added, plan.botId, plan.name, { ...outcome, notAdded });
    } else {
      setPhase({ at: "result", chosen, plan: outcome.plan });
      setSaid(
        outcome.plan.rows.every((row) => row.status === "written")
          ? `${outcome.plan.name} is ready`
          : "Some settings still need attention",
      );
    }
  };

  /** The file handed to the host, which reads it again. */
  const attach = async ({ bytes }: Chosen): Promise<string> => {
    const data = new ArrayBuffer(bytes.length);
    new Uint8Array(data).set(bytes);
    const file = { name: "bot.json", type: "application/json", data };
    return (await bridge.attach(file, () => live.current)).id;
  };

  /** The host takes the file as it answers: one it never came to is let go. */
  const letGo = (attachmentId: string) =>
    void bridge.send({ type: "releaseAttachments", attachmentIds: [attachmentId] });

  // One try of a press: sent once, on the connection there is now, and always under its own id.
  const send = async (press: Added) => {
    const added = onNow(press, latest.current);
    const { chosen } = added;
    setPhase({ at: "adding", chosen });
    let attachmentId: string;
    try {
      attachmentId = await attach(chosen);
    } catch {
      return halfWay(added, added.earlier ?? "no-file");
    }
    try {
      const outcome = await bridge.invoke({
        type: "importBot",
        attachmentId,
        stamp: added.stamp,
        name: added.name,
        commandId: added.id,
        ...(added.earlier === undefined ? {} : { again: true }),
        ...(added.runsOn === undefined ? {} : { runsOn: added.runsOn }),
        job: added.job,
        ...(added.permissions === undefined ? {} : { permissions: added.permissions }),
        // The review lists them.
        ...(chosen.file.references === undefined ? {} : { references: true }),
      });
      ended(added, outcome);
    } catch (error) {
      letGo(attachmentId);
      halfWay(added, leftBy(error, added.earlier));
    }
  };

  // Add Bot: a press of its own, with what the review shows.
  const add = (chosen: Chosen, check: ImportModelCheck, permissions?: "full") => {
    const named = copyName(name);
    const soul = engine ? soulOf(chosen.file) : null;
    if (named === null || (soul === null && jobProblem(job) !== null)) return;
    void send({
      ...pressedOn(connection),
      id: randomId(),
      name: named,
      files: chosen.file.references !== undefined,
      chosen,
      job: soul === null ? cleanJob(job) : "",
      runsOn: check.runsOn,
      ...(permissions !== undefined && { permissions }),
    });
  };

  // The bot of a lost answer is there: it is given the files it still misses, then opens. The dialog
  // stays until they are added, as at the first try.
  const found = async (added: Added, botId: string) => {
    const { chosen, name: named } = added;
    const files = chosen.file.references;
    if (files === undefined) return end(botId, madeWords(named));
    setPhase({ at: "adding", chosen });
    setSaid("");
    const gave = await attach(chosen)
      .then((attachmentId) => {
        const { gatewayId, target } = onNow(added, latest.current).stamp;
        const stamp = { gatewayId, target };
        return bridge
          .invoke({ type: "giveBotFiles", botId, commandId: added.id, stamp, attachmentId })
          .catch((error: unknown) => {
            letGo(attachmentId);
            throw error;
          });
      })
      .catch(() => ({ notAdded: files.map((file) => file.name), unsure: true as const }));
    if (!live.current) return;
    if (gave.notAdded.length === 0) return end(botId, madeWords(named));
    without(added, botId, named, gave);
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

  const bots = useClawtrateSelector((state) => state.bots);
  const [checking, setChecking] = useState(false);
  const target = phase.at === "not-added" ? phase.target : undefined;
  const listed = (on: ConnectionState, rows: Bot[]) =>
    target !== undefined &&
    on.status === "connected" &&
    on.gatewayId === target.gatewayId &&
    on.importFileTarget === true &&
    rows.some((bot) => bot.id === target.botId && bot.botSequence === target.sequence);
  const directions = listed(connection, bots) ? target?.directions : undefined;
  const busy = phase.at === "adding" || (phase.at === "result" && phase.working !== undefined);
  const close = (open: string | null = null) => {
    if (!busy) end(open);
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
        : phase.at === "result" || phase.at === "half-way" || phase.at === "not-added"
          ? rootRef.current?.querySelector<HTMLElement>("h2")
          : null;
    target?.focus();
  }, [phase.at]);

  let title = IMPORT_TITLE;
  let body: ReactNode;
  let foot: ReactNode;
  if (phase.at === "half-way") {
    // Its own, below.
  } else if (
    elsewhere &&
    phase.at !== "adding" &&
    phase.at !== "not-added" &&
    phase.at !== "review"
  ) {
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
    const update =
      phase.at === "choose" && phase.refused === NEEDS_NEWER ? featureUpdate("botFile") : null;
    body = (
      <>
        <p className="b-hint b-export-intro">{IMPORT_INTRO}</p>
        {phase.at === "choose" && phase.refused && (
          <Note tone="danger" testId="import-refused">
            <p>
              <b>{REFUSED_LEAD}</b> {refusedRest(update?.line ?? phase.refused)}
            </p>
            {update?.button}
          </Note>
        )}
        <div
          className="b-drop"
          data-over={dragged || undefined}
          data-testid="import-drop"
          onDragOver={(event) => {
            event.preventDefault();
            setDragged(true);
          }}
          onDragLeave={() => setDragged(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragged(false);
            const picked = droppedFiles(event.dataTransfer)[0];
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
    const open = async () => {
      if (!target || checking) return;
      setChecking(true);
      const state = bridge.getState();
      const answer = listed(state.connection, state.bots)
        ? await bridge
            .invoke({
              type: "readBotMade",
              commandId: target.commandId,
              stamp: gatewayStamp(state.connection),
            })
            .catch(() => null)
        : null;
      if (!live.current) return;
      setChecking(false);
      const now = bridge.getState();
      if (
        answer?.kind === "made" &&
        answer.botId === target.botId &&
        listed(now.connection, now.bots)
      )
        close(target.botId);
      else setPhase({ at: "not-added", line: phase.line });
    };
    body = (
      <Note tone="warn" testId="import-not-added">
        <p>{directions ?? phase.line}</p>
      </Note>
    );
    foot = (
      <div className="b-actions b-delete-actions">
        {closeButton()}
        {directions !== undefined && (
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-testid="import-open"
            disabled={checking}
            onClick={() => void open()}
          >
            Open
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
    const check = phase.at === "review" ? phase.check : checked.current;
    const settings = settingsRow(file, check, engine);
    const provider = file.model?.split("/")[0];
    const setup = agents?.find((row) => row.agent === provider)?.agent ?? null;
    const maySetUp = (now: ConnectionState, rows: typeof agents) =>
      now.engine &&
      copyOffer(now) === "ready" &&
      runsComputer(now) &&
      now.canOperate &&
      now.saved === undefined &&
      sameStamp(gatewayStamp(now), stamp) &&
      rows?.some((row) => setup === null || row.agent === setup);
    const canSetUp = !adding && !elsewhere && maySetUp(connection, agents);
    const openSetup = () => {
      const now = bridge.getState();
      if (maySetUp(now.connection, now.engineAgents)) requestAgentsPage(setup);
    };
    const soul = engine ? soulOf(file) : null;
    // On the engine the job is written to `SOUL.md`, so that file has no row of its own.
    const rows = fileRows(file).filter((row) => !engine || row.name !== "SOUL.md");
    const named = copyName(name);
    const bot = shownBot(named ?? file.name);
    // What the new bot will show: its picture, or the creature the picture is of.
    const avatar = file.picture === null ? null : avatarFor({ id: "", avatarUrl: file.picture });
    // The agent it would run on, where its bots can't ask before changes yet: the person chooses.
    const notYet = engine ? notYetOn({ accounts: { accounts } }, check?.runsOn?.agent, null) : null;
    const free = notYet !== null && freeOn === notYet;
    // A real engine states this in its welcome. The host still checks it again at Add.
    const refusedFiles = phase.at === "review" ? phase.note?.refusedOn : undefined;
    const update =
      !adding &&
      !elsewhere &&
      engine &&
      file.references !== undefined &&
      connection.status === "connected" &&
      (connection.importFileTarget !== true ||
        (refusedFiles &&
          sameStamp(refusedFiles, connection) &&
          refusedFiles.connectedAt === connection.connectedAt))
        ? featureUpdate("importFiles", on)
        : null;
    const canAdd =
      !update &&
      !adding &&
      !elsewhere &&
      (notYet === null || free) &&
      offer === "ready" &&
      named !== null &&
      (soul !== null || jobProblem(job) === null) &&
      check !== null &&
      (!engine || check.runsOn !== undefined) &&
      sameStamp(gatewayStamp(connection), stamp);
    title = reviewTitle(file.name);
    body = (
      <>
        {!adding && elsewhere && (
          <Note tone="warn" testId="import-elsewhere">
            <p>{onAnother ? keptForLine(from) : elsewhereLine("connection")}</p>
          </Note>
        )}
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
        {engine && check && (
          <p className="b-hint">
            {importAgentLine(check, file.model)}
            {!check.runsOn && canSetUp && (
              <>
                {" "}
                <button type="button" className="button" data-size="sm" onClick={openSetup}>
                  {setup ? `Set up ${ENGINE_AGENT_NAMES[setup]}` : "Set up an agent"}
                </button>
              </>
            )}
          </p>
        )}
        {notYet !== null && (
          <AskFirstChoice
            value={free ? "full" : undefined}
            notYet
            why={free ? asksNotYetFact(notYet) : addNotYetLine(notYet, named ?? undefined)}
            disabled={adding}
            onChoose={(value) => setFreeOn(value === "full" ? notYet : null)}
          />
        )}
        {phase.at === "review" && phase.note && !refusedFiles && (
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
        {update && (
          <Note tone="warn" testId="import-files-update">
            <p>{update.line} You can add the bot after the update.</p>
            {update.button}
          </Note>
        )}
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
            onClick={() => check && add(chosen, check, notYet === null ? undefined : "full")}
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
        {phase.at === "half-way" ? (
          <HalfWay
            press={phase.added}
            at={phase.why}
            file={phase.chosen.fileName}
            connection={connection}
            needs={importUnavailable("needs-admin")!}
            onFound={(botId) => void found(phase.added, botId)}
            onRefused={(text) => refusedWith(phase.chosen, { text })}
            onRetry={(earlier) => void send({ ...phase.added, earlier })}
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
          {directions ?? said}
        </p>
      </div>
    </Dialog>
  );
}
