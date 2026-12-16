// Bring your bots over: one sheet, opened from the first run or the machine's ready page. The
// sources found, then a source's bots, every one ticked, each with what it runs on; one press
// brings them over in the engine, which carries on after Close. Then what came, Open and Undo, and
// what stayed behind in plain groups. The sources are only read.
import {
  type Bot,
  type EngineAgent,
  type EngineAgentKind,
  type EngineImport,
  type ImportBotPreview,
} from "@clawtrate/core";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AgentLogo } from "../AgentLogo.tsx";
import { Avatar, Creature } from "../Avatar.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { BackIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { AGENT_FACTS, FIRST_RUN_WORDS } from "../setup/first-run-words.ts";
import { requestBringOver } from "./door.ts";
import {
  addedChats,
  botStates,
  chosenAgain,
  connectedEngine,
  listedCreature,
  foundByProduct,
  noticeOf,
  readyAgents,
  runEnded,
  runsOn,
  tickedAtFirst,
  unsureLine,
  type BringOver,
  type BringRun,
  type Found,
  type FoundHome,
  shownHome,
  useFound,
  type ChosenNote,
} from "./run.ts";
import { BRING_WORDS as W, countsWords, foundWords, homeName, leftGroups } from "./words.ts";
import "../setup/first-run.css";
import "./bring.css";

/** A bot's line in the list: what it holds, or, brought over before, what is new since. */
export function chooseLine(bot: ImportBotPreview, anyBefore: boolean): string {
  const counts = countsWords({ chats: bot.chats, routines: bot.schedules, skills: bot.skills });
  if (!bot.before) return anyBefore ? [W.isNew, counts].filter(Boolean).join(" · ") : counts;
  const since = bot.new;
  if (since === undefined || !tickedAtFirst(bot)) return `${W.alreadyHere} · ${W.nothingNew}`;
  return since.chats > 0 ? `${W.alreadyHere} · ${W.newChats(since.chats)}` : W.alreadyHere;
}

/** The press: how many bots go over, or only what is new when one was brought before. */
export function pressWords(chosen: readonly ImportBotPreview[]): string {
  return chosen.some((bot) => bot.before) ? W.bringNew : W.bring(chosen.length);
}

function Head({
  title,
  onBack,
  onClose,
}: {
  title: string;
  onBack?: (() => void) | undefined;
  onClose: () => void;
}) {
  return (
    <div className="other-sheet-head bring-head">
      {onBack && (
        <button
          type="button"
          className="icon-button bring-back"
          aria-label={W.back}
          title={W.back}
          onClick={onBack}
        >
          <BackIcon />
        </button>
      )}
      <h2 id="bring-title" tabIndex={-1}>
        {title}
      </h2>
      <button
        type="button"
        className="icon-button"
        aria-label={W.close}
        title={W.close}
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/**
 * A bot's face. One already here (`listed.before`) is drawn as the bots list draws it. One this
 * bringing over makes is the creature it is listed and brought over as, then its own once its
 * picture is read, so it never shows another creature in between.
 */
function Face({
  listed,
  bot,
  landed,
}: {
  listed: ImportBotPreview;
  bot?: Bot | undefined;
  landed?: boolean;
}) {
  return (
    <span className="bring-face" data-landed={landed ? "" : undefined}>
      {bot !== undefined && (bot.avatarUrl || listed.before) ? (
        <Avatar bot={bot} className="bring-avatar" />
      ) : (
        <span className="avatar bring-avatar" aria-hidden="true">
          <Creature choice={listedCreature(listed.source)} />
        </span>
      )}
    </span>
  );
}

// The engine takes a resolved path, which a trailing slash isn't.
const resolved = (path: string) => path.trim().replace(/(.)\/+$/, "$1");

/**
 * Panels 2 and 8: each source found, with its own sentence and button when it can't be read.
 * After Undo, `removed` says what went, in the lede's place, until the sheet closes.
 */
function Sources({
  homes,
  where,
  looking,
  ready,
  failed,
  removed,
  onChoose,
  onAgain,
  onChooseFolder,
  onTypeFolder,
  onFolderHome,
  folderNote,
}: {
  homes: readonly FoundHome[];
  where: string;
  /** Read again as the sheet opens: a home's bots are chosen from the new read only. */
  looking: boolean;
  /** The engine answered: what it found is all there is. */
  ready: boolean;
  /** The look got no answer and nothing was shown: Try again looks again. */
  failed: boolean;
  removed: string | undefined;
  onChoose: (home: FoundHome) => void;
  onAgain: () => void;
  /** Choose folder, on this Mac's engine only. */
  onChooseFolder: (() => void) | undefined;
  /** The folder's path typed, on a machine's engine: the home found there, or null. */
  onTypeFolder: ((path: string) => Promise<string | null>) | undefined;
  /** Opens the home found at the path typed. */
  onFolderHome: (home: string) => void;
  /** What the last folder chosen brought instead of bots. */
  folderNote: ChosenNote | null;
}) {
  const shown = homes.filter(shownHome);
  const [path, setPath] = useState("");
  const typed = resolved(path);
  // The path typed now, for an answer that arrives after an edit.
  const typedNow = useRef("");
  // The path last looked in, while it's checked and after: its answer stands only while it's still
  // the path typed, so a late one for an earlier path neither shows nor opens.
  const [asked, setAsked] = useState<{ path: string; checking: boolean } | null>(null);
  const checking = asked?.checking === true;
  return (
    <>
      <p className="bring-lede" data-testid={removed ? "bring-removed" : undefined}>
        {removed ?? W.lede}
      </p>
      {shown.length === 0 && (
        // Never blank: where the rows will be, it looks, or it says nothing was found.
        <div className="fr-card">
          <div className="fr-row bring-row" data-testid="bring-looking">
            <div className="fr-grow">
              <p className="fr-name" role="status">
                {ready ? (
                  // OpenClaw is named only where its home was found, empty.
                  homes.some((home) => home.product === "openclaw") ? (
                    W.noneFoundOn(where)
                  ) : (
                    W.noneFound(where)
                  )
                ) : failed ? (
                  W.cantLook(where)
                ) : (
                  <span className="fr-shim">{FIRST_RUN_WORDS.looking(where)}</span>
                )}
              </p>
            </div>
            {failed && (
              <button type="button" className="button" data-size="sm" onClick={onAgain}>
                {W.tryAgain}
              </button>
            )}
          </div>
        </div>
      )}
      {shown.length > 0 && (
        <ul className="fr-card">
          {shown.map((home) => (
            <SourceRow
              key={home.id}
              home={home}
              where={where}
              looking={looking}
              onPress={() => (home.bots === null ? onAgain() : onChoose(home))}
            />
          ))}
        </ul>
      )}
      {(onChooseFolder || onTypeFolder) && (
        <div className="fr-card">
          <div className="fr-row bring-row" data-testid="bring-folder">
            <div className="fr-grow">
              <p className="fr-name">{W.folderTitle}</p>
              <p className="fr-line">{onTypeFolder ? W.folderTyped(where) : W.folderLine}</p>
              {onTypeFolder && (
                <form
                  className="other-field bring-folder-path"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (checking || typed === "") return;
                    const looked = typed;
                    setAsked({ path: looked, checking: true });
                    void onTypeFolder(looked).then((home) => {
                      setAsked({ path: looked, checking: false });
                      if (home !== null && typedNow.current === looked) onFolderHome(home);
                    });
                  }}
                >
                  <input
                    type="text"
                    aria-label={W.folderPath(where)}
                    placeholder={W.folderPathExample}
                    spellCheck={false}
                    autoComplete="off"
                    value={path}
                    onChange={(event) => {
                      setPath(event.target.value);
                      typedNow.current = resolved(event.target.value);
                    }}
                  />
                  <button
                    type="submit"
                    className="button"
                    data-size="sm"
                    disabled={looking || typed === "" || checking}
                  >
                    {checking ? W.checkingFolder : W.lookInFolder}
                  </button>
                </form>
              )}
              <FolderNote
                note={!onTypeFolder || (asked?.path === typed && !checking) ? folderNote : null}
                typed={onTypeFolder !== undefined}
              />
            </div>
            {onChooseFolder && (
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={looking}
                onClick={onChooseFolder}
              >
                {W.chooseFolder}
              </button>
            )}
          </div>
        </div>
      )}
      <p className="other-fine bring-fine">{W.keysNever}</p>
    </>
  );
}

/**
 * A source's row: its bots and Bring over, or the stop that holds it and Try again. A stop's
 * sentence that runs past two lines beside its button gets `data-long-stop`, which puts the button
 * under it at phone width (bring.css). It is measured beside the button each time, so moving the
 * button under never changes the answer; while the home is read again the row stays as it was.
 */
function SourceRow({
  home,
  where,
  looking,
  onPress,
}: {
  home: FoundHome;
  where: string;
  looking: boolean;
  onPress: () => void;
}) {
  const stop = home.bots === null ? W.cantRead(home.product, where, home.why) : null;
  const row = useRef<HTMLLIElement>(null);
  const line = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const li = row.current!;
    if (stop === null) return void li.removeAttribute("data-long-stop");
    if (looking) return;
    const measure = () => {
      li.removeAttribute("data-long-stop");
      const sentence = line.current!;
      const lines = sentence.offsetHeight / parseFloat(getComputedStyle(sentence).lineHeight);
      li.toggleAttribute("data-long-stop", lines > 2.5);
    };
    measure();
    // The card's width is the row's, beside or under: only a change of it is measured again.
    let width = li.offsetWidth;
    const resized = new ResizeObserver(() => {
      if (li.offsetWidth === width) return;
      width = li.offsetWidth;
      measure();
    });
    resized.observe(li);
    return () => resized.disconnect();
  }, [stop, looking]);
  return (
    <li ref={row} className="fr-row bring-row" data-testid="bring-source">
      <AgentLogo logo={home.product} className="fr-mark" />
      <div className="fr-grow">
        <p className="fr-name">{homeName(home.product, home.name)}</p>
        {/* Read again: the wait shows, and its end is heard when the line comes back. */}
        <p ref={line} className="fr-line" aria-live="polite">
          {looking ? (
            <span className="fr-shim">{W.lookingAgain}</span>
          ) : home.bots === null ? (
            stop
          ) : (
            W.onThisComputer(home.bots.length, where)
          )}
        </p>
      </div>
      <button type="button" className="button" data-size="sm" disabled={looking} onClick={onPress}>
        {home.bots === null ? W.tryAgain : W.bringOver}
      </button>
    </li>
  );
}

/** Under Choose folder: why the folder brought no bots, set apart as its answer. */
export function FolderNote({ note, typed = false }: { note: ChosenNote | null; typed?: boolean }) {
  if (note === null || (typed && note === "interrupted")) return null;
  return (
    <p className="fr-line bring-folder-note" data-testid="bring-folder-note">
      {note === "refused"
        ? typed
          ? W.folderRefusedTyped
          : W.folderRefused
        : note === "link"
          ? typed
            ? W.folderLinkTyped
            : W.folderLink
          : note === "missing"
            ? W.folderMissing
            : note === "failed"
              ? W.folderFailed
              : note === "interrupted"
                ? W.folderInterrupted
                : W.folderEmpty}
    </p>
  );
}

/**
 * Panels 3 and 9: every bot ticked, its counts, and what it runs on; one press. Chosen again after
 * Try again, only the bots `kept` from the first choice are ticked, each on what it was to run on,
 * under `note`.
 */
function Choose({
  home,
  ready,
  bots,
  where,
  onBring,
  kept,
  note,
}: {
  home: FoundHome & { bots: ImportBotPreview[] };
  ready: readonly EngineAgentKind[];
  /** The bots here: one a source was brought over to before is drawn as itself. */
  bots: readonly Bot[];
  where: string;
  onBring: (bots: BringRun["bots"]) => void;
  kept?: BringRun["bots"];
  note?: string;
}) {
  const [ticked, setTicked] = useState(
    () => new Set((kept ?? home.bots.filter(tickedAtFirst)).map((bot) => bot.source)),
  );
  const [agents, setAgents] = useState<Record<string, EngineAgentKind | null>>(() =>
    Object.fromEntries(
      home.bots.map((bot) => {
        const was = kept?.find((each) => each.source === bot.source)?.agent;
        return [bot.source, was && ready.includes(was) ? was : runsOn(bot.model, ready)];
      }),
    ),
  );
  const anyBefore = home.bots.some((bot) => bot.before);
  const chosen = home.bots.filter((bot) => ticked.has(bot.source) && agents[bot.source] != null);
  const toggle = (source: string) =>
    setTicked((was) => {
      const next = new Set(was);
      if (!next.delete(source)) next.add(source);
      return next;
    });
  return (
    <>
      {note && (
        <p className="bring-lede" role="status" data-testid="bring-changed">
          {note}
        </p>
      )}
      <p className="bring-colhead">{W.runsOn}</p>
      <ul className="fr-card">
        {home.bots.map((bot) => {
          const on = ticked.has(bot.source);
          const agent = agents[bot.source] ?? null;
          return (
            <li
              key={bot.source}
              className="bring-row"
              data-off={on ? undefined : ""}
              data-testid="bring-bot"
            >
              {/* The row is the checkbox's label, so a press anywhere on it toggles; the checkbox
                  keeps its own name, and a press on the select inside it only opens the select. */}
              <label className="fr-row bring-toggle">
                <input
                  type="checkbox"
                  className="bring-tick"
                  checked={on}
                  aria-label={bot.name}
                  onChange={() => toggle(bot.source)}
                />
                <Face listed={bot} bot={bots.find((each) => each.id === bot.botId)} />
                <span className="fr-grow">
                  <span className="fr-name">{bot.name}</span>
                  <span className="fr-line">{chooseLine(bot, anyBefore)}</span>
                </span>
                {on && agent !== null && ready.length > 1 ? (
                  <select
                    className="bring-pick"
                    aria-label={`${W.runsOn}, ${bot.name}`}
                    value={agent}
                    onChange={(event) =>
                      setAgents({ ...agents, [bot.source]: event.target.value as EngineAgentKind })
                    }
                  >
                    {ready.map((each) => (
                      <option key={each} value={each}>
                        {AGENT_FACTS[each].name}
                      </option>
                    ))}
                  </select>
                ) : on && agent !== null ? (
                  <span className="bring-word">{AGENT_FACTS[agent].name}</span>
                ) : null}
              </label>
            </li>
          );
        })}
      </ul>
      {anyBefore ? (
        <p className="other-fine bring-fine">{W.keptHere}</p>
      ) : (
        <>
          <p className="other-fine bring-fine">
            {W.footnote(home.product)}
            <InfoTip id="bring-footnote-more" about={W.title} />
          </p>
          <InfoCard id="bring-footnote-more">{W.footnoteMore(where)}</InfoCard>
        </>
      )}
      <div className="bring-foot">
        <span className="fr-sp" />
        <button
          type="button"
          className="button"
          data-variant="primary"
          disabled={chosen.length === 0}
          onClick={() =>
            onBring(chosen.map((bot) => ({ ...bot, agent: agents[bot.source] as EngineAgentKind })))
          }
        >
          {pressWords(chosen)}
        </button>
      </div>
    </>
  );
}

/** The counts a bot's row shows once it is here: what came, routines paused by their reason. */
function cameLine(run: BringRun, source: string, bot: ImportBotPreview): string {
  const result = run.result?.bots.find((each) => each.source === source);
  if (result === undefined)
    return countsWords({ chats: bot.chats, routines: bot.schedules, skills: bot.skills });
  const { came, paused } = result;
  return countsWords(
    { chats: came.chats ?? 0, routines: came.schedules ?? 0, skills: came.skills ?? 0 },
    paused,
  );
}

/** Panel 4: each bot as it lands; Close leaves it running, Stop keeps what landed. */
function Bringing({
  run,
  running,
  bots,
  where,
  onStop,
  onCheckAgain,
}: {
  run: BringRun;
  running: EngineImport | undefined;
  bots: readonly Bot[];
  where: string;
  onStop: () => void;
  onCheckAgain: () => void;
}) {
  const states = botStates(run, running);
  // A bot already here keeps its face from the preview until the result names it.
  const faceId = (bot: ImportBotPreview) => (bot.before ? bot.botId : undefined);
  const unknown = run.unsettled !== undefined;
  return (
    <>
      <ul className="fr-card">
        {run.bots.map((bot, at) => {
          const state = states[at]!;
          const here = state === "here";
          return (
            <li
              key={bot.source}
              className="fr-row bring-row"
              data-next={state === "next" && !unknown ? "" : undefined}
              data-testid="bring-landing"
            >
              <Face listed={bot} bot={bots.find((each) => each.id === faceId(bot))} landed={here} />
              <div className="fr-grow">
                <p className="fr-name">{bot.name}</p>
                {unknown && !here ? null : typeof state === "object" ? (
                  <>
                    <p className="fr-line">{W.chatsOf(state.done, state.total)}</p>
                    <div className="bring-bar" aria-hidden="true">
                      <i style={{ width: `${(state.done / Math.max(state.total, 1)) * 100}%` }} />
                    </div>
                  </>
                ) : (
                  <p className="fr-line">{here ? cameLine(run, bot.source, bot) : W.next}</p>
                )}
              </div>
              {here && (
                <span className="fr-state">
                  <i className="fr-dot" data-tone="ok" />
                  {W.here}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {run.stopNote && (
        <p className="other-fine bring-fine" role="status" data-testid="bring-stop-note">
          {run.stopNote === "running" ? W.stopStillRunning : W.stopUnsure}
        </p>
      )}
      {run.unsettled !== undefined && (
        <p className="other-fine bring-fine" role="status" data-testid="bring-check-failed">
          {W.checkFailed(where)}
        </p>
      )}
      <div className="bring-foot">
        {!unknown && <p className="fr-line">{W.canClose}</p>}
        <span className="fr-sp" />
        {run.unsettled !== undefined && (
          <button type="button" className="button" data-size="sm" onClick={onCheckAgain}>
            {W.checkAgain}
          </button>
        )}
        <button
          type="button"
          className="button"
          data-size="sm"
          disabled={run.stopped}
          onClick={onStop}
        >
          {W.stop}
        </button>
      </div>
    </>
  );
}

/** Each chosen bot's id here, once its run gave one. */
const botIds = (run: BringRun): Map<string, string> =>
  new Map(
    (run.result?.bots ?? []).flatMap((bot) =>
      bot.botId === null ? [] : [[bot.source, bot.botId] as const],
    ),
  );

/** Whether an Undo stopped before it was sure of every bot: it removed some, or isn't sure. */
const undoStopped = (run: BringRun): boolean =>
  !run.undoing && (run.undone !== undefined || (run.unsure?.length ?? 0) > 0);

/** Whether the bringing over still holds an Undo's outcome a later press settles. */
const owesUndo = (run: BringRun): boolean => undoStopped(run) || (run.went?.length ?? 0) > 0;

/**
 * What the landed panel and its drill-down show. Once an Undo has run or is running, one set:
 * a bot it isn't sure of, by name alone, and the bots the bot list still has; only those still
 * listed give the totals, the routines' note and what stayed behind. Otherwise every bot the run
 * brought, as it landed.
 */
function shown(run: BringRun, bots: readonly Bot[]) {
  const ids = botIds(run);
  const went = new Set(run.went ?? []);
  const unsure = run.unsure ?? [];
  const guarded = run.undoing || owesUndo(run);
  const listed = new Set(bots.map((bot) => bot.id));
  const rows = run.bots.filter((bot) => {
    const botId = ids.get(bot.source);
    if (botId === undefined || went.has(bot.source)) return false;
    return !guarded || unsure.includes(bot.source) || listed.has(botId);
  });
  const counted = (run.result?.bots ?? []).filter(
    (bot) =>
      !guarded || (rows.some((row) => row.source === bot.source) && !unsure.includes(bot.source)),
  );
  const left: Record<string, number> = {};
  for (const bot of counted)
    for (const [code, n] of Object.entries(bot.left)) left[code] = (left[code] ?? 0) + n;
  const items = counted.flatMap((bot) =>
    (bot.items ?? []).map((item) => ({ ...item, source: bot.source })),
  );
  return { ids, unsure, rows, counted, left, items };
}

/** A row at a card's foot that opens a page: the whole row is its button, ending in a chevron. */
function OpenRow({ words, onOpen }: { words: string; onOpen: () => void }) {
  return (
    <li className="bring-row">
      <button type="button" className="fr-row wbl-open" onClick={onOpen}>
        <span className="fr-grow">
          <span className="fr-name">{words}</span>
        </span>
        <ChevronIcon className="wbl-chev" />
      </button>
    </li>
  );
}

/** Panel 5: the bots that are here, Open each; what stayed behind; Undo while the sheet is open. */
function Landed({
  run,
  bots,
  onOpen,
  onLeft,
  onUndo,
  onDone,
}: {
  run: BringRun;
  bots: readonly Bot[];
  onOpen: (botId: string) => void;
  onLeft: () => void;
  onUndo: () => void;
  onDone: () => void;
}) {
  // An Undo that stopped or runs: the bots it removed are gone from the list, one it isn't sure of
  // is said by its name alone, and only a bot the bot list still has is shown, counted or opened.
  const { ids, unsure, rows: here, counted, left } = shown(run, bots);
  const { total } = leftGroups(left, run.product);
  const paused = counted.some((bot) => (bot.came.schedules ?? 0) > 0 && (bot.paused ?? 0) > 0);
  const canUndo = run.bots.some((bot) => !bot.before && ids.has(bot.source)) || addedChats(run) > 0;
  return (
    <>
      {ids.size === 0 && <p className="bring-lede">{W.noneCame(total)}</p>}
      {(here.length > 0 || total > 0) && (
        <ul className="fr-card">
          {here.map((bot) => {
            const botId = ids.get(bot.source)!;
            const unconfirmed = unsure.includes(bot.source);
            const openable = !unconfirmed;
            return (
              <li key={bot.source} className="fr-row bring-row" data-testid="bring-here">
                <Face listed={bot} bot={bots.find((each) => each.id === botId)} landed />
                <div className="fr-grow">
                  <p className="fr-name">{bot.name}</p>
                  <p className="fr-line">
                    {unconfirmed
                      ? bot.before
                        ? W.chatRemovalUnconfirmed
                        : W.removalUnconfirmed
                      : cameLine(run, bot.source, bot)}
                  </p>
                </div>
                {!run.undoing && openable && (
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    onClick={() => onOpen(botId)}
                  >
                    {W.open}
                  </button>
                )}
              </li>
            );
          })}
          {total > 0 && <OpenRow words={W.stayedBehind(total)} onOpen={onLeft} />}
        </ul>
      )}
      {paused && <p className="other-fine bring-fine">{W.pausedNote(run.product)}</p>}
      {unsure.length > 0 && !run.undoing ? (
        <p className="other-fine bring-fine" role="status" data-testid="bring-undo-unsure">
          {unsureLine(run)}
        </p>
      ) : (
        run.undone &&
        !run.undoing && (
          <p className="other-fine bring-fine" role="status" data-testid="bring-undo-stopped">
            {W.undoStopped(run.undone.removed, run.undone.total)}
          </p>
        )
      )}
      <div className="bring-foot">
        {canUndo && (
          <button type="button" className="button" disabled={run.undoing} onClick={onUndo}>
            {W.undo}
          </button>
        )}
        <span className="fr-sp" />
        <button type="button" className="button" data-variant="primary" onClick={onDone}>
          {W.done}
        </button>
      </div>
    </>
  );
}

/**
 * Panel 6: what stayed behind, in plain groups with their counts; a chat from a newer version has
 * Check for updates in its count's place, where the app can check.
 */
function Left({
  run,
  bots,
  onUpdates,
  onEvery,
}: {
  run: BringRun;
  bots: readonly Bot[];
  onUpdates: (() => void) | undefined;
  onEvery: () => void;
}) {
  const { left, items } = shown(run, bots);
  return (
    <>
      <ul className="fr-card">
        {leftGroups(left, run.product).groups.map((group) => (
          <li key={group.title} className="fr-row bring-row" data-testid="bring-left">
            <div className="fr-grow">
              <p className="fr-name">{group.title}</p>
              {group.line && <p className="fr-line">{group.line}</p>}
            </div>
            {"update" in group && onUpdates ? (
              <button type="button" className="button" data-size="sm" onClick={onUpdates}>
                {W.checkForUpdates}
              </button>
            ) : (
              <span className="bring-num">{group.count}</span>
            )}
          </li>
        ))}
        {/* An older engine lists no item and gives only the groups. Any list opens, even one whose
            items are all kept changes: the panel then says how many aren't listed. */}
        {items.length > 0 && <OpenRow words={W.showEveryItem} onOpen={onEvery} />}
      </ul>
    </>
  );
}

/**
 * Panel 7: every item that stayed behind, under its group's title: where it was, a path or a name,
 * its bot's name when more than one bot came, and how many it stands for when more than one. What
 * the engine counted past its list is said.
 */
function Items({ run, bots }: { run: BringRun; bots: readonly Bot[] }) {
  const { left, items, counted } = shown(run, bots);
  const several = counted.length > 1;
  const { groups, total } = leftGroups(left, run.product);
  const listed = items
    .filter((item) => groups.some((group) => group.has(item.code)))
    .reduce((n, item) => n + (item.count ?? 1), 0);
  return (
    <>
      {groups.map((group) => {
        const mine = items.filter((item) => group.has(item.code));
        if (mine.length === 0) return null;
        return (
          <section key={group.title} className="bring-items" data-testid="bring-items">
            <h3 className="bring-group">{group.title}</h3>
            <ul className="fr-card">
              {mine.map((item, at) => (
                <li key={at} className="fr-row bring-row bring-item" data-testid="bring-item">
                  <div className="fr-grow">
                    <p className="bring-where">{item.where}</p>
                    {several && (
                      <p className="fr-line">
                        {run.bots.find((bot) => bot.source === item.source)?.name}
                      </p>
                    )}
                  </div>
                  {(item.count ?? 1) > 1 && <span className="bring-num">{item.count}</span>}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {total > listed && <p className="other-fine bring-fine">{W.notListed(total - listed)}</p>}
    </>
  );
}

export type View =
  | { at: "sources"; removed?: string }
  | { at: "choose"; home: string }
  | { at: "left" }
  | { at: "items" };

export function BringBotsOver({
  found,
  over,
  agents,
  running,
  bots,
  where,
  initial = { at: "sources" },
  onAgain,
  onChooseFolder,
  onTypeFolder,
  folderNote = null,
  onUpdates,
  onOpen,
  onClose,
}: {
  found: Found;
  over: BringOver;
  agents: readonly EngineAgent[];
  running: EngineImport | undefined;
  bots: readonly Bot[];
  /** Where the bots are found: "this computer", or a machine's name on its engine. */
  where: string;
  initial?: View;
  onAgain: () => void;
  /**
   * Choose folder, only on this Mac's engine: the home in the folder the person chose, by its id,
   * or null when none was chosen or the engine refused it.
   */
  onChooseFolder?: (() => Promise<string | null>) | undefined;
  /** On a machine's engine instead: the home in the folder at the typed path, as above. */
  onTypeFolder?: ((path: string) => Promise<string | null>) | undefined;
  /** What the last folder chosen brought instead of bots. */
  folderNote?: ChosenNote | null;
  /** Check for updates, where the app can. */
  onUpdates?: (() => void) | undefined;
  onOpen: (botId: string) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>(initial);
  // What Undo removed, said under the sources' title until the sheet closes.
  const [removed, setRemoved] = useState(initial.at === "sources" ? initial.removed : undefined);
  const { run } = over;
  const ready = readyAgents(agents);
  const choosing =
    view.at === "choose" ? found.homes.find((home) => home.id === view.home) : undefined;
  // A run under way, or ended and not closed, is what the sheet shows.
  const ended = run !== null && runEnded(run);
  const landed = run === null ? 0 : botIds(run).size;
  let title: string;
  let body: ReactNode;
  let back: (() => void) | undefined;
  if (run !== null && run.unconfirmed === true) {
    // Whether its start went through isn't known: said at once, with nothing to press but Close.
    title = W.importStatus;
    body = (
      <p className="other-fine bring-fine" role="status" data-testid="bring-start-unsure">
        {W.startUnsure(where)}
      </p>
    );
  } else if (run !== null && !ended) {
    title = run.unsettled === undefined ? W.bringing(run.bots.length) : W.importStatus;
    body = (
      <Bringing
        run={run}
        running={running}
        bots={bots}
        where={where}
        onStop={over.stop}
        onCheckAgain={over.checkAgain}
      />
    );
  } else if (run?.reread !== undefined) {
    // Try again found chosen bots changed or gone: chosen again from the home as read then.
    const { same, changed, gone } = chosenAgain(run, run.reread);
    const names = (each: BringRun["bots"]) => each.map((bot) => bot.name);
    title = W.from(run.product);
    body = (
      <Choose
        key="reread"
        home={{ id: run.home, product: run.product, name: "", bots: run.reread }}
        ready={ready}
        bots={bots}
        where={where}
        kept={same}
        note={W.chosenChanged(names(changed), names(gone))}
        onBring={(chosen) => over.start(run.home, run.product, chosen, run.path)}
      />
    );
    back = () => {
      over.clear();
      setView({ at: "sources" });
    };
  } else if (run !== null && view.at === "items") {
    title = W.everyItem;
    body = <Items run={run} bots={bots} />;
    back = () => setView({ at: "left" });
  } else if (run !== null && view.at === "left") {
    title = W.whatStayed;
    body = (
      <Left
        run={run}
        bots={bots}
        onUpdates={
          onUpdates &&
          (() => {
            over.clear();
            onUpdates();
          })
        }
        onEvery={() => setView({ at: "items" })}
      />
    );
    back = () => setView({ at: "sources" });
  } else if (run !== null) {
    title = run.undoing ? W.undoing : undoStopped(run) ? W.undoStoppedTitle : W.areHere(landed);
    body = (
      <Landed
        run={run}
        bots={bots}
        onOpen={(botId) => {
          // A bringing over that still owes an Undo's outcome is kept, to be shown again.
          if (!owesUndo(run)) over.clear();
          onOpen(botId);
        }}
        onLeft={() => setView({ at: "left" })}
        // Back to the sources, saying what went; the line goes when the sheet closes.
        onUndo={() => {
          const made = run.bots.filter((bot) => !bot.before && botIds(run).has(bot.source));
          const chats = addedChats(run);
          // Said only once every bot went: an Undo that stopped says so on this panel instead.
          void over.undo().then((done) => {
            if (done === false) return;
            over.clear();
            const { kept, changed } = done;
            setRemoved(W.removed(made.length, chats - kept - changed, kept, changed, run.product));
            setView({ at: "sources" });
            onAgain();
          });
        }}
        onDone={() => {
          over.clear();
          onClose();
        }}
      />
    );
  } else if (choosing?.bots) {
    title = W.from(choosing.product);
    body = (
      <Choose
        home={{ ...choosing, bots: choosing.bots }}
        ready={ready}
        bots={bots}
        where={where}
        onBring={(chosen) => over.start(choosing.id, choosing.product, chosen, choosing.path)}
      />
    );
    back = () => setView({ at: "sources" });
  } else {
    title = W.title;
    body = (
      <Sources
        homes={found.homes}
        where={where}
        looking={found.status === "looking"}
        ready={found.status === "ready" && found.failed !== true}
        failed={found.failed === true}
        removed={removed}
        onChoose={(home) => setView({ at: "choose", home: home.id })}
        onAgain={onAgain}
        folderNote={folderNote}
        onChooseFolder={
          onChooseFolder &&
          (() =>
            void onChooseFolder().then((home) => {
              if (home !== null) setView({ at: "choose", home });
            }))
        }
        onTypeFolder={onTypeFolder}
        onFolderHome={(home) => setView({ at: "choose", home })}
      />
    );
  }
  // Closed once it has ended, Undo is no longer offered.
  const close = () => {
    if (ended) over.clear();
    onClose();
  };
  return (
    <Dialog kind="confirm" labelledBy="bring-title" onClose={close} testId="bring-bots-over">
      <div className="b-confirm other-sheet bring-sheet">
        <Head title={title} onBack={back} onClose={close} />
        {body}
      </div>
    </Dialog>
  );
}

/** What the notices of starts whose outcome is unknown show and do (`useBringOver`'s). */
export type StartNotices = Pick<BringOver, "starts" | "prevent" | "closeStart" | "retryStart">;

/**
 * The notice when a run ended with its sheet closed: Show opens what came, Try again goes on, or
 * opens the sheet when the bots must be chosen again (`onRetry` gives true).
 */
export function BringNotice({
  run,
  onShow,
  onRetry,
  onClose,
  starts = null,
  where = "this computer",
  onCheckAgain = () => {},
  onDismiss = onClose,
}: {
  run: BringRun | null;
  onShow: () => void;
  onRetry: () => void | Promise<boolean>;
  onClose: () => void;
  /** Where the bringing over runs, for a run whose end couldn't be read. */
  where?: string;
  onCheckAgain?: () => void;
  /** Close on a run whose end couldn't be read: the notice goes, the run and its id stay. */
  onDismiss?: () => void;
  /** The starts whose outcome is unknown, on the machine the app is on: each one's notice. */
  starts?: StartNotices | null;
}) {
  // Newest first, each with only what it can do now.
  const unsure = [...(starts?.starts ?? [])].reverse().map((start) => (
    <div
      className="bring-notice"
      role="status"
      data-testid="bring-notice"
      data-start={start.state}
      key={start.press}
    >
      <p>
        {start.state === "refused"
          ? W.startRefused(where)
          : start.state === "settled"
            ? W.startSettled(where)
            : W.startUnsure(where)}
      </p>
      {start.state === "preventable" && (
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => void starts!.prevent(start.press).catch(() => {})}
        >
          {W.preventLateStart}
        </button>
      )}
      {start.canRetry && (
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => starts!.retryStart(start.press)}
        >
          {W.tryAgain}
        </button>
      )}
      <button
        type="button"
        className="icon-button"
        aria-label={W.close}
        title={W.close}
        onClick={() => starts!.closeStart(start.press)}
      >
        <CloseIcon />
      </button>
    </div>
  ));
  const front = runNotice({ run, onShow, onRetry, onClose, where, onCheckAgain, onDismiss });
  if (front === null && unsure.length === 0) return null;
  // A start left unconfirmed is never hidden by a later run: that run's notice goes above it.
  return (
    <div className="bring-notices">
      {front}
      {unsure}
    </div>
  );
}

function runNotice({
  run,
  onShow,
  onRetry,
  onClose,
  where,
  onCheckAgain,
  onDismiss,
}: {
  run: BringRun | null;
  onShow: () => void;
  onRetry: () => void | Promise<boolean>;
  onClose: () => void;
  where: string;
  onCheckAgain: () => void;
  onDismiss: () => void;
}) {
  // A run whose end couldn't be read: said, with Check again, until it is known or put away.
  if (run?.unsettled !== undefined) {
    if (run.noticeHidden === true) return null;
    return (
      <div className="bring-notice" role="status" data-testid="bring-notice">
        <p>{W.checkFailed(where)}</p>
        <button type="button" className="button" data-size="sm" onClick={onCheckAgain}>
          {W.checkAgain}
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label={W.close}
          title={W.close}
          onClick={onDismiss}
        >
          <CloseIcon />
        </button>
      </div>
    );
  }
  const notice = noticeOf(run);
  if (notice === null) return null;
  const retry = () =>
    void Promise.resolve(onRetry())
      .then((again) => {
        if (again === true) onShow();
      })
      .catch(() => {});
  return (
    <div className="bring-notice" role="status" data-testid="bring-notice">
      <p>{notice.text}</p>
      <button
        type="button"
        className="button"
        data-size="sm"
        onClick={notice.partway ? retry : onShow}
      >
        {notice.partway ? W.tryAgain : W.show}
      </button>
      <button
        type="button"
        className="icon-button"
        aria-label={W.close}
        title={W.close}
        onClick={onClose}
      >
        <CloseIcon />
      </button>
    </div>
  );
}

/**
 * Settings' door, on the page of the machine the bots live on: what is found there, and the
 * sheet. Shown to a person who can manage it; it closes Settings for the sheet.
 */
export function BringOverRow({ name, onClose }: { name: string; onClose: () => void }) {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const { found } = useFound(bridge, connection.canAdmin, connectedEngine(connection));
  if (!connection.canAdmin) return null;
  const byProduct = foundByProduct(found);
  return (
    <div>
      <button
        type="button"
        className="b-open settings-card-row"
        data-page="bring-bots-over"
        onClick={() => {
          if (requestBringOver()) onClose();
        }}
      >
        <span className="settings-card-text">
          <span className="settings-card-title">{W.title}</span>
          {found.status === "ready" && (
            <small>{byProduct.length > 0 ? foundWords(byProduct) : W.noneYet(name)}</small>
          )}
        </span>
        <span className="settings-card-open" aria-hidden="true">
          <ChevronIcon />
        </span>
      </button>
    </div>
  );
}
