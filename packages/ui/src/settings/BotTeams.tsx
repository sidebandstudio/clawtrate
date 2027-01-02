// Settings' Bot teams page (#4322): the teams the engine keeps, one shown at a time, with who leads
// and what each bot does there; New team and Edit team, Remove team with its Undo, and the team's
// chat, a task of its lead. Describe a team and Ask a bot to change this team only open a chat with
// a sentence written: a bot proposes it there, on a card (`bots/TeamProposal.tsx`).
import {
  BOT_TEAM_GOAL_MAX_CHARS,
  BOT_TEAM_MAX_BOTS,
  BOT_TEAM_MIN_BOTS,
  BOT_TEAM_NAME_MAX_CHARS,
  BOT_TEAM_ROLE_MAX_CHARS,
  BOT_TEAM_WORDS,
  botTeamCountProblem,
  botTeamNameProblem,
  botMainConversationKey,
  botTeamRows,
  type Bot,
  type BotTeam,
  type BotTeamRow,
  type BotTeamSettings,
  type ProposedBotTeam,
  type Task,
  type TeamChat,
} from "@clawtrate/core";
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Menu } from "../Menu.tsx";
import { composing } from "../held-keys.ts";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateSelector, useClawtrateState } from "../bridge.tsx";
import { Confirm, Dialog } from "../bots/Dialog.tsx";
import { Select } from "../bots/parts.tsx";
import {
  BackIcon,
  CheckIcon,
  ChatIcon,
  ChatsIcon,
  CloseIcon,
  EditIcon,
  LockIcon,
  MessageIcon,
  MoreIcon,
  PlusIcon,
  SparkIcon,
  TryIcon,
} from "../icons.tsx";
import { DISCARD_WORDS, keepSheet, keptSheet, sheetKey } from "../kept-sheets.ts";
import { addLinkWords } from "../link-words.ts";
import { RailNoticeLine, useActionRunner } from "../RailActions.tsx";
import { requestBotSettings } from "../bots/settings-request.ts";
import { CloseSettings, CoveredBot, OpenNewBot } from "../settings-close.ts";
import { sameShown, screenStamp, shownStamp } from "../stamp.ts";
import { couldnt } from "../task-menu.ts";
import { useOpenTeamChat } from "../team-chat/useOpenTeamChat.ts";
import { startsChats } from "../whose.ts";
import homes from "../assets/team-homes.webp";
import outreach from "../assets/team-outreach.webp";
import release from "../assets/team-release.webp";
import { TEAM_ROUTE_NAME } from "../settings-meta.ts";
import { DESCRIBE_TEAM_WORDS, DescribeTeam } from "./DescribeTeam.tsx";
import { LeadPermission } from "./LeadPermission.tsx";
import { READY_TEAMS, readyPair, type ReadyTeam } from "./ready-teams.ts";
import {
  PageAction,
  SettingsCard,
  SettingsGroup,
  SettingsOpenRow,
  SettingsPage,
  SettingsRow,
} from "./parts.tsx";
import "./bot-teams.css";

/** The page's words; the ones the engine refuses with are `BOT_TEAM_WORDS`. */
export const TEAM_PAGE_WORDS = {
  none: "No bot teams",
  noneLine: "Choose two or more bots and give each a part of the job.",
  needsBots: "A team needs at least two bots.",
  makeNew: "Make a new bot first.",
  permissions:
    "Each bot keeps its own permissions. Joining a team shares no logins or private chats.",
  leadHint: "The lead coordinates the work and replies to you.",
  pick: `Choose ${BOT_TEAM_MIN_BOTS} to ${BOT_TEAM_MAX_BOTS} bots`,
  removed: "Bot team removed",
  /** Another team took its name meanwhile. */
  backAs: (name: string, now: string) => `${name} is back as ${now}.`,
  unsaved: "Your changes to this bot team haven't been saved.",
  // Left open, for the person to finish: nothing is sent.
  describe: "Set up a bot team to ",
  described: (goal: string) => `Set up a bot team: ${goal}`,
  change: (team: string) => `Change the bot team ${team} so that `,
  counted: (count: number, lead: string | null) =>
    `${count} ${count === 1 ? "bot" : "bots"} · ${lead === null ? "Needs a lead" : `${lead} leads`}`,
  messages: (lead: string) => `Each bot sends its replies to ${lead} only.`,
  messagesOpen: (lead: string) => `${lead} answers you, and everyone's answers stand in the chat.`,
  routes: { lead: "Through the lead", open: "Team chat" },
  chooseLeadRoute: (lead: string) => `${lead} answers you. The others' answers are one press away.`,
  chooseOpenRoute: (lead: string) =>
    `${lead} answers you, and everyone's answers stand in the chat. Uses more of your plans.`,
  openReads:
    "Any bot on the team may see messages here, including details from your accounts. Helpers may get only part of the chat.",
  chatStays: "The chat you have stays as it began.",
  startsNew: "Open chat starts a new one.",
  botRemoved: (name: string) => `${name} was removed.`,
  closed: (name: string, lead: string) => `${name} doesn't take messages from ${lead}.`,
  elsewhere: (name: string) =>
    `${name} works on another computer now, so this can't be handed over from here.`,
};

/** The picture a team's words call for: homes for property, a dusk for software, else the plane. */
const scenes: [RegExp, string][] = [
  [/real estate|comparable|propert(y|ies)|nearby sale|listing|realtor|homes/i, homes],
  [/release|shipping|deploy|quality assurance|software|dev team/i, release],
];
const sceneOf = (team: BotTeam) =>
  scenes.find(([words]) => words.test(`${team.name} ${team.goal ?? ""}`))?.[1] ?? outreach;

/** Opens a task of a bot, with `words` put in its message box after whatever is there. */
export type OpenTask = (botId: string, key: string, words?: string) => void;

/**
 * The bot a person asks for a bot team: the one whose chat was open last, else the one with the
 * newest chat, else the first. Only one that works on the engine's computer can propose a team.
 */
export function botToAsk(
  bots: readonly Bot[],
  tasksByBot: Readonly<Record<string, readonly Task[] | undefined>>,
  covered: string | null,
): Bot | undefined {
  const here = bots.filter((bot) => bot.worksOn === undefined);
  const last = (bot: Bot) =>
    Math.max(
      0,
      ...(tasksByBot[bot.id] ?? [])
        .filter((task) => !task.startedBy && !task.startedByBot && !task.routine)
        .map((task) => (task.activityAt === undefined ? task.updatedAt : task.activityAt) ?? 0),
    );
  return (
    here.find((bot) => bot.id === covered) ??
    here.reduce<Bot | undefined>(
      (best, bot) => (best === undefined || last(bot) > last(best) ? bot : best),
      undefined,
    )
  );
}

/** `keptAs`: what the sheet is kept under when something else closes it (`kept-sheets.ts`). */
type Sheet = { team: BotTeam | null; step: Step; keptAs: string };
type Step = "bots" | "roles";
/** The sheet as something else closed it, with changes that aren't saved. */
type LeftTeam = {
  /** The team they were made to: a save is held to it, also once the team changed since. */
  team: BotTeam | null;
  step: Step;
  name: string;
  goal: string;
  ready: (ReadyTeam & { before: string[] | null }) | null;
  // An empty string keeps an example the person cleared from coming back.
  example: string | null;
  roles: Record<string, string>;
  picked: string[];
  leadId: string | null;
  route: TeamChat["route"];
};
/** The team a sheet is about as it opens: the one its kept changes were made to, else `team`. */
export const teamToOpen = (keptAs: string, team: BotTeam | null): BotTeam | null =>
  keptSheet<LeftTeam>(keptAs)?.team ?? team;

/** No teams: one list, the same every time. */
const NO_TEAMS: readonly BotTeam[] = [];

/** Creating the empty task and handing it the draft are separate. A lost answer
 * can leave a task in the list, but its position never tells us which one it was. */
function useProposalChat(
  onOpenTask: OpenTask | null,
  team: BotTeam | null,
  describing: boolean,
  editing: boolean,
) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    setOpening(false);
    setError(null);
    return () => {
      const cancel = pending.current;
      pending.current = null;
      cancel?.();
    };
  }, [bridge, describing, editing, team?.id, onOpenTask]);

  const open = async (bot: Bot, words: string, onOpened?: () => void) => {
    if (!onOpenTask || pending.current || editing) return;
    const current = () => {
      const live = bridge.getState();
      const { connection } = live;
      const recipient = live.bots.find((each) => each.id === bot.id);
      return (
        live.botHomeId === state.botHomeId &&
        connection.deviceId === state.connection.deviceId &&
        sameShown(shownStamp(state.connection), shownStamp(connection)) &&
        connection.gatewayId !== null &&
        connection.status === "connected" &&
        !connection.saved &&
        connection.canManage &&
        connection.canOperate &&
        connection.botTeamProposals === true &&
        recipient !== undefined &&
        recipient.worksOn === undefined &&
        recipient.createdAt === bot.createdAt &&
        startsChats(connection, recipient) &&
        (!team ||
          live.botTeams?.some((each) => each.id === team.id && each.revision === team.revision))
      );
    };
    if (!current()) {
      setError(
        "The computer, bot or team changed. Check your choice before trying again. Nothing was sent.",
      );
      return;
    }
    // From here the chat is asked for, so it may be there however this ends.
    const look = `A new chat may be there already, so look in ${bot.name}'s chats before trying again.`;
    const changed = `The computer, bot or team changed. ${look}`;
    const unconfirmed = `Couldn't confirm a new chat with ${bot.name}. ${look}`;
    const unusable = `A new chat with ${bot.name} was made, but this request couldn't be put in it. Look in ${bot.name}'s chats before trying again.`;
    setOpening(true);
    setError(null);
    let wake: (() => void) | undefined;
    const stop = () => {
      unsubscribe();
      wake?.();
    };
    const unsubscribe = bridge.subscribe(() => {
      if (current()) {
        wake?.();
        return;
      }
      stop();
      pending.current = null;
      setOpening(false);
      setError(changed);
    });
    pending.current = stop;
    try {
      const { key } = await bridge.invoke({ type: "newTask", botId: bot.id, label: null });
      if (pending.current !== stop) return;
      if (!current() || !key || state.tasksByBot[bot.id]?.some((task) => task.key === key)) {
        setError(changed);
        return;
      }
      // A command result can beat the desktop's list. The next list can
      // also be past a deletion. Never use a linked stand-in as confirmation.
      const listed = () => bridge.getState().tasksByBot[bot.id]?.find((task) => task.key === key);
      if (!listed()) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2000);
          wake = () => {
            if (pending.current === stop && current() && !listed()) return;
            clearTimeout(timer);
            resolve();
          };
        });
        if (pending.current !== stop) return;
      }
      const task = listed();
      const record = bridge.getState().transcripts[key];
      // The list can still say empty after the transcript has caught a first message.
      const empty =
        record === undefined
          ? task?.noMessages
          : record.sessionKey === key &&
            record.status === "ready" &&
            !record.behind &&
            !record.hasMore &&
            record.items.length === 0 &&
            record.outbox.length === 0 &&
            record.runs.length === 0 &&
            !record.live;
      if (
        !current() ||
        !task ||
        task.botId !== bot.id ||
        task.cantWrite ||
        task.isMain ||
        task.teamChat ||
        task.routine ||
        task.startedBy ||
        task.startedByBot ||
        task.status !== "idle" ||
        !empty
      ) {
        // The answer named this chat, so it was made, though something else may be in it by now.
        setError(current() && task?.botId === bot.id ? unusable : unconfirmed);
        return;
      }
      onOpenTask(bot.id, key, words);
      onOpened?.();
    } catch {
      if (pending.current === stop) setError(unconfirmed);
    } finally {
      if (pending.current === stop) {
        stop();
        pending.current = null;
        setOpening(false);
      }
    }
  };
  return { opening, error, open };
}

export function BotTeamsSection({
  announce,
  openedAtRef,
  onOpenBot = null,
  onOpenTask,
}: {
  announce: (text: string) => void;
  /** What Settings was opened at: a team's id from its chat or proposal. */
  openedAtRef?: RefObject<string | null>;
  onOpenBot?: ((botId: string) => void) | null;
  onOpenTask: OpenTask | null;
}) {
  const bridge = useBridge();
  // Undefined until the engine has said which teams it keeps: nothing says there are none.
  const state = useClawtrateState();
  const { botTeams, bots, connection, tasksByBot } = state;
  const teams = botTeams ?? NO_TEAMS;
  const [chosen, setChosen] = useState(() => openedAtRef?.current ?? null);
  // Undo lives in a notice from an earlier render. Count choices even if they end on the same team.
  const choices = useRef(0);
  const choose = (id: string | null) => {
    choices.current++;
    setChosen(id);
  };
  useLayoutEffect(() => {
    if (openedAtRef) openedAtRef.current = null;
  }, [openedAtRef]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const openSheet = (of: BotTeam | null, step: Step) => {
    const engineId = connection.gatewayId ?? "";
    const keptAs = sheetKey(engineId, null, ...(of ? ["team", of.id] : ["new-team"]));
    setSheet({ team: teamToOpen(keptAs, of), step, keptAs });
  };
  // Too few bots for a team: New bot is offered instead of a form that can't be finished, unless
  // one was left with words in it.
  const tooFew = bots.length < BOT_TEAM_MIN_BOTS;
  const newTeamKept = keptSheet(sheetKey(connection.gatewayId ?? "", null, "new-team")) !== null;
  const openNewBot = useContext(OpenNewBot);
  const [describing, setDescribing] = useState(false);
  const [changing, setChanging] = useState(false);
  const notices = useActionRunner(announce);
  const team = (chosen === null ? teams[0] : teams.find((each) => each.id === chosen)) ?? null;
  // A create can return its id before the list includes it.
  const [beforeCreate, setBeforeCreate] = useState<BotTeam[] | null>(null);
  if (beforeCreate && (team || !chosen || beforeCreate !== botTeams)) setBeforeCreate(null);
  const { opening, cancelOpen, open } = useOpenTeamChat(state, team, onOpenTask);
  const busy = changing || opening;
  useLayoutEffect(() => cancelOpen, [cancelOpen, describing, sheet]);
  const rows = team === null ? [] : botTeamRows(team, bots);
  const lead = rows.find((row) => row.lead && row.bot !== null) ?? null;
  // A removed bot still counts while it's on the team, so the team can be changed without another.
  const canFinish =
    bots.length + rows.filter((row) => row.bot === null).length >= BOT_TEAM_MIN_BOTS ||
    (team !== null &&
      keptSheet(sheetKey(connection.gatewayId ?? "", null, "team", team.id)) !== null);

  const stamp = () => screenStamp(bridge, shownStamp(connection));
  /** The title, which stays while what was pressed may go: the keyboard goes there, and the page. */
  const toTitle = () => document.querySelector<HTMLElement>("#b-section-title")?.focus();

  const save = async (of: BotTeam | null, settings: BotTeamSettings) => {
    const at = await stamp();
    let savedId: string;
    try {
      if (of === null) {
        const { teamId, unavailable } = await bridge.invoke({
          type: "createBotTeam",
          team: settings,
          stamp: at,
        });
        savedId = teamId;
        setBeforeCreate(unavailable ? null : (bridge.getState().botTeams ?? null));
      } else {
        await bridge.invoke({
          type: "updateBotTeam",
          teamId: of.id,
          revision: of.revision,
          team: settings,
          stamp: at,
        });
        savedId = of.id;
      }
    } catch (failure) {
      // Refused, or its answer was lost: the team as it is now says whether this save was kept,
      // maybe by an earlier press, and else what changed since, which the next save goes over.
      const now = bridge.getState().botTeams ?? [];
      const kept = now.find((each) => (of === null || each.id === of.id) && keptAs(each, settings));
      if (kept === undefined) {
        const changed =
          of && now.find((each) => each.id === of.id && each.revision !== of.revision);
        if (changed) setSheet((open) => open && { ...open, team: changed });
        throw failure;
      }
      savedId = kept.id;
    }
    choose(savedId);
    setSheet(null);
    // This line sits above Open chat. Removing it on a timer moves the button under the pointer.
    notices.show({
      text: `${of === null ? "Created" : "Updated"} ${settings.name}`,
      tone: "info",
      stays: true,
      still: () =>
        bridge
          .getState()
          .botTeams?.some((each) => each.id === savedId && each.name === settings.name) === true,
    });
  };

  const once = async (what: string, action: () => Promise<void>) => {
    if (busy) return;
    setChanging(true);
    await notices.run(what, action);
    setChanging(false);
  };
  const remove = (gone: BotTeam) =>
    once("remove this team", async () => {
      await bridge.invoke({ type: "removeBotTeam", teamId: gone.id, stamp: await stamp() });
      setChosen((id) => (id === gone.id ? null : id));
      toTitle();
      notices.show({ text: TEAM_PAGE_WORDS.removed, tone: "info", action: undoOf(gone) });
    });
  const undoOf = (gone: BotTeam) => ({
    label: "Undo",
    undo: true,
    onSelect: () => void restore(gone),
  });
  const restore = async (gone: BotTeam) => {
    if (busy) return;
    const before = choices.current;
    setChanging(true);
    try {
      await bridge.invoke({ type: "restoreBotTeam", teamId: gone.id, stamp: await stamp() });
      if (choices.current === before) setChosen(gone.id);
      const now = bridge.getState().botTeams?.find((each) => each.id === gone.id)?.name;
      if (now !== undefined && now !== gone.name)
        notices.show({ text: TEAM_PAGE_WORDS.backAs(gone.name, now), tone: "info" });
    } catch (failure) {
      // It is kept for an hour, and only this notice brings it back: Undo stays to press again.
      const text = couldnt("put this team back", failure);
      notices.tell({ text, tone: "danger", stays: true, action: undoOf(gone) });
    } finally {
      setChanging(false);
    }
  };
  const openChat = (words?: string) => {
    if (busy || fresh.opening) return;
    void notices.run("open the chat", () => open(starts, words));
  };

  const { canManage, gatewayId } = connection;
  const makesBot = canManage ? openNewBot : null;
  const asked = botToAsk(bots, tasksByBot, useContext(CoveredBot));
  const proposals =
    canManage &&
    connection.canOperate &&
    connection.botTeamProposals === true &&
    onOpenBot !== null &&
    gatewayId !== null;
  const asks = proposals && asked !== undefined;
  useEffect(() => {
    if (!proposals) setDescribing(false);
  }, [proposals]);
  const fresh = useProposalChat(onOpenTask, describing ? null : team, describing, sheet !== null);
  const available = bots.filter((bot) => bot.worksOn === undefined && startsChats(connection, bot));
  const canCreate = onOpenTask !== null && connection.status === "connected" && !connection.saved;
  const changeBot = asked && available.find((bot) => bot.id === asked.id);
  /**
   * That bot's chat, with words to finish in a message box that holds nothing, or only such words
   * of this page, unchanged: they may name another team. A description the person gave goes after
   * what is there, another description too, so neither is lost; the same one goes in once. Nothing
   * is sent.
   */
  const ask = (botId: string, text: string, typed = false) => {
    const taskKey = botMainConversationKey(botId, tasksByBot[botId]);
    const over = [
      TEAM_PAGE_WORDS.describe,
      ...(botTeams ?? []).map(({ name }) => TEAM_PAGE_WORDS.change(name)),
    ];
    addLinkWords({
      gatewayId: gatewayId!,
      taskKey,
      text,
      ...(typed ? { once: true } : { onlyEmpty: true }),
      over,
    });
    onOpenBot!(botId);
  };
  const opens = onOpenTask !== null && connection.canOperate;
  const starts = opens && (!lead?.bot || startsChats(connection, lead.bot));
  /** The chat this team has: whoever may start none there still reads it. */
  const read = opens && lead?.bot ? (team?.chatKey ?? null) : null;
  const removeTeam = canManage && team !== null && (
    <button
      type="button"
      className="link-button sp-team-link"
      data-testid="remove-team"
      disabled={busy}
      onClick={() => void remove(team)}
    >
      Remove team
    </button>
  );
  const newBot = makesBot && (
    <button type="button" className="button" data-testid="teams-new-bot" onClick={() => makesBot()}>
      <PlusIcon />
      New bot
    </button>
  );
  return (
    <SettingsPage>
      {canManage && botTeams && (
        <PageAction>
          {asks && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              data-testid="describe-team"
              disabled={fresh.opening}
              onClick={() => setDescribing(true)}
            >
              <SparkIcon />
              {DESCRIBE_TEAM_WORDS.title}
            </button>
          )}
          {(!tooFew || newTeamKept) && (
            <button
              type="button"
              className="button"
              data-testid="new-team"
              onClick={() => openSheet(null, "bots")}
            >
              <PlusIcon />
              New team
            </button>
          )}
        </PageAction>
      )}
      <div className="sp-teams" data-testid="bot-teams">
        {notices.notice && notices.notice.still?.() !== false && (
          <RailNoticeLine notice={notices.notice} dismiss={notices.dismiss} onHold={notices.hold} />
        )}
        {team === null && chosen !== null && (
          <div className="sp-teams-none" role={beforeCreate ? undefined : "status"}>
            <h4>
              {botTeams && !beforeCreate ? "That team is unavailable." : "Waiting for the team…"}
            </h4>
            {teams.length > 0 && (
              <button type="button" className="button" onClick={() => choose(null)}>
                Show other teams
              </button>
            )}
          </div>
        )}
        {team === null && chosen === null && botTeams && (
          <div className="sp-teams-none">
            <span className="empty-mark">
              <ChatsIcon />
            </span>
            <h4>{TEAM_PAGE_WORDS.none}</h4>
            <p>
              {tooFew ? TEAM_PAGE_WORDS.needsBots : TEAM_PAGE_WORDS.noneLine}
              {tooFew && makesBot && ` ${TEAM_PAGE_WORDS.makeNew}`}
            </p>
            {tooFew && newBot}
          </div>
        )}
        {team !== null && (
          <>
            {teams.length > 1 && (
              <div className="sp-team-choice">
                <Select
                  label="Choose team"
                  labelShown={false}
                  value={team.id}
                  choices={teams.map((each) => ({ value: each.id, label: each.name }))}
                  onChoose={(id) => {
                    if (id !== team.id && notices.notice?.stays) notices.dismiss();
                    cancelOpen();
                    choose(id);
                  }}
                  onKeep={() => choose(team.id)}
                  testId="choose-team"
                />
                {removeTeam}
              </div>
            )}
            <section className="sp-team-banner" key={team.id} aria-labelledby="sp-team-name">
              <img
                src={sceneOf(team)}
                alt=""
                draggable={false}
                data-homes={sceneOf(team) === homes || undefined}
              />
              <div className="sp-team-intro">
                <h4 id="sp-team-name">{team.name}</h4>
                <p>
                  <span className="sp-team-faces" aria-hidden="true">
                    {rows.map((row) => row.bot && <Avatar key={row.botId} bot={row.bot} />)}
                  </span>
                  {TEAM_PAGE_WORDS.counted(
                    rows.filter((row) => row.bot !== null).length,
                    lead?.name ?? null,
                  )}
                </p>
                {lead !== null
                  ? (starts || read !== null) && (
                      <button
                        type="button"
                        className="button"
                        data-testid="open-team-chat"
                        disabled={busy || fresh.opening}
                        onClick={() => openChat()}
                      >
                        <ChatsIcon />
                        Open chat
                      </button>
                    )
                  : canManage &&
                    canFinish && (
                      <button
                        type="button"
                        className="button"
                        data-testid="choose-new-lead"
                        onClick={() =>
                          openSheet(
                            team,
                            botTeamCountProblem(team.members.length) === null ? "roles" : "bots",
                          )
                        }
                      >
                        {BOT_TEAM_WORDS.leadGone}
                      </button>
                    )}
              </div>
            </section>
            {tooFew && canManage && (
              <div className="sp-teams-few">
                <SettingsCard>
                  <SettingsRow
                    title={TEAM_PAGE_WORDS.needsBots}
                    line={makesBot && TEAM_PAGE_WORDS.makeNew}
                  >
                    {newBot}
                  </SettingsRow>
                </SettingsCard>
              </div>
            )}
            <SettingsGroup
              heading="How they work"
              action={
                canManage &&
                canFinish && (
                  <button
                    type="button"
                    className="link-button sp-team-link"
                    data-testid="edit-team"
                    onClick={() => openSheet(team, "bots")}
                  >
                    <EditIcon />
                    Edit team
                  </button>
                )
              }
            >
              {team.goal && <p className="sp-team-goal">{team.goal}</p>}
              <SettingsCard testId="team-roles">
                {rows.map((row) => (
                  <TeamBot
                    key={`${team.id}:${row.botId}`}
                    row={row}
                    lead={lead}
                    busy={busy}
                    onPause={
                      canManage &&
                      connection.botTeamPause &&
                      connection.status === "connected" &&
                      !connection.saved &&
                      !row.lead &&
                      (row.bot || row.paused)
                        ? () =>
                            void once(
                              row.paused ? "resume this bot" : "pause this bot",
                              async () => {
                                await bridge.invoke({
                                  type: "pauseBotTeamHelper",
                                  teamId: team.id,
                                  revision: team.revision,
                                  botId: row.botId,
                                  paused: !row.paused,
                                  stamp: await stamp(),
                                });
                              },
                            )
                        : null
                    }
                  />
                ))}
              </SettingsCard>
              {lead?.bot && (
                <LeadPermission
                  lead={lead.bot}
                  mates={rows.flatMap((row) => (row.lead ? [] : (row.bot ?? [])))}
                />
              )}
              {team.example !== null && (
                <SettingsCard testId="team-example">
                  <SettingsRow icon={<SparkIcon />} title="Example task" line={team.example}>
                    {starts && lead !== null && (
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        data-testid="try-in-chat"
                        disabled={busy || fresh.opening}
                        onClick={() => openChat(team.example!)}
                      >
                        <TryIcon />
                        Try in chat
                      </button>
                    )}
                  </SettingsRow>
                </SettingsCard>
              )}
            </SettingsGroup>
            {(lead !== null || asks) && (
              <SettingsGroup heading="Collaboration">
                <SettingsCard>
                  {lead !== null && (
                    <SettingsRow
                      icon={<MessageIcon />}
                      title="Messages"
                      line={
                        team.route === "open"
                          ? TEAM_PAGE_WORDS.messagesOpen(lead.name)
                          : TEAM_PAGE_WORDS.messages(lead.name)
                      }
                    >
                      {connection.botTeamOpen === true && (
                        <span>{TEAM_PAGE_WORDS.routes[team.route]}</span>
                      )}
                    </SettingsRow>
                  )}
                  {asks && (
                    <SettingsOpenRow
                      icon={<ChatIcon />}
                      title="Ask a bot to change this team"
                      line="Review a new goal, lead or role."
                      testId="ask-team-change"
                      off={fresh.opening}
                      onOpen={() => ask(asked.id, TEAM_PAGE_WORDS.change(team.name))}
                    />
                  )}
                  {asks && canCreate && changeBot && (
                    <SettingsOpenRow
                      icon={<ChatsIcon />}
                      title="Ask in a new chat"
                      line={
                        fresh.opening
                          ? "Opening a new chat…"
                          : `Draft a request to change this team with ${changeBot.name}. Nothing is sent.`
                      }
                      testId="ask-team-new-chat"
                      off={busy || fresh.opening}
                      onOpen={() => void fresh.open(changeBot, TEAM_PAGE_WORDS.change(team.name))}
                    />
                  )}
                </SettingsCard>
              </SettingsGroup>
            )}
            {!describing && fresh.error && (
              <p role="alert" className="sp-team-note">
                {fresh.error}
              </p>
            )}
            <p className="sp-team-note">
              <LockIcon />
              {TEAM_PAGE_WORDS.permissions}
            </p>
            {teams.length === 1 && removeTeam && <div className="sp-team-end">{removeTeam}</div>}
          </>
        )}
      </div>
      {describing && proposals && (
        <DescribeTeam
          key={JSON.stringify([gatewayId, connection.target, state.botHomeId])}
          keptAs={sheetKey(gatewayId ?? "", null, "describe-team")}
          bots={available}
          asked={asked?.id ?? ""}
          opening={fresh.opening}
          problem={fresh.error}
          google={state.connections?.accounts.some((each) => each.state === "connected") === true}
          onFresh={
            canCreate
              ? (bot, goal, onOpened) =>
                  void fresh.open(
                    bot,
                    goal === "" ? TEAM_PAGE_WORDS.describe : TEAM_PAGE_WORDS.described(goal),
                    onOpened,
                  )
              : null
          }
          onClose={() => setDescribing(false)}
          onAsk={(botId, goal) =>
            goal === ""
              ? ask(botId, TEAM_PAGE_WORDS.describe)
              : ask(botId, TEAM_PAGE_WORDS.described(goal), true)
          }
        />
      )}
      {sheet && (
        <BotTeamSheet
          {...sheet}
          teams={teams}
          bots={bots}
          onClose={() => setSheet(null)}
          onSave={(settings) => save(sheet.team, settings)}
        />
      )}
    </SettingsPage>
  );
}

/** Keep one button in the row so the keyboard stays there when Pause becomes Resume. */
function HelperActions({
  name,
  paused,
  busy,
  onChange,
}: {
  name: string;
  paused: boolean;
  busy: boolean;
  onChange: () => void;
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const more = `More for ${name}`;
  const close = (refocus: boolean) => {
    if (refocus) trigger?.focus();
    setTrigger(null);
  };
  // Another device can pause the bot while this menu is open.
  useLayoutEffect(() => {
    if (paused && trigger) {
      trigger.focus();
      setTrigger(null);
    }
  }, [paused, trigger]);
  const rect = trigger?.getBoundingClientRect();
  return (
    <>
      <button
        type="button"
        className={paused ? "button" : "icon-button"}
        data-size={paused ? "sm" : undefined}
        aria-label={paused ? `Resume ${name} in this team` : more}
        aria-disabled={busy || undefined}
        aria-haspopup={paused ? undefined : "menu"}
        aria-expanded={paused ? undefined : trigger !== null}
        onClick={({ currentTarget }) => {
          if (busy) return;
          if (paused) onChange();
          else setTrigger(trigger ? null : currentTarget);
        }}
      >
        {paused ? "Resume" : <MoreIcon />}
      </button>
      {trigger &&
        rect &&
        !paused &&
        createPortal(
          <Menu
            label={more}
            className="b-menu"
            trigger={trigger}
            fitWindow
            style={{ right: Math.max(8, innerWidth - rect.right), top: rect.bottom + 6 }}
            entries={[
              {
                kind: "item",
                label: "Pause",
                disabled: busy,
                onSelect: () => {
                  close(true);
                  onChange();
                },
              },
            ]}
            onClose={close}
          />,
          document.body,
        )}
    </>
  );
}

function TeamBot({
  row,
  lead,
  busy,
  onPause,
}: {
  row: BotTeamRow;
  lead: BotTeamRow | null;
  busy: boolean;
  onPause: (() => void) | null;
}) {
  const close = useContext(CloseSettings);
  const bridge = useBridge();
  const connection = useClawtrateSelector((state) => state.connection);
  const canOpen =
    row.unreachable === "closed" &&
    lead?.bot &&
    close &&
    connection.engine &&
    connection.status === "connected" &&
    connection.canManage &&
    !connection.onlyReads;
  const open = () => {
    const now = bridge.getState();
    if (
      !close ||
      !sameShown(connection, now.connection) ||
      !now.connection.canManage ||
      now.connection.status !== "connected" ||
      now.connection.onlyReads ||
      !now.bots.some((bot) => bot.id === row.botId && bot.createdAt === row.bot?.createdAt)
    )
      return;
    close();
    requestBotSettings(row.botId, "messages");
  };
  const control = onPause && (
    <HelperActions name={row.name} paused={row.paused === true} busy={busy} onChange={onPause} />
  );
  if (row.bot === null)
    return (
      <SettingsRow
        icon={<span className="sp-team-gone" />}
        title={<span className="sp-team-why">{TEAM_PAGE_WORDS.botRemoved(row.name)}</span>}
      >
        {control}
      </SettingsRow>
    );
  const why =
    lead === null || row.unreachable === undefined
      ? null
      : row.unreachable === "closed"
        ? TEAM_PAGE_WORDS.closed(row.name, lead.name)
        : TEAM_PAGE_WORDS.elsewhere(row.name);
  return (
    <SettingsRow
      icon={<Avatar bot={row.bot} />}
      title={
        <>
          {row.name}
          {row.lead && " "}
          {row.lead && <small className="sp-team-tag">Lead</small>}
          {row.paused && (
            <small className="sp-team-tag" role="status">
              {" "}
              Paused
            </small>
          )}
        </>
      }
      beside={
        canOpen && (
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-label={`Message permissions for ${row.name}`}
            onClick={open}
          >
            Message permissions
          </button>
        )
      }
      line={
        row.role || why ? (
          <>
            {row.role}
            {why && <span className="sp-team-why">{why}</span>}
          </>
        ) : (
          row.bot.theme
        )
      }
    >
      {control}
    </SettingsRow>
  );
}

/** How the team's bots talk: right under who leads. */
function RouteChoice({
  team,
  lead,
  route,
  onChoose,
}: {
  team: BotTeam | null;
  lead: string;
  route: TeamChat["route"];
  onChoose: (route: TeamChat["route"]) => void;
}) {
  const id = useId();
  // How each chat the team has now began: one made the other way stays as it is.
  const began = useClawtrateSelector((state) =>
    Object.values(state.tasksByBot)
      .flatMap((tasks) => tasks ?? [])
      .flatMap(({ teamChat }) => (teamChat && teamChat.teamId === team?.id ? teamChat.route : []))
      .join(),
  );
  const changed = team !== null && route !== team.route && began !== "";
  const choices = [
    ["lead", TEAM_PAGE_WORDS.chooseLeadRoute(lead)],
    ["open", TEAM_PAGE_WORDS.chooseOpenRoute(lead)],
  ] as const;
  return (
    <div
      className="sp-team-route"
      role="radiogroup"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-more`}
      data-testid="team-route"
    >
      <h3 id={`${id}-title`}>{TEAM_ROUTE_NAME}</h3>
      <div className="sp-card">
        {choices.map(([each, line]) => (
          <label key={each}>
            <input
              type="radio"
              name={`${id}-route`}
              value={each}
              checked={route === each}
              aria-labelledby={`${id}-${each}`}
              aria-describedby={`${id}-${each}-line`}
              onChange={() => onChoose(each)}
            />
            <i aria-hidden="true" />
            <span>
              <b id={`${id}-${each}`}>{TEAM_PAGE_WORDS.routes[each]}</b>
              <span id={`${id}-${each}-line`}>{line}</span>
            </span>
          </label>
        ))}
      </div>
      <div id={`${id}-more`} aria-live="polite">
        {route === "open" && <p>{TEAM_PAGE_WORDS.openReads}</p>}
        {changed && (
          <p data-quiet="">
            {TEAM_PAGE_WORDS.chatStays}
            {!began.split(",").includes(route) && ` ${TEAM_PAGE_WORDS.startsNew}`}
          </p>
        )}
      </div>
    </div>
  );
}

/** A role is one line: a new line typed or pasted becomes a space. */
const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ");

/** Whether the engine keeps the team as `settings` give it, as New team and Edit team send them. */
const keptAs = (
  team: BotTeam,
  { name, goal, example, leadBotId, route, members }: BotTeamSettings,
) =>
  team.name === name &&
  (team.goal ?? "") === goal &&
  (team.example ?? "") === example &&
  team.leadBotId === leadBotId &&
  team.route === route &&
  team.members.length === members.length &&
  team.members.every(
    ({ botId, role }, at) => botId === members[at]!.botId && role === members[at]!.role,
  );

/** What changed in a team since `was`, a line for each field, in the sheet's order and words. */
function changesOf(was: BotTeam, now: BotTeam, bots: readonly Bot[]): string[] {
  const rows = botTeamRows(now, bots);
  const ids = (team: BotTeam) =>
    team.members
      .map(({ botId }) => botId)
      .toSorted()
      .join();
  const lead = rows.find((row) => row.lead && row.bot !== null);
  return [
    now.name !== was.name && `Team name: ${now.name}`,
    now.goal !== was.goal && `Shared goal: ${now.goal ?? "none"}`,
    ids(now) !== ids(was) && `Bots: ${rows.map((row) => row.name).join(", ")}`,
    now.example !== was.example && `Example task: ${now.example ?? "none"}`,
    now.leadBotId !== was.leadBotId && `Lead bot: ${lead?.name ?? BOT_TEAM_WORDS.leadGone}`,
    now.route !== was.route && `${TEAM_ROUTE_NAME}: ${TEAM_PAGE_WORDS.routes[now.route]}`,
    ...rows.map((row) => {
      const before = was.members.find(({ botId }) => botId === row.botId);
      return (before?.role ?? "") !== row.role && `${row.name}: ${row.role || "none"}`;
    }),
  ].filter((line) => line !== false);
}

/** What a bot suggested a team be, for `BotTeamSheet` to review. */
export type SuggestedTeam = {
  team: ProposedBotTeam;
  /** Whose suggestion it is, in words, and the bot. */
  by: string;
  bot: Bot | undefined;
  /** That the team it changes was removed, in words: nothing can be saved. */
  gone: string | null;
};

/**
 * New team and Edit team: the name, goal and bots, then who leads and what each does. With
 * `suggested` it is Review team instead: all of a bot's suggestion on one page, filled in, with the
 * first page behind its Edit members.
 */
export function BotTeamSheet({
  team,
  suggested,
  step: first,
  keptAs,
  teams,
  bots,
  onClose,
  onSave,
}: Sheet & {
  suggested?: SuggestedTeam;
  teams: readonly BotTeam[];
  bots: readonly Bot[];
  onClose: () => void;
  onSave: (settings: BotTeamSettings) => Promise<void>;
}) {
  const id = useId();
  const review = suggested !== undefined;
  const start = suggested?.team ?? team;
  const [left] = useState(() => keptSheet<LeftTeam>(keptAs));
  const [step, setStep] = useState(left?.step ?? first);
  const [ready, setReady] = useState(left?.ready ?? null);
  const [name, setName] = useState(left?.name ?? start?.name ?? "");
  const [goal, setGoal] = useState(left?.goal ?? start?.goal ?? "");
  const [ownExample, setExample] = useState(left?.example ?? start?.example ?? null);
  const example = ownExample ?? ready?.example ?? "";
  const [roles, setRoles] = useState<Record<string, string>>(
    () =>
      left?.roles ??
      Object.fromEntries((start?.members ?? []).map((member) => [member.botId, member.role])),
  );
  // Whom the sheet offers: the bots there are now, and any of the team's or the suggestion's that
  // were removed, before or while the sheet is open, who stay on it unless the person leaves them out.
  const kept = team === null ? null : (teams.find((each) => each.id === team.id) ?? team);
  const removed = kept === null ? [] : botTeamRows(kept, bots).filter((row) => row.bot === null);
  const offered = [
    ...bots.map((bot) => ({ id: bot.id, name: bot.name, bot, line: bot.theme })),
    ...removed.map((row) => ({
      id: row.botId,
      name: row.name,
      bot: null,
      line: TEAM_PAGE_WORDS.botRemoved(row.name),
    })),
  ];
  for (const { botId, name } of suggested?.team.members ?? [])
    if (!offered.some((each) => each.id === botId))
      offered.push({ id: botId, name, bot: null, line: TEAM_PAGE_WORDS.botRemoved(name) });
  const [picked, setPicked] = useState<string[]>(
    () => left?.picked ?? (start?.members ?? []).map((member) => member.botId),
  );
  const members = picked.flatMap((botId) => offered.find((each) => each.id === botId) ?? []);
  const mayLead = members.filter((each) => each.bot !== null);
  const addingBots = kept && mayLead.some((bot) => !kept.members.some((m) => m.botId === bot.id));
  const sharedNotes = addingBots && (
    <p className="b-hint" role="status">
      Bots you add get any notes shared with this team.
    </p>
  );
  // Who led and was removed is asked for again, and so is a suggested lead the person took out; else
  // a lead left out of the team gives way to its first.
  const [leadId, setLeadId] = useState<string | null>(
    left ? left.leadId : (start?.leadBotId ?? null),
  );
  const leadGone = review
    ? !mayLead.some((each) => each.id === leadId)
    : team !== null && (leadId === null || removed.some((row) => row.botId === leadId));
  const lead =
    mayLead.find((each) => each.id === leadId) ?? (leadGone ? null : (mayLead[0] ?? null));

  // Defaults follow the lead. Even an intentionally blank role stays with its bot.
  const roleOf = (botId: string) =>
    roles[botId] ?? (botId === lead?.id ? ready?.lead : ready?.helper) ?? "";

  const mayBeOpen = useClawtrateSelector((state) => state.connection.botTeamOpen === true);
  const [route, setRoute] = useState<TeamChat["route"]>(left?.route ?? team?.route ?? "lead");
  const [error, setError] = useState<{ at: "name" | "bots" | "save"; text: string } | null>(null);
  // A save refused after the team changed makes `team` the team as it is now: the refusal says
  // what changed since the sheet opened, and what the person left as it was moves on with the team,
  // so the next save changes only what they changed.
  const [opened] = useState(team);
  const base = useRef(team);
  useEffect(() => {
    const was = base.current;
    base.current = team;
    if (team === null || was === null || team.revision === was.revision) return;
    const ids = (of: BotTeam) => of.members.map(({ botId }) => botId);
    const roleIn = (of: BotTeam, botId: string) =>
      of.members.find((member) => member.botId === botId)?.role ?? "";
    setName((mine) => (mine === was.name ? team.name : mine));
    setGoal((mine) => (mine === (was.goal ?? "") ? (team.goal ?? "") : mine));
    setExample((mine) => ((mine ?? "") === (was.example ?? "") ? (team.example ?? "") : mine));
    setLeadId((mine) => (mine === was.leadBotId ? team.leadBotId : mine));
    setRoute((mine) => (mine === was.route ? team.route : mine));
    setPicked((mine) => (mine.join() === ids(was).join() ? ids(team) : mine));
    setRoles((mine) => ({
      ...mine,
      ...Object.fromEntries(
        team.members
          .filter(({ botId }) => (mine[botId] ?? "") === roleIn(was, botId))
          .map(({ botId, role }) => [botId, role]),
      ),
    }));
  }, [team]);
  const since =
    error?.at === "save" && team !== null && opened !== null && team.revision !== opened.revision
      ? changesOf(opened, team, bots)
      : [];
  const [busy, setBusy] = useState(false);
  const was = [start?.name, start?.goal, start?.example].map((text) => text ?? "");
  const those = (ids: readonly string[]) => ids.toSorted().join();
  const changed =
    [name, goal, example].some((text, at) => text !== was[at]) ||
    Object.entries(roles).some(
      ([botId, role]) =>
        role !== (start?.members.find((member) => member.botId === botId)?.role ?? ""),
    ) ||
    those(picked) !== those((start?.members ?? []).map(({ botId }) => botId)) ||
    leadId !== (start?.leadBotId ?? null) ||
    route !== (team?.route ?? "lead");
  const gone = suggested?.gone ?? null;
  // Nothing of a team that was removed can be saved.
  const unsaved = changed && gone === null;
  // Something else may close it at any time.
  useEffect(() => {
    const now: LeftTeam = {
      team,
      step,
      ready,
      name,
      goal,
      example: ownExample,
      roles,
      picked,
      leadId,
      route,
    };
    keepSheet(keptAs, unsaved ? now : null);
  });
  const [asking, setAsking] = useState(false);
  const close = () => {
    if (busy) return;
    if (unsaved) setAsking(true);
    else onClose();
  };
  const sheet = useRef<HTMLFormElement>(null);
  // The step's first field takes the keyboard, once it is drawn. Back on Review team it is the
  // button the person left by, unless a lead has to be chosen.
  const drawn = useRef(step);
  useLayoutEffect(() => {
    if (drawn.current === step) return;
    drawn.current = step;
    const at =
      step === "bots" ? ".input" : review && !leadGone ? "[data-edit-members]" : ".b-select";
    sheet.current?.querySelector<HTMLElement>(at)?.focus();
    sheet.current?.querySelector(".b-body")?.scrollTo?.({ top: 0 });
  }, [step, review, leadGone]);
  const refuse = (at: "name" | "bots" | "save", text: string) => {
    setError({ at, text });
    if (at === "name") sheet.current?.querySelector<HTMLElement>(".input")?.focus();
  };

  const pick = (next: string[]) => {
    if (ready?.before) setReady({ ...ready, before: null });
    setPicked(next);
    if (error?.at === "bots") setError(null);
  };
  const nameProblem = () => botTeamNameProblem(name, teams, team?.id ?? null);
  const next = () => {
    const named = nameProblem();
    if (named !== null) return refuse("name", named);
    const count = botTeamCountProblem(members.length);
    if (count !== null) return refuse("bots", count);
    setError(null);
    // A bot taken out leaves with its part.
    if (review)
      setRoles(
        Object.fromEntries(Object.entries(roles).filter(([botId]) => picked.includes(botId))),
      );
    setStep("roles");
  };
  const save = async () => {
    if (busy || gone !== null) return;
    const named = review ? nameProblem() : null;
    if (named !== null) return refuse("name", named);
    if (lead === null) {
      if (review) sheet.current?.querySelector<HTMLElement>(".b-select")?.focus();
      return refuse("save", leadGone ? BOT_TEAM_WORDS.leadGone : BOT_TEAM_WORDS.chooseLead);
    }
    setBusy(true);
    setError(null);
    try {
      await onSave({
        name: name.trim(),
        goal: goal.trim(),
        example: example.trim(),
        leadBotId: lead.id,
        route,
        members: members.map((each) => ({
          botId: each.id,
          role: roleOf(each.id).trim(),
        })),
      });
      keepSheet(keptAs, null);
    } catch (failure) {
      setBusy(false);
      refuse("save", failure instanceof Error ? failure.message : String(failure));
    }
  };

  const problem = (at: "name" | "bots" | "save") =>
    error?.at === at && (
      <p className="b-field-error" role="alert" id={`${id}-${at}-error`}>
        {error.text}
        {at === "save" &&
          since.map((line) => (
            <span className="sp-team-since" key={line}>
              {line}
            </span>
          ))}
      </p>
    );
  const startWith = (choice: ReadyTeam) => {
    const pair = picked.length < BOT_TEAM_MIN_BOTS ? readyPair(bots, picked) : null;
    setReady({ ...choice, before: pair ? picked : null });
    if (pair) setPicked(pair);
    setName(choice.name);
    setGoal(choice.goal);
    setError(null);
    sheet.current?.querySelector<HTMLInputElement>("input.input")?.focus();
  };
  // Undo only the suggested picks. Keep the bots if the person chose a lead or wrote a role.
  const clearStart = () => {
    if (ready?.before && leadId === null && Object.keys(roles).length === 0)
      setPicked(ready.before);
    setReady(null);
  };
  const nameAndGoal = (
    <>
      {start === null && bots.length >= BOT_TEAM_MIN_BOTS && name === "" && goal === "" && (
        <div className="b-field" role="group" aria-labelledby={`${id}-start`}>
          <span id={`${id}-start`}>Start with</span>
          <div className="sp-team-examples">
            {READY_TEAMS.map((choice) => (
              <button
                key={choice.name}
                type="button"
                className="button"
                data-size="sm"
                onClick={() => startWith(choice)}
              >
                {choice.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <label className="b-field">
        <span>Team name</span>
        <input
          className="input"
          // Review team is read from its title: no field takes the keyboard first.
          data-b-focus={review ? undefined : ""}
          value={name}
          maxLength={BOT_TEAM_NAME_MAX_CHARS}
          placeholder="e.g. Real estate"
          autoComplete="off"
          onKeyDown={(event) => {
            if (composing(event)) return;
            // Return in the name saves nothing: only the button does.
            if (review && step === "roles" && event.key === "Enter") event.preventDefault();
          }}
          aria-invalid={error?.at === "name" || undefined}
          aria-describedby={error?.at === "name" ? `${id}-name-error` : undefined}
          onChange={(event) => {
            setName(event.target.value);
            if (event.target.value === "" && goal === "") clearStart();
            if (error?.at === "name") setError(null);
          }}
        />
        {problem("name")}
      </label>
      <label className="b-field">
        <span>Shared goal</span>
        <textarea
          className="input b-job"
          rows={2}
          value={goal}
          maxLength={BOT_TEAM_GOAL_MAX_CHARS}
          placeholder="What should the team deliver?"
          onChange={(event) => {
            setGoal(event.target.value);
            if (event.target.value === "" && name === "") clearStart();
          }}
        />
      </label>
    </>
  );
  const all = offered.length <= BOT_TEAM_MAX_BOTS;
  const full = members.length === offered.length;
  const sheetShown = (
    <Dialog kind="copy" labelledBy={`${id}-title`} onClose={close} testId="bot-team-sheet">
      <form
        ref={sheet}
        className="b-sheet sp-team-sheet"
        data-review={review || undefined}
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (gone !== null) return;
          if (step === "bots") next();
          else void save();
        }}
      >
        <header className="b-head">
          <h2 id={`${id}-title`} tabIndex={-1}>
            {step === "bots"
              ? team === null
                ? "New team"
                : "Edit team"
              : review
                ? "Review team"
                : "Set roles"}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label="Close"
            title="Close (Esc)"
            disabled={busy}
            onClick={close}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body" key={step} data-step={step}>
          {step === "bots" ? (
            <>
              {nameAndGoal}
              <div
                className="sp-team-pick"
                role="group"
                aria-labelledby={`${id}-bots`}
                aria-describedby={error?.at === "bots" ? `${id}-bots-error` : undefined}
              >
                <div className="sp-group-head">
                  <h3>
                    <span id={`${id}-bots`}>{TEAM_PAGE_WORDS.pick}</span>{" "}
                    <small aria-live="polite">{members.length} selected</small>
                  </h3>
                  {(all || members.length > 0) && (
                    <button
                      type="button"
                      className="link-button sp-team-link"
                      onClick={() => pick(all && !full ? offered.map((each) => each.id) : [])}
                    >
                      {all && !full ? "Select all" : "Clear"}
                    </button>
                  )}
                </div>
                {sharedNotes}
                {problem("bots")}
                <div className="sp-card">
                  {offered.map((each) => {
                    const on = picked.includes(each.id);
                    return (
                      <label key={each.id} className="sp-team-bot">
                        <input
                          type="checkbox"
                          checked={on}
                          disabled={!on && members.length >= BOT_TEAM_MAX_BOTS}
                          aria-label={each.bot === null ? each.line : each.name}
                          onChange={() =>
                            pick(
                              on
                                ? picked.filter((botId) => botId !== each.id)
                                : [...picked, each.id],
                            )
                          }
                        />
                        <span className="sp-team-tick" aria-hidden="true">
                          <CheckIcon />
                        </span>
                        {each.bot ? <Avatar bot={each.bot} /> : <span className="sp-team-gone" />}
                        <span className="sp-team-words">
                          <b>{each.name}</b>
                          {each.line && <span>{each.line}</span>}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
              <label className="b-field">
                <span>Example task (optional)</span>
                <textarea
                  className="input b-job"
                  rows={2}
                  value={example}
                  maxLength={BOT_TEAM_GOAL_MAX_CHARS}
                  onChange={(event) => setExample(event.target.value)}
                />
              </label>
            </>
          ) : (
            <>
              {suggested ? (
                <>
                  <p className="sp-team-by">
                    {suggested.bot && <Avatar bot={suggested.bot} />}
                    <span>{suggested.by}</span>
                  </p>
                  {nameAndGoal}
                </>
              ) : (
                <p className="b-hint">{TEAM_PAGE_WORDS.leadHint}</p>
              )}
              {sharedNotes}
              <div className="sp-team-lead">
                {review && <span aria-hidden="true">Lead bot</span>}
                <Select
                  label="Lead bot"
                  labelShown={!review}
                  value={lead?.id ?? ""}
                  none={leadGone ? BOT_TEAM_WORDS.leadGone : ""}
                  choices={mayLead.map((each) => ({ value: each.id, label: each.name }))}
                  onChoose={(botId) => {
                    setLeadId(botId);
                    setError(null);
                  }}
                  testId="team-lead"
                />
                {lead?.bot && (
                  <LeadPermission
                    lead={lead.bot}
                    mates={mayLead.flatMap(({ bot }) => (bot && bot.id !== lead.id ? [bot] : []))}
                    paused={busy || gone !== null}
                  />
                )}
              </div>
              {mayBeOpen && (
                <RouteChoice
                  team={team}
                  lead={lead?.name ?? "The lead"}
                  route={route}
                  onChoose={setRoute}
                />
              )}
              {members.map((each) => (
                <label key={each.id} className="b-field sp-team-role">
                  <span>
                    {each.bot ? <Avatar bot={each.bot} /> : <span className="sp-team-gone" />}
                    {each.bot === null ? each.line : each.name}
                  </span>
                  <textarea
                    className="input b-job"
                    rows={2}
                    value={roleOf(each.id)}
                    maxLength={BOT_TEAM_ROLE_MAX_CHARS}
                    placeholder={`Give ${each.name} a job`}
                    onChange={(event) =>
                      setRoles({ ...roles, [each.id]: oneLine(event.target.value) })
                    }
                  />
                </label>
              ))}
              <p className="b-hint">{TEAM_PAGE_WORDS.permissions}</p>
            </>
          )}
        </div>
        <footer className="b-foot">
          {gone === null ? (
            problem("save")
          ) : (
            <p className="b-field-error" role="alert">
              {gone}
            </p>
          )}
          <div className="b-create-pair">
            {review ? (
              step === "roles" &&
              gone === null && (
                <button
                  type="button"
                  className="button"
                  data-edit-members=""
                  disabled={busy}
                  onClick={() => {
                    setError(null);
                    setStep("bots");
                  }}
                >
                  <BackIcon />
                  Edit members
                </button>
              )
            ) : (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => (step === "roles" ? setStep("bots") : close())}
              >
                {step === "roles" ? "Back" : "Cancel"}
              </button>
            )}
            <button
              // Nothing to save on a team that was removed: the same button, with the keyboard, closes.
              type={gone === null ? "submit" : "button"}
              className="button"
              data-variant="primary"
              disabled={busy}
              onClick={(event) => {
                if (gone !== null) return onClose();
                // The second press of a double one: it was for Set roles, never for what took its place.
                if (event.detail > 1) event.preventDefault();
              }}
            >
              {gone !== null
                ? "Close"
                : step === "bots"
                  ? review
                    ? "Done"
                    : "Set roles"
                  : team === null
                    ? "Create team"
                    : "Save changes"}
            </button>
          </div>
        </footer>
      </form>
    </Dialog>
  );
  return (
    <>
      {sheetShown}
      {asking && (
        <Confirm
          title={DISCARD_WORDS.title}
          text={TEAM_PAGE_WORDS.unsaved}
          action={DISCARD_WORDS.action}
          cancel={DISCARD_WORDS.cancel}
          onCancel={() => setAsking(false)}
          onAction={() => {
            keepSheet(keptAs, null);
            onClose();
          }}
        />
      )}
    </>
  );
}
