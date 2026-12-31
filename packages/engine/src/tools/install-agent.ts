// The Clawtrate tool that installs an agent's program, as Install in the first run and in
// Settings › Providers does, with the same call (`agent.install`). It starts at once when the
// owner's own message began the run, else after a card. On Windows it always asks: there the maker's
// script may run where the PC's PowerShell runs none, so the card names the maker and the address
// before anything is downloaded. The call waits until the install has ended.
// A Stop, or the run's end, before the installer has begun means nothing is installed. Once it has
// begun a Stop ends only the wait, and the line in the task says how the install ended. On Windows
// its time limit and the engine's own end do end it.
import { z } from "zod";
import { INSTALL_CALL, INSTALL_WORDS, installKey } from "../agents/install-line.ts";
import { WINDOWS_INSTALLERS } from "../agents/install-windows.ts";
import { settingNotTheOwner } from "../setting-changes.ts";
import { ownersTurn } from "../turns/speaker.ts";
import type { BotAgent } from "../wire/frames.ts";
import { callScope } from "../wire/scopes.ts";
import { AGENT_NAMES } from "../wire/subscription-name.ts";
import { ask, heldToRun, runAsks } from "./change-setting.ts";
import {
  agentRow,
  called,
  opensSignIn,
  signInPlace,
  SUBSCRIPTION_REFUSALS,
} from "./subscriptions.ts";
import { defineTool, refuse, type ToolContext, type ToolPrograms } from "./tool.ts";

/** The agents a bot can install; the rest are the person's to set up. */
const INSTALLED_BY_BOTS = ["claude", "codex"] as const;
export const botInstalls = (agent: BotAgent): boolean =>
  INSTALLED_BY_BOTS.some((each) => each === agent);

export const INSTALL_TOOL_WORDS = {
  already: (program: string) => `${program} is on the bot's computer already.`,
  /** Told to a call whose run was stopped or ended before the installer began. */
  stopped: "This run was stopped or ended before the install began. Nothing was installed.",
  /** Told to one whose run was after it: the install goes on. */
  leftGoing: (program: string) =>
    `This run was stopped or ended while ${program} was being installed. The install goes on, and ` +
    "the task says how it ended.",
  lookFailed: (program: string) =>
    `Clawtrate couldn't look for ${program} on the bot's computer just now. Nothing was installed.`,
} as const;

/** How `agent` stands signed in, and who signs it in when it isn't; nothing where it is or isn't known. */
function signInNext(context: ToolContext, programs: ToolPrograms, agent: BotAgent): string {
  if (agentRow(programs, agent)?.state !== "not-signed-in") return "";
  if (opensSignIn(context, programs, { agent, id: agent }))
    return ` Open its sign-in page now with sign_in_agent, agent ${agent}.`;
  const place = signInPlace(programs, agent);
  return ` ${place[0]!.toUpperCase()}${place.slice(1)}.`;
}

export const installAgent = defineTool({
  name: "install_agent",
  description:
    "Installs an agent's program, claude (Claude Code) or codex (Codex), on the bot's computer with " +
    "its maker's own installer, as Install in Settings › Providers (called Subscriptions in the " +
    "iPhone app and older apps) does. Use it only when the person asks for it. It takes a few " +
    "minutes, and the call waits until it has ended. Clawtrate can't uninstall it, and once it has " +
    "begun a Stop doesn't end it. On Windows Clawtrate ends one that takes over 15 minutes, and " +
    "quitting Clawtrate there ends it too. In a run the person's own message didn't start, and " +
    "always on Windows, it asks them first. The task shows a line once it is installed. Its answer " +
    "says whether it is signed in, and whether to open its sign-in page with sign_in_agent in the " +
    "same turn, or why it wasn't installed.",
  input: {
    agent: z.enum(INSTALLED_BY_BOTS).describe("The agent to install: claude or codex."),
  },
  ownCard: true,
  title: ({ agent }) => AGENT_NAMES[agent],
  async run({ agent }, context) {
    const { programs, record, turnId, botId, taskId } = context;
    const program = AGENT_NAMES[agent];
    const failed = INSTALL_WORDS.failed;
    heldToRun(context);
    if (turnId === undefined || !record.view((state) => ownersTurn(state, turnId)))
      return refuse(settingNotTheOwner("Settings › Providers"));
    if (programs === undefined) return refuse(SUBSCRIPTION_REFUSALS.noPrograms);
    const already = () => ({
      text: INSTALL_TOOL_WORDS.already(program) + signInNext(context, programs, agent),
      existed: true as const,
    });
    // Looked at first, so nobody is asked about one that is there or can't be installed.
    await called(programs, "agents.look", {}, context.signal);
    // Another's install is theirs to say: this call would only be given its end.
    if (programs.isInstalling(agent)) return refuse(failed.busy(program));
    const row = agentRow(programs, agent);
    if (row === undefined) return refuse(failed["not-supported"](program));
    if (row.checkFailed !== undefined || row.state === "looking" || row.state === "unchecked")
      return refuse(INSTALL_TOOL_WORDS.lookFailed(program));
    if (row.state !== "not-found") return already();
    if (!row.canInstall) return refuse(failed["not-supported"](program));
    if (row.installUnfinished) return refuse(failed.unfinished(program));
    heldToRun(context);
    const script = WINDOWS_INSTALLERS[agent];
    const from = row.installCommand?.includes(script.url) ? script : undefined;
    if (
      from !== undefined ||
      context.checks?.asks(context) ||
      runAsks(context, callScope(INSTALL_CALL))
    )
      await ask(context, installKey(agent), { card: INSTALL_WORDS.card(program, from) });
    // One may have begun while the card was up.
    if (programs.isInstalling(agent)) return refuse(failed.busy(program));

    /** The line that says how it ended; the text of it. */
    const say = (
      ended: ({ signIn: string | undefined } | { failed: string }) & { pathChanged?: true },
    ): string => {
      const { receipt, events } = context.commit("agent.install.said", {
        ...{ botId, taskId, agent },
        ...ended,
      });
      return receipt.status === "refused"
        ? refuse(receipt.error ?? "Refused.")
        : String(events[0]!.payload.text);
    };
    const signIn = () => agentRow(programs, agent)?.state;
    /** Whether it ended well and the look after it couldn't tell whether the program is there. */
    const unchecked = () => {
      const seen = agentRow(programs, agent);
      return seen?.state === "unchecked" && seen.checkFailed !== "could-not-look";
    };
    // Watched before it begins, so no Stop falls between.
    const stop = new AbortController();
    const installer = { begun: false };
    const over = context
      .nextEvent(
        ({ kind, taskId: of, payload }) =>
          (kind === "task.deleted" && of === taskId) ||
          ((kind === "turn.stopping" || kind === "turn.ended") && payload.turnId === turnId),
      )
      .then((): undefined => void stop.abort());
    const installing = programs
      .installUnlessStopped(agent, stop.signal, () => {
        installer.begun = true;
      })
      .then((answered) => ("refused" in answered ? refuse(answered.refused) : answered.value));
    const answer = await context.waitsFor(Promise.race([installing, over]));
    if (answer === undefined && !installer.begun) {
      // Nothing of it starts now, unless a person pressed Install too: that one is theirs.
      void installing.catch(() => undefined);
      return refuse(INSTALL_TOOL_WORDS.stopped);
    }
    if (answer === undefined) {
      // One that ends with the engine, or whose task is gone by then, has nowhere to say it.
      void installing
        .then((ended) => {
          const { pathChanged } = ended;
          const more = pathChanged && { pathChanged };
          if (ended.result === "installed")
            say({ ...(unchecked() ? { failed: "unchecked" } : { signIn: signIn() }), ...more });
          else if (ended.result === "failed") say({ failed: ended.reason, ...more });
        })
        .catch(() => undefined);
      return refuse(INSTALL_TOOL_WORDS.leftGoing(program));
    }
    if (answer.result === "already") return already();
    const { pathChanged } = answer;
    const more = pathChanged ? INSTALL_WORDS.pathChanged(program) : "";
    if (answer.result === "failed") return refuse(failed[answer.reason](program) + more);
    if (unchecked()) return refuse(failed.unchecked(program) + more);
    const said = say({ signIn: signIn(), ...(pathChanged && { pathChanged }) });
    context.checks?.repaired(context, (bot) => bot.agent === agent);
    return `${said} The task shows a line saying so.${signInNext(context, programs, agent)}`;
  },
});
