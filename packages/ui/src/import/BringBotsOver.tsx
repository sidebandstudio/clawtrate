// Bring your bots over: one sheet, opened from the first run or the machine's ready page. The
// sources found, then a source's bots, each with what it runs on; one press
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
import { Confirm, Dialog } from "../bots/Dialog.tsx";
import { Select } from "../bots/parts.tsx";
import { EnableFreeModels } from "../bots/FreeModels.tsx";
import { NOT_SET_UP } from "../bots/words.ts";
import { runsComputer } from "../access.ts";
import { useBridgeIfAny } from "../bridge.tsx";
import { BackIcon, ChevronIcon, CloseIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { AGENT_FACTS, FIRST_RUN_WORDS } from "../setup/first-run-words.ts";
import { decidesItself } from "../bots/decides-itself.ts";
import { featureUpdate } from "../feature-update.tsx";
import { BringAsks, askingOf, asksOf, choiceOf, hasLimits, type AskChoice } from "./AskFirst.tsx";
import { keepLeftOut, leftOutOn } from "./left-out.ts";
import { FolderNote } from "./BringParts.tsx";
export { BringNotice, BringOverRow, FolderNote, type StartNotices } from "./BringParts.tsx";
import {
  addedChats,
  agentChoices,
  botStates,
  connectionKey,
  endedPartway,
  endingOf,
  keepsOn,
  leftOf,
  listedCreature,
  namedSince,
  nearlyReady,
  runEnded,
  standingOf,
  startRefusedLine,
  startRows,
  startsOn,
  tickedAtFirst,
  unfinishedOf,
  unsureLine,
  type BringOver,
  type BringRun,
  type Found,
  type FoundHome,
  type HeldAgent,
  type StartRow,
  shownHome,
  type ChosenNote,
} from "./run.ts";
import {
  BRING_WORDS as W,
  countsWords,
  homeName,
  leftGroups,
  limitsLine,
  notReadOf,
} from "./words.ts";
import "../setup/first-run.css";
import "./bring.css";

/** Whether a bot of `bots` other than `own` has `name`, in any case, so a name alone doesn't tell. */
const hasNamesake = (own: Bot, name: string, bots: readonly Bot[]) =>
  bots.some((each) => each.id !== own.id && each.name.toLowerCase() === name.toLowerCase());

/** While another bot has a listed one's name: how the bot it was brought over to is known here. */
function hereAs(bot: ImportBotPreview, bots: readonly Bot[]): string | undefined {
  const own = bot.before ? bots.find((each) => each.id === bot.botId) : undefined;
  const name = bot.name.trim();
  if (own === undefined || !hasNamesake(own, name, bots)) return undefined;
  if (own.theme) return `${own.name} · ${own.theme}`;
  return own.name === name ? undefined : own.name;
}

/**
 * A bot's line in the list: what it holds, or, brought over before, what is new since; then what of
 * it can't be read, on every look until it can. `as`: how the bot it was brought over to is known.
 */
export function chooseLine(bot: ImportBotPreview, anyBefore: boolean, as?: string): string {
  const unread = bot.left.filesUnreadable ?? 0;
  const parts = bot.before
    ? [
        as === undefined ? W.alreadyHere : W.alreadyHereAs(as),
        tickedAtFirst(bot)
          ? bot.new !== undefined && bot.new.chats > 0 && W.newChats(bot.new.chats)
          : bot.chats > 0
            ? W.checkMessages
            : unread === 0 && W.nothingNew,
        bot.unfinished && W.notComplete,
      ]
    : [
        anyBefore && W.isNew,
        countsWords({ chats: bot.chats, routines: bot.schedules, skills: bot.skills }),
      ];
  return [...parts, unread > 0 && W.cantBeRead(unread)].filter(Boolean).join(" · ");
}

/** The press: count new bots even when updating others. */
export function pressWords(chosen: readonly ImportBotPreview[]): string {
  const added = chosen.filter((bot) => !bot.before).length;
  if (added === chosen.length) return W.bring(added);
  return added === 0 ? W.bringNew : W.bringNewAnd(added);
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
  onChooseFolder: ((signal: AbortSignal) => Promise<string | null>) | undefined;
  /** The folder's path typed, on a machine's engine: the home found there, or null. */
  onTypeFolder: ((path: string, signal: AbortSignal) => Promise<string | null>) | undefined;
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
  // A look belongs to this visit to Sources. Opening a listed source can leave these
  // rows mounted while it refreshes, so end the look on the press as well as on leaving.
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => pending.current?.abort(), []);
  const begin = () => {
    pending.current?.abort();
    pending.current = new AbortController();
    return pending.current.signal;
  };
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
              onPress={() => {
                pending.current?.abort();
                setAsked(null);
                if (home.bots === null) onAgain();
                else onChoose(home);
              }}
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
                    const signal = begin();
                    void onTypeFolder(looked, signal).then((home) => {
                      if (signal.aborted) return;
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
                onClick={() => {
                  const signal = begin();
                  void onChooseFolder(signal).then((home) => {
                    if (!signal.aborted && home !== null) onFolderHome(home);
                  });
                }}
              >
                {W.chooseFolder}
              </button>
            )}
          </div>
        </div>
      )}
      <p className="other-fine bring-fine">{W.keys}</p>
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

/** What Check again may carry into a fresh preview on this engine. */
type Recovery = {
  engine: BringRun["on"];
  choices: Record<string, HeldAgent>;
  finished: Set<string>;
};

function recoveryOf(run: BringRun): Recovery {
  const choices: Record<string, HeldAgent> = {};
  for (const { source, agent, free, named, starts } of run.bots) {
    choices[source] = {
      agent,
      free: free ?? false,
      picked: true,
      ...(named !== undefined && { named }),
      ...(starts && { starts }),
    };
  }
  const finished = new Set<string>();
  for (const bot of run.result?.bots ?? []) {
    if (bot.botId !== null && !bot.unfinished) finished.add(bot.source);
  }
  return { engine: run.on, choices, finished };
}

/**
 * Panels 3 and 9: the bots to bring, their counts, and what each runs on. The press counts
 * every ticked bot, and waits, saying what for, until each has an agent that can run it.
 */
function Choose({
  home,
  recovery,
  agents: found,
  bots,
  where,
  kept,
  only,
  runAsks,
  onUpdates,
  onBack,
  onClose,
  onSetUp,
  onBring,
}: {
  home: FoundHome & { bots: ImportBotPreview[] };
  recovery: Recovery | undefined;
  agents: readonly EngineAgent[];
  /** The bots here: one a source was brought over to before is drawn as itself. */
  bots: readonly Bot[];
  where: string;
  /** What was chosen in this home before Back or Set up. */
  kept: HomeChoices | undefined;
  /** The one bot to tick, where the person chooses again for it alone. */
  only: string | undefined;
  /** Only a retry starts with the run's choice. */
  runAsks: AskChoice | undefined;
  onUpdates: (() => void) | undefined;
  onBack: (choices: HomeChoices) => void;
  onClose: () => void;
  onSetUp: ((agent: EngineAgentKind | null, choices: HomeChoices) => void) | undefined;
  onBring: (bots: BringRun["bots"], choice: AskChoice, selection: HomeChoices) => void;
}) {
  // The shell draws the sheet again on each state, as `found` comes from it.
  const state = useBridgeIfAny()?.getState() ?? null;
  const connection = state?.connection;
  const agents: readonly StartRow[] = state === null ? found : startRows(found, state);
  // The engine checks the original note. Only the displayed price follows the latest look.
  const priceNote = (model: string | null, note: string) => {
    const listed = state?.accounts.models.find(
      (each) => each.provider === "opencode" && each.id === model,
    );
    return listed?.price === "unknown" ? W.priceUnknown(note) : note;
  };
  // A retry has its own selection. On a fresh visit remember what this device left out.
  const [leftOut] = useState(() => leftOutOn(connection?.gatewayId));
  const startsTicked = (bot: ImportBotPreview) =>
    tickedAtFirst(bot) &&
    (recovery
      ? Object.hasOwn(recovery.choices, bot.source) && !recovery.finished.has(bot.source)
      : !leftOut.has(bot.source));
  const [asks, setAsks] = useState(kept?.asks ?? runAsks);
  const [ticked, setTicked] = useState(() => {
    // The new preview can narrow the last press, never widen it.
    const wanted = home.bots.filter((bot) => {
      if (only !== undefined) return bot.source === only;
      if (!kept) return startsTicked(bot);
      const was = kept.bots.get(bot.source);
      if (!was?.ticked || bot.before !== was.before) return false;
      return !was.unfinished || bot.unfinished === true;
    });
    return new Set(wanted.map((bot) => bot.source));
  });
  // What each bot runs on, given once: a later look at the agents never moves a bot to another.
  // Null means a previous choice lapsed. Neither a default nor a later refresh can restore it.
  const priorChoices = recovery?.choices ?? kept?.choices;
  const [held, setHeld] = useState<Record<string, HeldAgent | null>>(() => {
    if (!kept) return priorChoices ?? {};
    const choices: Record<string, HeldAgent | null> = {};
    for (const { source, before } of home.bots) {
      const was = kept.bots.get(source);
      if (!was) continue;
      // An update uses the existing bot's agent. A new bot must choose its own.
      if (before !== was.before) choices[source] = null;
      else if (Object.hasOwn(kept.choices, source)) choices[source] = kept.choices[source]!;
    }
    return choices;
  });
  const reviewing = (source: string) =>
    priorChoices !== undefined && Object.hasOwn(priorChoices, source);
  const given = home.bots.flatMap<readonly [string, HeldAgent | null]>((bot) => {
    const prior = held[bot.source];
    if (prior && reviewing(bot.source)) {
      // A saved agent may now decide for itself. Require a fresh choice before it can run.
      const lostAsk =
        kept?.bots.get(bot.source)?.asked &&
        prior === kept.choices[bot.source] &&
        decidesItself(agents, prior.agent);
      if (lostAsk || standingOf(prior, agents, true) === null) return [[bot.source, null] as const];
    }
    const start = prior
      ? namedSince(prior, agents)
      : prior === undefined
        ? startsOn(bot.model, agents)
        : null;
    return start === null ? [] : [[bot.source, start] as const];
  });
  if (given.length > 0) setHeld({ ...held, ...Object.fromEntries(given) });
  // A refresh or recovery can leave a box empty without the person ever clearing it.
  const cleared = useRef(new Set(kept?.cleared));
  const selection = (): HomeChoices => ({
    cleared: home.bots
      .filter(({ source }) => cleared.current.has(source) && !ticked.has(source))
      .map(({ source }) => source),
    bots: new Map(
      home.bots.map(({ source, before, unfinished }) => [
        source,
        {
          ticked: ticked.has(source),
          before,
          unfinished: unfinished === true,
          asked: asks?.value === "ask" && !decidesItself(agents, held[source]?.agent),
        },
      ]),
    ),
    choices: held,
    asks,
  });
  const choices = agentChoices(agents);
  const standing = (bot: ImportBotPreview) =>
    keepsOn(bot, state)
      ? "ready"
      : standingOf(held[bot.source] ?? undefined, agents, reviewing(bot.source));
  const anyBefore = home.bots.some((bot) => bot.before);
  const chosen = home.bots.filter((bot) => ticked.has(bot.source));
  // The ones that still start on an agent: a bot already here keeps its own, and asks for nothing.
  const starting = chosen.filter((bot) => keepsOn(bot, state) === undefined);
  const without = chosen.filter((bot) => standing(bot) === null);
  const looking = chosen.some((bot) => standing(bot) === "looking");
  // Free models are told of before a bot is put on them, and while one is; a named one as soon as
  // it can be chosen.
  const placed = starting.flatMap((bot) =>
    standing(bot) === null ? [] : (held[bot.source] ?? []),
  );
  const free = [
    ...placed,
    ...choices.filter((each) => without.length > 0 || (starting.length > 0 && each.named)),
  ].find((each) => each.free);
  // A paid one is named while a bot is on it, and in the list before.
  const paid = placed.find((each) => !each.free && each.named !== undefined);
  const off = without.length > 0 ? agents.find((each) => each.turnOn) : undefined;
  const near = without.length > 0 && choices.length === 0 ? nearlyReady(found) : null;
  const nearName = near === null ? undefined : AGENT_FACTS[near.agent].name;
  const next =
    without.length === 0
      ? looking
        ? FIRST_RUN_WORDS.looking(where)
        : null
      : choices.length > 0
        ? W.chooseFor(without.map((bot) => bot.name))
        : nearName === undefined
          ? off === undefined
            ? W.noAgent(where)
            : W.freeStartNext
          : near?.freeModels === "offered"
            ? W.freeModelsOff(nearName, where)
            : W.signedOut(nearName, where);
  const asking = askingOf(
    chosen.flatMap((bot) => {
      const agent = bot.before || standing(bot) === null ? undefined : held[bot.source]?.agent;
      return agent === undefined ? [] : { bot, agent };
    }),
    state,
    asks,
    where,
  );
  const toggle = (source: string) => {
    if (ticked.has(source)) cleared.current.add(source);
    else cleared.current.delete(source);
    setTicked((was) => {
      const next = new Set(was);
      if (!next.delete(source)) next.add(source);
      return next;
    });
  };
  return (
    <>
      <Head title={W.from(home.product)} onBack={() => onBack(selection())} onClose={onClose} />
      {without.some((bot) => held[bot.source] === null) && (
        <p className="other-fine bring-fine" role="status">
          {W.agentLost}
        </p>
      )}
      {home.routineWarning && (
        <p className="other-fine bring-fine">{W.routineWarning(home.routineWarning, "choose")}</p>
      )}
      <p className="bring-colhead">{W.runsOn}</p>
      <ul className="fr-card">
        {home.bots.map((bot) => {
          const on = ticked.has(bot.source);
          const limits = hasLimits(bot) ? bot.limits : undefined;
          const describedBy = [
            bot.namesakeLabel && `${bot.source}-separate`,
            limits && `${bot.source}-limits`,
            limits && "bring-limits-stay",
          ]
            .filter(Boolean)
            .join(" ");
          const mine = held[bot.source];
          const stands = standing(bot);
          const keeps = keepsOn(bot, state);
          const agent = keeps ?? (stands === null ? null : (mine?.agent ?? null));
          // Its agent stays in the list while a look says nothing of it.
          const listed =
            mine != null &&
            stands === "looking" &&
            !choices.some((each) => each.agent === mine.agent)
              ? [mine, ...choices]
              : choices;
          // Recovery also marks a sole provider as picked. Once confirmed, only a free
          // model still needs its choice and notice shown together.
          const picks =
            keeps === undefined &&
            (agent === null
              ? stands === null && listed.length > 0
              : listed.length > 1 ||
                (mine?.picked === true && (mine.free || stands === "looking")));
          return (
            <li
              key={bot.source}
              className="bring-row"
              data-off={on ? undefined : ""}
              data-testid="bring-bot"
            >
              {/* The row is the checkbox's label, so a press anywhere on it toggles; the checkbox
                  keeps its own name, and a press on the choice inside it, or in that choice's
                  menu, stays there. */}
              <label className="fr-row bring-toggle">
                <input
                  type="checkbox"
                  className="bring-tick"
                  checked={on}
                  aria-label={bot.name}
                  aria-describedby={describedBy || undefined}
                  onChange={() => toggle(bot.source)}
                />
                <Face listed={bot} bot={bots.find((each) => each.id === bot.botId)} />
                <span className="fr-grow">
                  <span className="fr-name">{bot.name}</span>
                  <span className="fr-line">
                    {chooseLine(
                      bot,
                      anyBefore || (kept !== undefined && !kept.bots.has(bot.source)),
                      hereAs(bot, bots),
                    )}
                  </span>
                </span>
                {on && picks ? (
                  <span className="bring-pick" onClick={(event) => event.preventDefault()}>
                    <Select
                      label={`${W.runsOn}, ${bot.name}`}
                      labelShown={false}
                      value={agent ?? ""}
                      none={W.choose}
                      {...(listed.some((each) => each.free) && free !== undefined
                        ? { describedBy: "bring-free-models" }
                        : {})}
                      choices={listed.map((each) => ({
                        value: each.agent,
                        label: AGENT_FACTS[each.agent].name,
                        ...(each.named !== undefined
                          ? {
                              note: W.startsOn(
                                each.named,
                                each.starts?.note && priceNote(each.starts.model, each.starts.note),
                              ),
                            }
                          : each.free
                            ? { note: W.freeModels }
                            : {}),
                      }))}
                      onChoose={(kind) => {
                        const choice = listed.find((each) => each.agent === kind)!;
                        setHeld({ ...held, [bot.source]: { ...choice, picked: true } });
                      }}
                    />
                  </span>
                ) : on ? (
                  <span className="bring-word">
                    {agent !== null
                      ? AGENT_FACTS[agent].name
                      : stands === "looking"
                        ? W.lookingAgain
                        : off === undefined
                          ? NOT_SET_UP
                          : W.freeOff}
                  </span>
                ) : null}
                {bot.namesakeLabel && (
                  <span
                    id={`${bot.source}-separate`}
                    className="fr-line bring-separate"
                    data-testid="bring-separate"
                  >
                    {W.willBeSeparate(bot.name, bot.namesakeLabel)}
                  </span>
                )}
                {limits && (
                  <span id={`${bot.source}-limits`} className="fr-line bring-separate">
                    {limitsLine(bot.name, limits)}
                  </span>
                )}
              </label>
            </li>
          );
        })}
      </ul>
      {home.bots.some(hasLimits) && (
        <p className="other-fine bring-fine" id="bring-limits-stay">
          {W.limitsStay}
        </p>
      )}
      <BringAsks asking={asking} onAsks={(value) => setAsks(choiceOf(value, chosen))} />
      {asking.tooOld && onUpdates && featureUpdate("import", where, onUpdates).button}
      {anyBefore ? (
        <p className="other-fine bring-fine">{W.keptHere}</p>
      ) : (
        <>
          <p className="other-fine bring-fine">
            {W.footnote(home.product, home.routineWarning === "unchecked")}
            <InfoTip id="bring-footnote-more" about={W.title} />
          </p>
          <InfoCard id="bring-footnote-more">{W.footnoteMore(where)}</InfoCard>
        </>
      )}
      {free && (
        <p
          id="bring-free-models"
          className="other-fine bring-fine bring-say"
          role="status"
          data-testid="bring-free-models"
        >
          {free.named !== undefined && free.starts?.note !== undefined
            ? `${W.startsLine(free.named, priceNote(free.starts.model, free.starts.note))} ${W.startsRisk}`
            : W.freeModelsRisk(AGENT_FACTS[free.agent].name)}
        </p>
      )}
      {paid?.named !== undefined && (
        <p className="other-fine bring-fine bring-say" role="status" data-testid="bring-starts-on">
          {W.startsPaid(paid.named, paid.starts?.model ?? "")}
        </p>
      )}
      {off?.named !== undefined && off.starts?.note !== undefined && connection && (
        <div className="bring-free-off" data-testid="bring-free-off">
          <p className="other-fine bring-fine bring-say">
            {W.startsLine(off.named, priceNote(off.starts.model, off.starts.note))}{" "}
            {W.freeStartOff(where)}
          </p>
          <EnableFreeModels
            key={connectionKey(connection)}
            connection={connection}
            owner={connection.canManage && runsComputer(connection)}
            disabled={connection.status !== "connected"}
          />
        </div>
      )}
      {asking.free !== null && (
        <p className="other-fine bring-fine bring-say" data-testid="bring-works-free">
          {asking.free}
        </p>
      )}
      {next !== null && (
        <p className="other-fine bring-fine bring-say" role="status" data-testid="bring-next-step">
          {next}
        </p>
      )}
      <div className="bring-foot">
        {without.length > 0 && choices.length === 0 && onSetUp && (
          <button
            type="button"
            className="button"
            aria-label={nearName && `${FIRST_RUN_WORDS.setUp} ${nearName}`}
            onClick={() => onSetUp(near?.agent ?? null, selection())}
          >
            {FIRST_RUN_WORDS.setUp}
          </button>
        )}
        <span className="fr-sp" />
        <button
          type="button"
          className="button"
          data-variant="primary"
          disabled={chosen.length === 0 || next !== null || asking.waits}
          onClick={() =>
            // Each with what its agent starts a bot on as this sheet shows it.
            onBring(
              chosen.map((bot) => {
                const keeps = keepsOn(bot, state);
                if (keeps !== undefined) return { ...bot, agent: keeps };
                const { agent } = held[bot.source]!;
                const choice = choices.find((each) => each.agent === agent)!;
                const permissions = decidesItself(agents, agent) ? "full" : asking.asks;
                return {
                  ...{ ...bot, ...choice },
                  ...(choice.starts && { starts: { ...choice.starts, permissions } }),
                };
              }),
              choiceOf(asking.asks, chosen),
              selection(),
            )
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
  const line = countsWords(
    {
      chats: came.chats ?? 0,
      ...(bot.before && { newMessages: came.messages ?? 0 }),
      routines: came.schedules ?? 0,
      skills: came.skills ?? 0,
    },
    paused,
  );
  if (line !== "" || !bot.before || result.unfinished) return line;
  if (Object.values(came).some((n) => n > 0)) return W.updated;
  // What stayed behind may be new: only the engine having read it all says that nothing is.
  if (leftGroups(result.left, run.product).total !== 0) return W.noneNewCame;
  return bot.chats > 0 && !tickedAtFirst(bot) ? W.newMessages(0) : W.noneNew;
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
  const left = leftOf(counted);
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
  onTryAgain,
  onLeft,
  onUndo,
  onFinish,
  onDone,
}: {
  run: BringRun;
  bots: readonly Bot[];
  onOpen: (botId: string) => void;
  /** Chooses again for one bot that wasn't made, or came without a file, alone. */
  onTryAgain: (source: string) => void;
  onLeft: () => void;
  onUndo: () => void;
  /** Brings what a run that ended partway didn't, or looks at its source again. */
  onFinish: () => void;
  onDone: () => void;
}) {
  // An Undo that stopped or runs: the bots it removed are gone from the list, one it isn't sure of
  // is said by its name alone, and only a bot the bot list still has is shown, counted or opened.
  const { ids, unsure, rows: here, counted, left } = shown(run, bots);
  const { total } = leftGroups(left, run.product, run.result?.routineWarning);
  const refused = counted.flatMap(({ source, refused }) =>
    refused === undefined ? [] : [{ source, said: refused }],
  );
  const paused = counted.some((bot) => (bot.came.schedules ?? 0) > 0 && (bot.paused ?? 0) > 0);
  const canUndo = run.bots.some((bot) => !bot.before && ids.has(bot.source)) || addedChats(run) > 0;
  // Ended partway, with no Undo pressed: every chosen bot is said, one that isn't here too.
  const partway = endedPartway(run) && !run.undoing && !owesUndo(run);
  const finishes = partway && unfinishedOf(run) !== null;
  // So is one a finished run says nothing of: its source no longer had it.
  const missing = (bot: ImportBotPreview) => {
    if (run.result === undefined || run.undoing || owesUndo(run)) return null;
    const end = endingOf(run, bot.source);
    if (end !== "not-brought" && end !== "unknown") return null;
    if (end === "unknown") return W.notConfirmed(bot.before);
    return bot.before ? W.notUpdated : W.notBrought;
  };
  const rows = run.bots.filter((bot) => here.includes(bot) || missing(bot) !== null);
  return (
    <>
      {ids.size === 0 && !partway && (
        <p className="bring-lede">
          {run.refused ? startRefusedLine(run.refused) : W.noneCame(total)}
        </p>
      )}
      {(rows.length > 0 || total > 0 || refused.length > 0) && (
        <ul className="fr-card">
          {refused.map(({ source, said }) => {
            const bot = run.bots.find((each) => each.source === source)!;
            return (
              <li key={source} className="fr-row bring-row" data-testid="bring-refused">
                <Face listed={bot} landed />
                <div className="fr-grow">
                  <p className="fr-name">{bot.name}</p>
                  <p className="fr-line">{W.notMade(said)}</p>
                </div>
                {!owesUndo(run) && (
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    aria-label={`${W.tryAgain}, ${bot.name}`}
                    onClick={() => onTryAgain(source)}
                  >
                    {W.tryAgain}
                  </button>
                )}
              </li>
            );
          })}
          {rows.map((bot) => {
            const botId = ids.get(bot.source);
            const own = bots.find((each) => each.id === (botId ?? bot.botId));
            const separate = own && hasNamesake(own, own.name, bots) && (
              <p className="fr-line" data-testid="bring-separate">
                {W.isSeparate(own.name, own.theme)}
              </p>
            );
            if (botId === undefined)
              return (
                <li
                  key={bot.source}
                  className="fr-row bring-row"
                  data-next=""
                  data-testid="bring-missing"
                >
                  <Face listed={bot} bot={own} />
                  <div className="fr-grow">
                    <p className="fr-name">{bot.name}</p>
                    <p className="fr-line">{missing(bot)}</p>
                    {own?.theme && separate}
                  </div>
                </li>
              );
            const unconfirmed = unsure.includes(bot.source);
            const openable = !unconfirmed;
            const result = counted.find((each) => each.source === bot.source);
            const unread = result === undefined || run.undoing ? 0 : notReadOf(result.left);
            return (
              <li
                key={bot.source}
                className="fr-row bring-row"
                data-not-read={unread > 0 && !owesUndo(run) ? "" : undefined}
                data-testid="bring-here"
              >
                <Face listed={bot} bot={own} landed />
                <div className="fr-grow">
                  <p className="fr-name">{bot.name}</p>
                  <p className="fr-line">
                    {unconfirmed
                      ? bot.before
                        ? W.chatRemovalUnconfirmed
                        : W.removalUnconfirmed
                      : partway && endingOf(run, bot.source) === "incomplete"
                        ? W.incomplete(cameLine(run, bot.source, bot))
                        : cameLine(run, bot.source, bot)}
                  </p>
                  {!unconfirmed && separate}
                  {unread > 0 && !owesUndo(run) && <p className="fr-line">{W.notRead(unread)}</p>}
                </div>
                {unread > 0 && !owesUndo(run) && (
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    aria-label={`${W.tryAgain}, ${bot.name}`}
                    onClick={() => onTryAgain(bot.source)}
                  >
                    {W.tryAgain}
                  </button>
                )}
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
      {run.result?.routineWarning && (
        <p className="other-fine bring-fine">
          {W.routineWarning(run.result.routineWarning, "result")}
        </p>
      )}
      {paused && <p className="other-fine bring-fine">{W.pausedNote(run.product)}</p>}
      {partway && (
        <p className="other-fine bring-fine" data-testid="bring-finish">
          {finishes ? W.finishRest : W.finishFrom(run.product)}
        </p>
      )}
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
        <button
          type="button"
          className="button"
          {...(partway ? {} : { "data-variant": "primary" })}
          onClick={onDone}
        >
          {W.done}
        </button>
        {partway && (
          <button type="button" className="button" data-variant="primary" onClick={onFinish}>
            {finishes ? W.finish : W.checkAgain}
          </button>
        )}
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
  const { left, items, counted } = shown(run, bots);
  const names = (has: (code: string) => boolean) =>
    counted
      .filter((each) => Object.keys(each.left).some(has))
      .map((each) => run.bots.find((bot) => bot.source === each.source)?.name)
      .join(", ");
  return (
    <>
      <ul className="fr-card">
        {leftGroups(left, run.product, run.result?.routineWarning).groups.map((group) => (
          <li key={group.title} className="fr-row bring-row" data-testid="bring-left">
            <div className="fr-grow">
              <p className="fr-name">{group.title}</p>
              {"names" in group && <p className="fr-line">{names(group.has)}</p>}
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
  const { groups, total } = leftGroups(left, run.product, run.result?.routineWarning);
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
                    {several && !("names" in group) && (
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
  /** `only`: the one bot ticked, chosen for again, once a new look gives another home than `was`. */
  | { at: "choose"; home: string; only?: string; was?: FoundHome | undefined }
  /** `home` is read again, and its bots are chosen from once that gives another `was`. */
  | {
      at: "again";
      home: string;
      was: FoundHome | undefined;
      recovery: Recovery;
    }
  | { at: "left" }
  | { at: "items" };

/** What the person left on a home's page. A fresh preview supplies all the bot details. */
type HomeChoices = {
  cleared?: readonly string[];
  bots: ReadonlyMap<
    string,
    { ticked: boolean; before: boolean; unfinished: boolean; asked: boolean }
  >;
  asks: AskChoice | undefined;
  choices: Record<string, HeldAgent | null>;
};

/** The sheet closes for Set up. Take the other sources with it, too. */
export type Toggled = {
  home: string;
  selection: HomeChoices | undefined;
  previous: Record<string, HomeChoices>;
};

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
  toggled = null,
  onSetUp,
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
  onChooseFolder?: ((signal: AbortSignal) => Promise<string | null>) | undefined;
  /** On a machine's engine instead: the home in the folder at the typed path, as above. */
  onTypeFolder?: ((path: string, signal: AbortSignal) => Promise<string | null>) | undefined;
  /** What the last folder chosen brought instead of bots. */
  folderNote?: ChosenNote | null;
  /** The choices in a home when the person left for setup, kept for their return. */
  toggled?: Toggled | null;
  /** Opens what the bots run on, at an agent's row when one is named, where the person may. */
  onSetUp?: ((agent: EngineAgentKind | null, toggled: Toggled) => void) | undefined;
  /** Check for updates, where the app can. */
  onUpdates?: (() => void) | undefined;
  onOpen: (botId: string) => void;
  onClose: () => void;
}) {
  const [view, setView] = useState<View>(initial);
  // What Undo removed, said under the sources' title until the sheet closes.
  const [removed, setRemoved] = useState(initial.at === "sources" ? initial.removed : undefined);
  const [asking, setAsking] = useState<BringRun | null>(null);
  const { run } = over;
  const bridge = useBridgeIfAny();
  const [runAsks, setRunAsks] = useState(() => asksOf(run));
  const connection = bridge?.getState().connection;
  const keyOf = (home: string) => JSON.stringify([connection?.gatewayId, connection?.target, home]);
  const [selections, setSelections] = useState<Record<string, HomeChoices>>(() => ({
    ...toggled?.previous,
    ...(toggled?.selection && { [keyOf(toggled.home)]: toggled.selection }),
  }));
  const recovery = view.at === "again" ? view.recovery : undefined;
  const sameEngine = () =>
    recovery?.engine == null || recovery.engine === bridge?.getState().connection.gatewayId;
  const from = view.at === "choose" || view.at === "again" ? view : undefined;
  const named = from && found.homes.find((home) => home.id === from.home);
  // A failed refresh keeps the same home object. Never open its old list of bots.
  const waits =
    (view.at === "again" || (view.at === "choose" && "was" in view)) &&
    (found.status === "looking" || named === view.was || !sameEngine());
  const choosing = waits ? undefined : named;
  const showHome = (home: string) => {
    if (waits && home === from?.home && sameEngine()) onAgain();
    else setView({ at: "choose", home });
  };
  // A run under way, or ended and not closed, is what the sheet shows.
  const ended = run !== null && runEnded(run);
  const landed = run === null ? 0 : botIds(run).size;
  let title: string | undefined;
  let body: ReactNode;
  let confirmation: ReactNode;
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
    // None came only when the result says so of each: an older engine may have lost count.
    const none = landed === 0 && !run.bots.some((bot) => endingOf(run, bot.source) === "unknown");
    title = run.undoing
      ? W.undoing
      : undoStopped(run)
        ? W.undoStoppedTitle
        : endedPartway(run) && !none
          ? W.stoppedPartway
          : W.areHere(landed);
    const ids = botIds(run);
    // Another window may have brought a bot over after this window's preview.
    const created = new Set(run.result?.bots.flatMap((bot) => (bot.made ? [bot.source] : [])));
    const made = run.bots.filter((bot) => created.has(bot.source) && ids.has(bot.source));
    // A retry never sends a removal again if it went or its answer was lost. Only name
    // the bots this press can still remove, even if the bot list hasn't caught up yet.
    const sent = new Set([...(run.went ?? []), ...(run.unsure ?? [])]);
    const pending = made.filter((bot) => !sent.has(bot.source));
    const chats = addedChats(run);
    const undo = () => {
      // Back to the sources only when every removal is settled.
      void over.undo(run).then((done) => {
        if (done === false) return;
        over.clear();
        const { kept, changed } = done;
        setRemoved(W.removed(made.length, chats - kept - changed, kept, changed, run.product));
        setView({ at: "sources" });
        onAgain();
      });
    };
    if (asking === run && pending.length > 0) {
      const names = pending.map(({ source, name, namesakeLabel }) => {
        const own = bots.find((bot) => bot.id === ids.get(source));
        const label = own ? hasNamesake(own, own.name, bots) && own.theme : namesakeLabel;
        const shown = own?.name ?? name;
        return label ? `${shown} · ${label}` : shown;
      });
      const alsoChats = run.result?.bots.some((bot) => bot.added && !sent.has(bot.source));
      // Bringing a bot over again needs the original. A later look may no longer list it.
      const home = found.homes.find((each) => each.id === run.home);
      const originals = new Set(home?.bots?.map((bot) => bot.source));
      const again = !found.failed && pending.every((bot) => originals.has(bot.source));
      const going = new Set(pending.map((bot) => ids.get(bot.source)));
      const stay = bots.filter(({ id }) => run.earlier?.includes(id) && !going.has(id)).length;
      const warning = W.undoWarning(names.length, run.product, again, alsoChats === true, stay);
      confirmation = (
        <Confirm
          title={W.undoTitle(names)}
          text={
            <span className="bring-undo-line">
              {names.length === 1 ? warning : names.join(", ")}
            </span>
          }
          {...(names.length > 1 && { details: warning })}
          cancel={W.keep}
          action={W.remove}
          onCancel={() => setAsking(null)}
          onAction={(event) => {
            if (event.detail > 1) return;
            setAsking(null);
            undo();
          }}
        />
      );
    }
    body = (
      <Landed
        run={run}
        bots={bots}
        onOpen={(botId) => {
          // A bringing over that still owes an Undo's outcome is kept, to be shown again.
          if (!owesUndo(run)) over.clear();
          onOpen(botId);
        }}
        onTryAgain={(source) => {
          // The others are here: only this one is ticked, to be chosen for anew and brought over.
          const was = found.homes.find((home) => home.id === run.home);
          setView({ at: "choose", home: run.home, only: source, was });
          over.clear();
          onAgain();
        }}
        onLeft={() => setView({ at: "left" })}
        onUndo={() => (pending.length > 0 ? setAsking(run) : undo())}
        onFinish={() => {
          if (over.finish()) return;
          const { home } = run;
          over.clear();
          setView({
            at: "again",
            home,
            was: found.homes.find((each) => each.id === home),
            recovery: recoveryOf(run),
          });
          onAgain();
        }}
        onDone={() => {
          over.clear();
          onClose();
        }}
      />
    );
  } else if (choosing?.bots) {
    const on = connection && connectionKey(connection);
    const key = keyOf(choosing.id);
    const only = view.at === "choose" ? view.only : undefined;
    // Check again and Try again start from the run, never an earlier visit to this home.
    const kept = recovery || only !== undefined ? undefined : selections[key];
    const remember = (selection: HomeChoices) => {
      if (only === undefined) setSelections((was) => ({ ...was, [key]: selection }));
    };
    body = (
      <Choose
        key={key}
        home={{ ...choosing, bots: choosing.bots }}
        recovery={recovery}
        agents={agents}
        bots={bots}
        where={where}
        onUpdates={onUpdates}
        runAsks={recovery || only !== undefined ? runAsks : undefined}
        kept={kept}
        only={only}
        onBack={(selection) => {
          remember(selection);
          setView({ at: "sources" });
        }}
        onClose={onClose}
        onSetUp={
          onSetUp &&
          ((agent, selection) =>
            onSetUp(agent, {
              home: choosing.id,
              selection: only === undefined ? selection : undefined,
              previous: selections,
            }))
        }
        onBring={(chosen, choice, selection) => {
          if ((recovery || kept) && bridge) {
            const state = bridge.getState();
            const now = state.connection;
            if (connection?.gatewayId !== now.gatewayId || on !== connectionKey(now)) return;
            // A new agent list can arrive between the last draw and the press.
            const rows = startRows(state.engineAgents ?? [], state);
            if (
              chosen.some(
                (bot) =>
                  !keepsOn(bot, state) &&
                  ((bot.starts?.permissions === "ask" && decidesItself(rows, bot.agent)) ||
                    standingOf({ ...bot, free: bot.free ?? false }, rows, true) !== "ready"),
              )
            )
              return;
          }
          if (!sameEngine()) return;
          keepLeftOut(
            connection?.gatewayId,
            only === undefined ? (selection.cleared ?? []) : [],
            chosen.map((bot) => bot.source),
          );
          setRunAsks(choice);
          remember(selection);
          over.start(choosing.id, choosing.product, chosen, choosing.path);
        }}
      />
    );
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
        onChoose={(home) => {
          // A chosen folder has just been read. Listed sources must be checked on every opening.
          if (!waits || home.id !== from?.home || !sameEngine())
            setView({ at: "choose", home: home.id, was: home });
          onAgain();
        }}
        onAgain={onAgain}
        folderNote={folderNote}
        onChooseFolder={onChooseFolder}
        onTypeFolder={onTypeFolder}
        onFolderHome={showHome}
      />
    );
  }
  // Closed once it has ended, Undo is no longer offered.
  const close = () => {
    if (ended) over.clear();
    onClose();
  };
  return (
    <>
      <Dialog kind="confirm" labelledBy="bring-title" onClose={close} testId="bring-bots-over">
        <div className="b-confirm other-sheet bring-sheet">
          {title !== undefined && <Head title={title} onBack={back} onClose={close} />}
          {body}
        </div>
      </Dialog>
      {confirmation}
    </>
  );
}
