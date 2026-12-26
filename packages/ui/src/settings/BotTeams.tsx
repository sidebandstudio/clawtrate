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
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateSelector, useClawtrateState } from "../bridge.tsx";
import { asksFirstNow } from "../bots/decides-itself.ts";
import { Dialog } from "../bots/Dialog.tsx";
import { recall } from "../bots/memory.ts";
import { useDiscard, useInterruptedSheet } from "../bots/SheetChanges.tsx";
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
  PlusIcon,
  SparkIcon,
  TryIcon,
} from "../icons.tsx";
import { addLinkWords } from "../link-words.ts";
import { RailNoticeLine, useActionRunner } from "../RailActions.tsx";
import { CoveredBot } from "../settings-close.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { holdWords } from "../unsent-here.ts";
import { startsChats } from "../whose.ts";
import homes from "../assets/team-homes.webp";
import outreach from "../assets/team-outreach.webp";
import release from "../assets/team-release.webp";
import { DESCRIBE_TEAM_WORDS, DescribeTeam } from "./DescribeTeam.tsx";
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
  permissions:
    "Each bot keeps its own permissions. Joining a team shares no logins or private chats.",
  leadHint: "The lead coordinates the work and replies to you.",
  pick: `Choose ${BOT_TEAM_MIN_BOTS} to ${BOT_TEAM_MAX_BOTS} bots`,
  removed: "Bot team removed",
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
    "Everyone on the team reads what is said here, including what a bot found in your accounts.",
  chatStays: "The chat you have stays as it began.",
  startsNew: "Open chat starts a new one.",
  leadAsks: (lead: string) =>
    `${lead} asks before changes, so you'll get a card before each message it sends to the team.`,
  botRemoved: (name: string) => `${name} was removed.`,
  closed: (name: string, lead: string) =>
    `${name} doesn't take messages from ${lead}. Allow them in ${name}'s settings first.`,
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

/** The last description this page put in a message box, for the next one to take its place. */
let described: string | null = null;

type Sheet = { team: BotTeam | null; step: Step };
type Step = "bots" | "roles";

/** No teams: one list, the same every time. */
const NO_TEAMS: readonly BotTeam[] = [];

export function BotTeamsSection({
  announce,
  openedAtRef,
  onOpenBot = null,
  onOpenTask,
}: {
  announce: (text: string) => void;
  /** What Settings was opened at: a team's id, from the card a bot proposed it on. */
  openedAtRef?: RefObject<string | null>;
  onOpenBot?: ((botId: string) => void) | null;
  onOpenTask: OpenTask | null;
}) {
  const bridge = useBridge();
  // Undefined until the engine has said which teams it keeps: nothing says there are none.
  const state = useClawtrateState();
  const { botTeams, bots, connection, tasksByBot } = state;
  const teams = botTeams ?? NO_TEAMS;
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => {
    if (!openedAtRef?.current) return;
    setChosen(openedAtRef.current);
    openedAtRef.current = null;
  }, [openedAtRef]);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [describing, setDescribing] = useState(false);
  const [busy, setBusy] = useState(false);
  const notices = useActionRunner(announce);
  const team = teams.find((each) => each.id === chosen) ?? teams[0] ?? null;
  const rows = team === null ? [] : botTeamRows(team, bots);
  const lead = rows.find((row) => row.lead && row.bot !== null) ?? null;

  const stamp = () => screenStamp(bridge, shownStamp(connection));
  /** The title, which stays while what was pressed may go: the keyboard goes there, and the page. */
  const toTitle = () => document.querySelector<HTMLElement>("#b-section-title")?.focus();

  const save = async (of: BotTeam | null, settings: BotTeamSettings) => {
    const at = await stamp();
    try {
      if (of === null) {
        const { teamId } = await bridge.invoke({
          type: "createBotTeam",
          team: settings,
          stamp: at,
        });
        setChosen(teamId);
      } else {
        await bridge.invoke({
          type: "updateBotTeam",
          teamId: of.id,
          revision: of.revision,
          team: settings,
          stamp: at,
        });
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
      setChosen(kept.id);
    }
    setSheet(null);
    notices.show({ text: `${of === null ? "Created" : "Updated"} ${settings.name}`, tone: "info" });
  };

  const once = async (what: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    await notices.run(what, action);
    setBusy(false);
  };
  const remove = (gone: BotTeam) =>
    once("remove this team", async () => {
      await bridge.invoke({ type: "removeBotTeam", teamId: gone.id, stamp: await stamp() });
      toTitle();
      notices.show({
        text: TEAM_PAGE_WORDS.removed,
        tone: "info",
        action: { label: "Undo", undo: true, onSelect: () => restore(gone) },
      });
    });
  const restore = (gone: BotTeam) =>
    void once("put this team back", async () => {
      await bridge.invoke({ type: "restoreBotTeam", teamId: gone.id, stamp: await stamp() });
      setChosen(gone.id);
    });
  const openChat = (of: BotTeam, words?: string) =>
    void once("open the chat", async () => {
      const { key, botId } = await bridge.invoke({
        type: "openBotTeamChat",
        teamId: of.id,
        stamp: await stamp(),
      });
      onOpenTask?.(botId, key, words);
    });

  const { canManage, gatewayId } = connection;
  const asked = botToAsk(bots, tasksByBot, useContext(CoveredBot));
  const asks =
    canManage &&
    connection.canOperate &&
    connection.botTeamProposals === true &&
    onOpenBot !== null &&
    gatewayId !== null &&
    asked !== undefined;
  /**
   * That bot's chat, with words to finish in a message box that holds nothing, or only such words
   * of this page, unchanged: they may name another team. A description the person gave goes after
   * a draft, and only another one takes its place, so neither is lost. Nothing is sent.
   */
  const ask = (botId: string, text: string, typed = false) => {
    const taskKey = botMainConversationKey(botId, tasksByBot[botId]);
    const over = [
      TEAM_PAGE_WORDS.describe,
      ...(botTeams ?? []).map(({ name }) => TEAM_PAGE_WORDS.change(name)),
      ...(typed && described !== null ? [described] : []),
    ];
    if (typed) described = text;
    addLinkWords({
      gatewayId: gatewayId!,
      taskKey,
      text,
      ...(!typed && { onlyEmpty: true }),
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
              onClick={() => setDescribing(true)}
            >
              <SparkIcon />
              {DESCRIBE_TEAM_WORDS.title}
            </button>
          )}
          <button
            type="button"
            className="button"
            data-testid="new-team"
            onClick={() => setSheet({ team: null, step: "bots" })}
          >
            <PlusIcon />
            New team
          </button>
        </PageAction>
      )}
      <div className="sp-teams" data-testid="bot-teams">
        {notices.notice && (
          <RailNoticeLine notice={notices.notice} dismiss={notices.dismiss} onHold={notices.hold} />
        )}
        {team === null && botTeams && (
          <div className="sp-teams-none">
            <span className="empty-mark">
              <ChatsIcon />
            </span>
            <h4>{TEAM_PAGE_WORDS.none}</h4>
            <p>{TEAM_PAGE_WORDS.noneLine}</p>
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
                  onChoose={setChosen}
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
                        disabled={busy}
                        onClick={() => (starts ? openChat(team) : onOpenTask!(lead.botId, read!))}
                      >
                        <ChatsIcon />
                        Open chat
                      </button>
                    )
                  : canManage && (
                      <button
                        type="button"
                        className="button"
                        data-testid="choose-new-lead"
                        onClick={() =>
                          setSheet({
                            team,
                            step:
                              botTeamCountProblem(team.members.length) === null ? "roles" : "bots",
                          })
                        }
                      >
                        {BOT_TEAM_WORDS.leadGone}
                      </button>
                    )}
              </div>
            </section>
            <SettingsGroup
              heading="How they work"
              action={
                canManage && (
                  <button
                    type="button"
                    className="link-button sp-team-link"
                    data-testid="edit-team"
                    onClick={() => setSheet({ team, step: "bots" })}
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
                  <TeamBot key={row.botId} row={row} lead={lead} />
                ))}
              </SettingsCard>
              {team.example !== null && (
                <SettingsCard testId="team-example">
                  <SettingsRow icon={<SparkIcon />} title="Example task" line={team.example}>
                    {starts && lead !== null && (
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        data-testid="try-in-chat"
                        disabled={busy}
                        onClick={() => openChat(team, team.example!)}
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
                        <>
                          {team.route === "open"
                            ? TEAM_PAGE_WORDS.messagesOpen(lead.name)
                            : TEAM_PAGE_WORDS.messages(lead.name)}
                          {lead.bot && asksFirstNow(state, lead.bot) && (
                            <span className="sp-team-why">
                              {TEAM_PAGE_WORDS.leadAsks(lead.name)}
                            </span>
                          )}
                        </>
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
                      onOpen={() => ask(asked.id, TEAM_PAGE_WORDS.change(team.name))}
                    />
                  )}
                </SettingsCard>
              </SettingsGroup>
            )}
            <p className="sp-team-note">
              <LockIcon />
              {TEAM_PAGE_WORDS.permissions}
            </p>
            {teams.length === 1 && removeTeam && <div className="sp-team-end">{removeTeam}</div>}
          </>
        )}
      </div>
      {describing && asks && (
        <DescribeTeam
          key={gatewayId}
          gatewayId={gatewayId}
          bots={bots.filter((bot) => bot.worksOn === undefined)}
          asked={asked.id}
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

function TeamBot({ row, lead }: { row: BotTeamRow; lead: BotTeamRow | null }) {
  if (row.bot === null)
    return (
      <SettingsRow
        icon={<span className="sp-team-gone" />}
        title={<span className="sp-team-why">{TEAM_PAGE_WORDS.botRemoved(row.name)}</span>}
      />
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
        </>
      }
      line={
        (row.role || why) && (
          <>
            {row.role}
            {why && <span className="sp-team-why">{why}</span>}
          </>
        )
      }
    />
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
      <h3 id={`${id}-title`}>Messages</h3>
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
    now.route !== was.route && `Messages: ${TEAM_PAGE_WORDS.routes[now.route]}`,
    ...rows.map((row) => {
      const before = was.members.find(({ botId }) => botId === row.botId);
      return (before?.role ?? "") !== row.role && `${row.name}: ${row.role || "none"}`;
    }),
  ].filter((line) => line !== false);
}

/** What a bot suggested a team be, for `BotTeamSheet` to review. */
export type SuggestedTeam = {
  proposalId: string;
  messageId: string;
  team: ProposedBotTeam;
  /** Whose suggestion it is, in words, and the bot. */
  by: string;
  bot: Bot | undefined;
  /** That the team it changes was removed, in words: nothing can be saved. */
  gone: string | null;
};

type TeamDraft = {
  step: Step;
  name: string;
  goal: string;
  example: string;
  roles: Record<string, string>;
  picked: string[];
  leadId: string | null;
  route: TeamChat["route"];
  base: BotTeam | null;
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
  const connection = useClawtrateSelector((state) => state.connection);
  const [gateway] = useState(connection.gatewayId);
  useLayoutEffect(() => {
    if (connection.gatewayId !== null && connection.gatewayId !== gateway) onClose();
  }, [connection.gatewayId, gateway, onClose]);
  const [key] = useState(() =>
    JSON.stringify([
      "team",
      gateway ?? [connection.target, connection.connectedAt],
      team?.id,
      suggested?.messageId,
      suggested?.proposalId,
    ]),
  );
  const [copy] = useState(() => recall<TeamDraft>(key));
  const [step, setStep] = useState(copy?.step ?? first);
  const [name, setName] = useState(copy?.name ?? start?.name ?? "");
  const [goal, setGoal] = useState(copy?.goal ?? start?.goal ?? "");
  const [example, setExample] = useState(copy?.example ?? start?.example ?? "");
  const [roles, setRoles] = useState<Record<string, string>>(
    () =>
      copy?.roles ??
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
    () => copy?.picked ?? (start?.members ?? []).map((member) => member.botId),
  );
  const members = picked.flatMap((botId) => offered.find((each) => each.id === botId) ?? []);
  const mayLead = members.filter((each) => each.bot !== null);
  // Who led and was removed is asked for again, and so is a suggested lead the person took out; else
  // a lead left out of the team gives way to its first.
  const [leadId, setLeadId] = useState(copy ? copy.leadId : (start?.leadBotId ?? null));
  const leadGone = review
    ? !mayLead.some((each) => each.id === leadId)
    : team !== null && (leadId === null || removed.some((row) => row.botId === leadId));
  const lead =
    mayLead.find((each) => each.id === leadId) ?? (leadGone ? null : (mayLead[0] ?? null));

  const engineAgents = useClawtrateSelector((state) => state.engineAgents);
  const bindings = useClawtrateSelector((state) => state.accounts.bindings);
  const leadAsks =
    lead?.bot != null && asksFirstNow({ engineAgents, accounts: { bindings } }, lead.bot);
  const mayBeOpen = useClawtrateSelector((state) => state.connection.botTeamOpen === true);
  const [route, setRoute] = useState<TeamChat["route"]>(copy?.route ?? team?.route ?? "lead");
  const [error, setError] = useState<{ at: "name" | "bots" | "save"; text: string } | null>(null);
  // A save refused after the team changed makes `team` the team as it is now: the refusal says
  // what changed since the sheet opened, and what the person left as it was moves on with the team,
  // so the next save changes only what they changed.
  const [opened] = useState(team);
  const base = useRef(copy?.base ?? team);
  useEffect(() => {
    const was = base.current;
    base.current = team;
    if (team === null || was === null || team.revision === was.revision) return;
    const ids = (of: BotTeam) => of.members.map(({ botId }) => botId);
    const roleIn = (of: BotTeam, botId: string) =>
      of.members.find((member) => member.botId === botId)?.role ?? "";
    setName((mine) => (mine === was.name ? team.name : mine));
    setGoal((mine) => (mine === (was.goal ?? "") ? (team.goal ?? "") : mine));
    setExample((mine) => (mine === (was.example ?? "") ? (team.example ?? "") : mine));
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
  // What was typed on a step that isn't drawn now.
  const was = [start?.name, start?.goal, start?.example].map((text) => text ?? "");
  const typed =
    [name, goal, example].some((text, at) => text !== was[at]) ||
    Object.entries(roles).some(
      ([botId, role]) =>
        role !== (start?.members.find((member) => member.botId === botId)?.role ?? ""),
    );
  useEffect(() => {
    holdWords("bot-team", typed);
    return () => holdWords("bot-team", false);
  }, [typed]);
  const gone = suggested?.gone ?? null;
  const forget = useInterruptedSheet(
    key,
    typed ? { step, name, goal, example, roles, picked, leadId, route, base: team } : null,
  );
  const discard = useDiscard(typed, name || (review ? "Review team" : "New team"), () => {
    forget();
    onClose();
  });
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
          role: (roles[each.id] ?? "").trim(),
        })),
      });
      forget();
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
  const nameAndGoal = (
    <>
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
            // Return in the name saves nothing: only the button does.
            if (review && step === "roles" && event.key === "Enter") event.preventDefault();
          }}
          aria-invalid={error?.at === "name" || undefined}
          aria-describedby={error?.at === "name" ? `${id}-name-error` : undefined}
          onChange={(event) => {
            setName(event.target.value);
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
          onChange={(event) => setGoal(event.target.value)}
        />
      </label>
    </>
  );
  const all = offered.length <= BOT_TEAM_MAX_BOTS;
  const full = members.length === offered.length;
  return (
    <Dialog
      kind="copy"
      labelledBy={`${id}-title`}
      onClose={() => !busy && discard.close()}
      testId="bot-team-sheet"
    >
      {discard.question}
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
            onClick={discard.close}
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
                          aria-label={each.name}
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
                {lead && leadAsks && (
                  <p className="b-hint">{TEAM_PAGE_WORDS.leadAsks(lead.name)}</p>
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
                    {review && each.bot === null ? each.line : each.name}
                  </span>
                  <textarea
                    className="input b-job"
                    rows={2}
                    value={roles[each.id] ?? ""}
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
                onClick={() => (step === "roles" ? setStep("bots") : discard.close())}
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
                if (gone !== null) return discard.close();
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
}
