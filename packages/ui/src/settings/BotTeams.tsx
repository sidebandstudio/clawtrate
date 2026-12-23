// Settings' Bot teams page (#4322): the teams the engine keeps, one shown at a time, with who leads
// and what each bot does there; New team and Edit team, Remove team with its Undo, and the team's
// chat, a task of its lead.
import {
  BOT_TEAM_GOAL_MAX_CHARS,
  BOT_TEAM_MAX_BOTS,
  BOT_TEAM_MIN_BOTS,
  BOT_TEAM_NAME_MAX_CHARS,
  BOT_TEAM_ROLE_MAX_CHARS,
  BOT_TEAM_WORDS,
  botTeamCountProblem,
  botTeamNameProblem,
  botTeamRows,
  type Bot,
  type BotTeam,
  type BotTeamRow,
  type BotTeamSettings,
} from "@clawtrate/core";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { Dialog } from "../bots/Dialog.tsx";
import { Select } from "../bots/parts.tsx";
import {
  CheckIcon,
  ChatsIcon,
  CloseIcon,
  EditIcon,
  LockIcon,
  MessageIcon,
  PlusIcon,
  SparkIcon,
  TryIcon,
} from "../icons.tsx";
import { RailNoticeLine, useActionRunner } from "../RailActions.tsx";
import { screenStamp, shownStamp } from "../stamp.ts";
import homes from "../assets/team-homes.webp";
import outreach from "../assets/team-outreach.webp";
import release from "../assets/team-release.webp";
import { PageAction, SettingsCard, SettingsGroup, SettingsPage, SettingsRow } from "./parts.tsx";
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
  counted: (count: number, lead: string | null) =>
    `${count} ${count === 1 ? "bot" : "bots"} · ${lead === null ? "Needs a lead" : `${lead} leads`}`,
  messages: (lead: string) => `Each bot sends its replies to ${lead} only.`,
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

type Sheet = { team: BotTeam | null; step: Step };
type Step = "bots" | "roles";

/** No teams: one list, the same every time. */
const NO_TEAMS: readonly BotTeam[] = [];

export function BotTeamsSection({
  announce,
  onOpenTask,
}: {
  announce: (text: string) => void;
  onOpenTask: OpenTask | null;
}) {
  const bridge = useBridge();
  // Undefined until the engine has said which teams it keeps: nothing says there are none.
  const { botTeams, bots, connection } = useClawtrateState();
  const teams = botTeams ?? NO_TEAMS;
  const [chosen, setChosen] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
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
  const openChat = (of: BotTeam, leadId: string, words?: string) =>
    void once("open the chat", async () => {
      const { key } = await bridge.invoke({
        type: "openBotTeamChat",
        teamId: of.id,
        stamp: await stamp(),
      });
      onOpenTask?.(leadId, key, words);
    });

  const { canManage } = connection;
  const chats = onOpenTask !== null && connection.canOperate;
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
                  ? chats && (
                      <button
                        type="button"
                        className="button"
                        data-testid="open-team-chat"
                        disabled={busy}
                        onClick={() => openChat(team, lead.botId)}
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
                    {chats && lead !== null && (
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        data-testid="try-in-chat"
                        disabled={busy}
                        onClick={() => openChat(team, lead.botId, team.example!)}
                      >
                        <TryIcon />
                        Try in chat
                      </button>
                    )}
                  </SettingsRow>
                </SettingsCard>
              )}
            </SettingsGroup>
            {lead !== null && (
              <SettingsGroup heading="Collaboration">
                <SettingsCard>
                  <SettingsRow
                    icon={<MessageIcon />}
                    title="Messages"
                    line={
                      <>
                        {TEAM_PAGE_WORDS.messages(lead.name)}
                        {lead.bot?.permissions === "ask" && (
                          <span className="sp-team-why">{TEAM_PAGE_WORDS.leadAsks(lead.name)}</span>
                        )}
                      </>
                    }
                  />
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

/** A role is one line: a new line typed or pasted becomes a space. */
const oneLine = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ");

/** New team and Edit team: the name, goal and bots, then who leads and what each does. */
function BotTeamSheet({
  team,
  step: first,
  teams,
  bots,
  onClose,
  onSave,
}: Sheet & {
  teams: readonly BotTeam[];
  bots: readonly Bot[];
  onClose: () => void;
  onSave: (settings: BotTeamSettings) => Promise<void>;
}) {
  const id = useId();
  const [step, setStep] = useState(first);
  const [name, setName] = useState(team?.name ?? "");
  const [goal, setGoal] = useState(team?.goal ?? "");
  const [example, setExample] = useState(team?.example ?? "");
  const [roles, setRoles] = useState<Record<string, string>>(() =>
    Object.fromEntries((team?.members ?? []).map((member) => [member.botId, member.role])),
  );
  // Whom the sheet offers: the bots there are now, and any of the team's that were removed, before
  // or while the sheet is open, who stay on it unless the person leaves them out.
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
  const [picked, setPicked] = useState<string[]>(() =>
    team === null ? [] : team.members.map((member) => member.botId),
  );
  const members = picked.flatMap((botId) => offered.find((each) => each.id === botId) ?? []);
  const mayLead = members.filter((each) => each.bot !== null);
  // Who led and was removed is asked for again; a lead left out of the team gives way to its first.
  const [leadId, setLeadId] = useState<string | null>(team?.leadBotId ?? null);
  const leadGone =
    team !== null && (leadId === null || removed.some((row) => row.botId === leadId));
  const lead =
    mayLead.find((each) => each.id === leadId) ?? (leadGone ? null : (mayLead[0] ?? null));

  const [error, setError] = useState<{ at: "name" | "bots" | "save"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const sheet = useRef<HTMLFormElement>(null);
  // The step's first field takes the keyboard, once it is drawn.
  const drawn = useRef(step);
  useLayoutEffect(() => {
    if (drawn.current === step) return;
    drawn.current = step;
    sheet.current?.querySelector<HTMLElement>(step === "bots" ? ".input" : ".b-select")?.focus();
    sheet.current?.querySelector(".b-body")?.scrollTo?.({ top: 0 });
  }, [step]);
  const refuse = (at: "name" | "bots" | "save", text: string) => {
    setError({ at, text });
    if (at === "name") sheet.current?.querySelector<HTMLElement>(".input")?.focus();
  };

  const pick = (next: string[]) => {
    setPicked(next);
    if (error?.at === "bots") setError(null);
  };
  const next = () => {
    const named = botTeamNameProblem(name, teams, team?.id ?? null);
    if (named !== null) return refuse("name", named);
    const count = botTeamCountProblem(members.length);
    if (count !== null) return refuse("bots", count);
    setError(null);
    setStep("roles");
  };
  const save = async () => {
    if (busy) return;
    if (lead === null)
      return refuse("save", leadGone ? BOT_TEAM_WORDS.leadGone : BOT_TEAM_WORDS.chooseLead);
    setBusy(true);
    setError(null);
    try {
      await onSave({
        name: name.trim(),
        goal: goal.trim(),
        example: example.trim(),
        leadBotId: lead.id,
        members: members.map((each) => ({
          botId: each.id,
          role: (roles[each.id] ?? "").trim(),
        })),
      });
    } catch (failure) {
      setBusy(false);
      refuse("save", failure instanceof Error ? failure.message : String(failure));
    }
  };

  const problem = (at: "name" | "bots" | "save") =>
    error?.at === at && (
      <p className="b-field-error" role="alert" id={`${id}-${at}-error`}>
        {error.text}
      </p>
    );
  const all = offered.length <= BOT_TEAM_MAX_BOTS;
  const full = members.length === offered.length;
  return (
    <Dialog
      kind="copy"
      labelledBy={`${id}-title`}
      onClose={() => !busy && onClose()}
      testId="bot-team-sheet"
    >
      <form
        ref={sheet}
        className="b-sheet sp-team-sheet"
        aria-busy={busy}
        onSubmit={(event) => {
          event.preventDefault();
          if (step === "bots") next();
          else void save();
        }}
      >
        <header className="b-head">
          <h2 id={`${id}-title`} tabIndex={-1}>
            {step === "roles" ? "Set roles" : team === null ? "New team" : "Edit team"}
          </h2>
          <button
            type="button"
            className="icon-button b-close"
            aria-label="Close"
            title="Close (Esc)"
            disabled={busy}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="b-body" key={step} data-step={step}>
          {step === "bots" ? (
            <>
              <label className="b-field">
                <span>Team name</span>
                <input
                  className="input"
                  data-b-focus=""
                  value={name}
                  maxLength={BOT_TEAM_NAME_MAX_CHARS}
                  placeholder="e.g. Real estate"
                  autoComplete="off"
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
              <p className="b-hint">{TEAM_PAGE_WORDS.leadHint}</p>
              <div className="sp-team-lead">
                <Select
                  label="Lead bot"
                  value={lead?.id ?? ""}
                  none={leadGone ? BOT_TEAM_WORDS.leadGone : ""}
                  choices={mayLead.map((each) => ({ value: each.id, label: each.name }))}
                  onChoose={(botId) => {
                    setLeadId(botId);
                    setError(null);
                  }}
                  testId="team-lead"
                />
                {lead?.bot?.permissions === "ask" && (
                  <p className="b-hint">{TEAM_PAGE_WORDS.leadAsks(lead.name)}</p>
                )}
              </div>
              {members.map((each) => (
                <label key={each.id} className="b-field sp-team-role">
                  <span>
                    {each.bot ? <Avatar bot={each.bot} /> : <span className="sp-team-gone" />}
                    {each.name}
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
          {problem("save")}
          <div className="b-create-pair">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => (step === "roles" ? setStep("bots") : onClose())}
            >
              {step === "roles" ? "Back" : "Cancel"}
            </button>
            <button
              type="submit"
              className="button"
              data-variant="primary"
              disabled={busy}
              onClick={(event) => {
                // The second press of a double one: it was for Set roles, never for what took its place.
                if (event.detail > 1) event.preventDefault();
              }}
            >
              {step === "bots" ? "Set roles" : team === null ? "Create team" : "Save changes"}
            </button>
          </div>
        </footer>
      </form>
    </Dialog>
  );
}
