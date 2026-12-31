// What an agent program's install by a bot (`install_agent`, #3873) says: the line in the bot's
// task once it ends, the card before it, and why one can't begin. The line is a setting's line
// (`Message.change`) with no Undo, as nothing here uninstalls a program: it names itself as what
// replaced it, so every app that knows such a line offers none.
import type { Command, Decider } from "../types.ts";
import type { BotAgent, SettingChange } from "../wire/frames.ts";
import { AGENT_NAMES } from "../wire/subscription-name.ts";
import type { InstallAnswer } from "./setup.ts";

/** The person's own call for it, whose scope is the right its card needs. */
export const INSTALL_CALL = "agent.install";

/** Its key on the line and the card is this and the agent: "agent-install:codex". */
const SETTING = "agent-install:";
export const installKey = (agent: BotAgent): string => `${SETTING}${agent}`;
export const isInstallKey = (key: string): boolean => key.startsWith(SETTING);

/** `unchecked`: the installer finished, and the look after it didn't, so it isn't known to be there. */
type Failure = Extract<InstallAnswer, { result: "failed" }>["reason"] | "unchecked";

/** Where a person installs an agent's program themselves: Providers lists only the ones there. */
const COMPUTERS = "Settings › Computers";
const ROW = "under What your bots run on";
const PLACE = `${COMPUTERS}, ${ROW}`;

export const INSTALL_WORDS = {
  /** `from`, on Windows: whose installer is downloaded and run, and from where. */
  card: (program: string, from?: { maker: string; url: string; onPath?: true }) =>
    `Install ${program} on the bot's computer? ` +
    (from === undefined
      ? ""
      : `This downloads and runs ${from.maker}'s own installer from ${from.url}. ` +
        (from.onPath
          ? `It adds ${program}'s folder to your PATH, so ${program.toLowerCase()} works in a terminal. `
          : "")) +
    "Clawtrate can't uninstall it.",
  /** The line; `signIn` is what the look after the install found. */
  installed: (bot: string, program: string, signIn: string | undefined) =>
    `${bot} installed ${program}.` +
    (signIn === "not-signed-in"
      ? " It isn't signed in yet."
      : signIn === "ready"
        ? " It's signed in already."
        : ""),
  /** After either, on Windows: which of the two it was can't be told. */
  pathChanged: (program: string) =>
    ` ${program}'s installer or another program changed the PATH on the bot's computer. ` +
    "Clawtrate left it as it is.",
  /** Said to the bot, and in the task when the run was over before the install was. */
  failed: {
    "not-supported": (program) =>
      `Clawtrate can't install ${program} on the bot's computer. ${COMPUTERS} shows how to do ` +
      `it, ${ROW}.`,
    unfinished: (program) =>
      `The last install of ${program} didn't finish. Start it again in ${PLACE}.`,
    busy: (program) =>
      `${program} is being installed already. Look again in a few minutes, in ${PLACE}.`,
    "cannot-start": (program) => `${program}'s installer couldn't be started.`,
    "download-failed": (program) =>
      `${program} didn't finish installing. The download didn't finish.`,
    "installer-failed": (program) =>
      `${program} didn't finish installing. Its installer stopped with an error.`,
    "still-not-found": (program) =>
      `The installer finished, but ${program} still isn't on the bot's computer.`,
    unchecked: (program) =>
      `The installer finished. Clawtrate couldn't check whether ${program} is there. Look in ` +
      `${PLACE}.`,
    "timed-out": (program) =>
      `Installing ${program} is taking longer than usual. It may still finish by itself.`,
    "too-long": (program) =>
      `${program} didn't finish installing. It took too long, so Clawtrate stopped it. ` +
      `Files it had downloaded may still be on the bot's computer.`,
    "blocked-by-policy": (program) =>
      `A security setting on the bot's computer didn't let ${program}'s installer run. ` +
      `${COMPUTERS} shows ${program}'s own command, ${ROW}.`,
    "path-refused": (program) =>
      `Clawtrate couldn't add ${program}'s folder to the PATH on the bot's computer, so nothing ` +
      `was installed. ${COMPUTERS} shows ${program}'s own command, ${ROW}.`,
    "as-administrator": (program) =>
      `Clawtrate has administrator rights on the bot's computer, and it doesn't run ` +
      `${program}'s installer with them. ${COMPUTERS} shows ${program}'s own command, ${ROW}.`,
  } satisfies Record<Failure, (program: string) => string>,
} as const;

const text = ({ payload }: Command, name: string): string | undefined =>
  typeof payload[name] === "string" ? payload[name] : undefined;

export const INSTALL_LINE_DECIDERS: Record<string, Decider> = {
  /**
   * The engine's, once an install the bot `botId` began from its task `taskId` ended, also after
   * the run that began it; no client sends it. Its line, and nothing else: `failed` is why it
   * didn't install, else `signIn` is the agent's state as the look after it found it. With
   * `pathChanged` it says that too.
   */
  "agent.install.said"(state, command, newId) {
    const bot = state.bot(text(command, "botId") ?? "");
    const task = state.task(text(command, "taskId") ?? "");
    const agent = text(command, "agent");
    if (bot === undefined || task?.botId !== bot.id) {
      return { refused: "That task is not the bot's." };
    }
    if (agent === undefined || !Object.hasOwn(AGENT_NAMES, agent)) {
      return { refused: "That is not an agent." };
    }
    const program = AGENT_NAMES[agent as BotAgent];
    const failed = text(command, "failed") as Failure | undefined;
    const change: SettingChange = {
      changeId: command.id,
      setting: installKey(agent as BotAgent),
      botId: bot.id,
      from: null,
      to: failed ?? "installed",
      undone: false,
      replacedBy: command.id,
    };
    return {
      events: [
        {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId: newId(),
            role: "system",
            text:
              (failed === undefined
                ? INSTALL_WORDS.installed(bot.name, program, text(command, "signIn"))
                : INSTALL_WORDS.failed[failed](program)) +
              (command.payload.pathChanged === true ? INSTALL_WORDS.pathChanged(program) : ""),
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
            change,
          },
        },
      ],
      effects: [],
    };
  },
};
