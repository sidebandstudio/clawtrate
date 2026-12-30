// Whether a team's lead works on its own or asks the person first, where the lead is chosen and on
// the team's page (#6490). It is the bot's own setting, the one in its settings (`AskFirstSwitch.tsx`),
// so a question says that before anything changes. Saving a team never touches it.
import { CHANGED_WHILE_CHOOSING, CONNECTION_CHANGED, type Bot } from "@clawtrate/core";
import { asksAboutCommands } from "@clawtrate/engine/ask-words";
import { useState } from "react";
import { createPortal } from "react-dom";
import { isMembers } from "../access.ts";
import { Segments } from "../appearance/Segments.tsx";
import { Avatar } from "../Avatar.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { botNotYet } from "../bots/asks-not-yet.ts";
import { DECIDES_WORDS, decidesThere } from "../bots/decides-itself.ts";
import { Confirm } from "../bots/Dialog.tsx";
import { messagingRule } from "../bots/rule-words.ts";
import { cantAskLine } from "../bots/words.ts";
import { agentWord } from "../bots/works-on-words.ts";
import { botListStamp, editStamp, sameShown, type ShownStamp } from "../stamp.ts";
import { SettingsCard, SettingsRow } from "./parts.tsx";

type Permissions = NonNullable<Bot["permissions"]>;

const permissionScope = (lead: string) =>
  `This takes effect now for ${lead} in every task, not just this team. Canceling team setup won't undo it. Runs in progress may keep the old setting.`;

export const LEAD_WORDS = {
  title: (lead: string) => `How ${lead} works, in every task`,
  full: "Work on its own",
  ask: "Ask me first",
  /** The same, to who can't change it. */
  is: { full: "Works on its own", ask: "Asks first" },
  works: (lead: string) => `${lead} messages the team without asking you.`,
  worksBut: (lead: string, others: string) =>
    `${lead} messages the team without asking you, but can't message ${others}.`,
  /** To a Member: the engine asks about what they ask for, however the bot is set. */
  worksForMember: (lead: string) => `${lead} still asks before changes in what you ask it for.`,
  asks: (lead: string) =>
    `${lead} asks before changes, so you'll get a card before each message it sends to the team.`,
  ruleAsks: (lead: string) =>
    `${lead}'s rules still have it ask you before each message to another bot.`,
  ruleOff: (lead: string) => `${lead}'s rules stop it from messaging other bots.`,
  reachesNone: (lead: string) => `${lead} can't message the other bots on this team.`,
  away: "Reconnect to change this.",
  confirm: {
    full: {
      title: (lead: string) => `Let ${lead} work on its own?`,
      text: (lead: string) =>
        `${permissionScope(lead)} ${lead} can message bots, edit files and run commands without asking you, unless its rules say otherwise. Your other bots keep their own settings.`,
    },
    ask: {
      title: (lead: string) => `Have ${lead} ask you first?`,
      /** `agent`: the one it runs on, once that is known; else only what every agent asks about. */
      text: (lead: string, agent?: string | null) =>
        `${permissionScope(lead)} ${lead} asks before it messages a bot, edits a file or ${asksAboutCommands(agent ?? "", !agent)}.`,
    },
  },
} as const;
const W = LEAD_WORDS;

const CHOICES = [
  { id: "full", name: W.full },
  { id: "ask", name: W.ask },
] as const satisfies readonly { id: Permissions; name: string }[];

const listed = new Intl.ListFormat("en-US", { type: "disjunction" });

/** The bots of `mates` that `lead` can't message: closed to it, or not on the computer it works on. */
const outOfReach = (lead: Bot, mates: readonly Bot[]) =>
  mates.filter(
    ({ closedTo, worksOn }) =>
      closedTo === "all" ||
      closedTo?.includes(lead.id) === true ||
      (lead.worksOn !== undefined && lead.worksOn !== worksOn),
  );

type Props = {
  lead: Bot;
  /** The others on the team, as it is chosen now. */
  mates: readonly Bot[];
  /** The team is being saved. */
  paused?: boolean;
  planFirst?: boolean;
};

/** Nothing where the engine doesn't say how the bot works. */
export function LeadPermission(props: Props) {
  const { target } = useClawtrateState().connection;
  if (props.lead.permissions === undefined) return null;
  const { id, createdAt, permissions } = props.lead;
  // Another lead, one remade under its id, or another computer, whose bot may have the same id: no
  // question or error stays.
  return <LeadRow key={`${target} ${id} ${createdAt}`} {...props} permissions={permissions} />;
}

/** What was asked, of the bot as it was, by when it was made, and where its screen was read. */
type Asked = {
  to: Permissions;
  from: Permissions;
  createdAt: number | undefined;
  at: ShownStamp;
};

function LeadRow({
  lead,
  mates,
  planFirst,
  paused = false,
  permissions,
}: Props & { permissions: Permissions }) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { connection, accounts } = state;
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An error is of the setting as it was: once that changes, by whoever, it says nothing true.
  const [was, setWas] = useState(permissions);
  if (was !== permissions) {
    setWas(permissions);
    setError(null);
  }
  const shown = botListStamp(connection, state.discovery);
  // The question goes once it is no longer about what the screen shows, unless its answer is out.
  if (asked !== null && !busy) {
    const here = shown !== null && sameShown(shown, asked.at);
    if (!here || asked.from !== permissions || !connection.canManage || paused) {
      setAsked(null);
      if (!here) setError(CONNECTION_CHANGED);
    }
  }

  const change = async ({ to, from, createdAt, at }: Asked) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const now = bridge.getState();
      const stamp = editStamp(now, at);
      const bot = now.bots.find((each) => each.id === lead.id);
      if (bot?.permissions !== from || bot.createdAt !== createdAt)
        throw new Error(CHANGED_WHILE_CHOOSING);
      await bridge.invoke({
        type: "setBotPermissions",
        botId: lead.id,
        permissions: to,
        ...(createdAt !== undefined && { createdAt }),
        stamp,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setAsked(null);
    setBusy(false);
  };

  const { name } = lead;
  const decides = decidesThere(state, lead);
  const binding = accounts.bindings.find((each) => each.botId === lead.id);
  const account = accounts.accounts.find((each) => each.id === binding?.account) ?? null;
  const notYet = botNotYet(state, lead);
  // What is known of its program is of the one on this computer, as in the bot's settings.
  const cant =
    notYet ??
    (lead.worksOn == null ? cantAskLine(account, connection.computer ?? "this computer") : null);
  const rule = messagingRule(lead);
  const missed = outOfReach(lead, mates);
  const away = connection.canManage && connection.status !== "connected";
  const line = () => {
    if (rule === "off") return W.ruleOff(name);
    if (mates.length > 0 && missed.length === mates.length) return W.reachesNone(name);
    if (decides !== undefined) return DECIDES_WORDS.text(agentWord(decides));
    if (planFirst) return cant ?? `In this team, ${name} shows you a plan before asking helpers.`;
    if (permissions === "ask") return cant ?? W.asks(name);
    if (isMembers(connection)) return cant ?? W.worksForMember(name);
    const works =
      rule === "asks"
        ? W.ruleAsks(name)
        : missed.length === 0
          ? W.works(name)
          : W.worksBut(name, listed.format(missed.map((bot) => bot.name)));
    return cant === null ? works : `${works} ${cant}`;
  };
  const chosen = asked && W.confirm[asked.to];
  return (
    <SettingsCard testId="lead-permission">
      <SettingsRow
        icon={<Avatar bot={lead} />}
        title={W.title(name)}
        line={
          <>
            <span aria-live="polite">{away ? W.away : line()}</span>
            {error !== null && (
              <span className="sp-lead-error" role="alert">
                {error}
              </span>
            )}
          </>
        }
        beside={
          decides === undefined && connection.canManage ? (
            <Segments
              className="sp-lead-choice"
              label={W.title(name)}
              choices={CHOICES.map((each) => ({
                ...each,
                off: notYet !== null && each.id === "ask",
              }))}
              value={permissions}
              disabled={shown === null || paused}
              onChoose={(to) => {
                if (to === permissions || shown === null || busy) return;
                setError(null);
                setAsked({ to, from: permissions, createdAt: lead.createdAt, at: shown });
              }}
            />
          ) : undefined
        }
      >
        {decides === undefined && !connection.canManage ? <span>{W.is[permissions]}</span> : null}
      </SettingsRow>
      {/* On the page itself: inside the team's sheet it would go out of sight with it. */}
      {asked &&
        chosen &&
        createPortal(
          <Confirm
            title={chosen.title(name)}
            text={chosen.text(name, binding?.provider)}
            action={W[asked.to]}
            plain
            busy={busy}
            onAction={(event) => {
              // The second press of a double one was for the choice under it, never for this.
              if (event.detail <= 1) void change(asked);
            }}
            onCancel={() => !busy && setAsked(null)}
          />,
          document.body,
        )}
    </SettingsCard>
  );
}
