// What an agent program's install by a bot (`install_agent`, #3873) says: the line in the bot's
// task once it ends, the card before it, and why one can't begin. The line is a setting's line
// (`Message.change`) with no Undo, as nothing here uninstalls a program: it names itself as what
// replaced it, so every app that knows such a line offers none.
import type { Command, Decider } from "../types.ts";
import {
  fullDiskLine,
  ROOM_THEN_AGAIN,
  type BotAgent,
  type SettingChange,
} from "../wire/frames.ts";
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

export const INSTALL_WORDS = {
  card: (program: string) =>
    `Install ${program} on the bot's computer? Clawtrate can't uninstall it.`,
  /** The line; `signIn` is what the look after the install found. */
  installed: (bot: string, program: string, signIn: string | undefined) =>
    `${bot} installed ${program}.` +
    (signIn === "not-signed-in"
      ? " It isn't signed in yet."
      : signIn === "ready"
        ? " It's signed in already."
        : ""),
  /** Said after any of these, where the answer says so (`InstallAnswer.pathLeft`). */
  pathLeft: (program: string) =>
    `${program}'s installer may have changed a Windows setting (PATH), and Clawtrate couldn't put ` +
    "it back. If a program isn't found in a new terminal, check PATH in Windows' settings.",
  /** Said to the bot, and in the task when the run was over before the install was. */
  failed: {
    "not-supported": (program) => `Clawtrate can't install ${program} on the bot's computer.`,
    unfinished: (program) =>
      `The last install of ${program} didn't finish. Only the person can restart it.`,
    busy: (program) => `${program} is already being installed.`,
    "cannot-start": (program) => `${program}'s installer couldn't be started.`,
    "download-failed": (program) =>
      `${program} didn't finish installing. The download didn't finish.`,
    "installer-failed": (program) =>
      `${program} didn't finish installing. Its installer stopped with an error.`,
    "still-not-found": (program) =>
      `The installer finished, but ${program} still isn't on the bot's computer.`,
    unchecked: (program) =>
      `The installer finished, but Clawtrate couldn't tell whether ${program} was installed.`,
    "not-genuine": (program) =>
      `Clawtrate couldn't confirm that the download is really ${program}, so it didn't run it.`,
    "blocked-by-policy": () =>
      "A security setting on this PC doesn't allow the installer. Whoever manages this PC can " +
      "change that.",
    "could-not-check": () =>
      "Clawtrate couldn't check whether this PC allows the installer, so it didn't run it. " +
      "Whoever manages this PC can help.",
    "check-too-long": () =>
      "Clawtrate couldn't finish checking the installer, so it didn't run it.",
    "as-administrator": () =>
      "Clawtrate doesn't run an installer as administrator. Quit Clawtrate and open it normally.",
    "path-unreadable": (program) =>
      "Clawtrate couldn't read a Windows setting it needs (PATH) on this PC, so it didn't " +
      `install ${program}.`,
    "disk-full": () => `${fullDiskLine(false)} ${ROOM_THEN_AGAIN}`,
    "too-long": (program) =>
      `${program} didn't finish installing. It took too long, so Clawtrate stopped its installer.`,
    "timed-out": (program) =>
      `Installing ${program} is taking longer than usual. It may still finish by itself.`,
  } satisfies Record<Failure, (program: string) => string>,
} as const;

const text = ({ payload }: Command, name: string): string | undefined =>
  typeof payload[name] === "string" ? payload[name] : undefined;

export const INSTALL_LINE_DECIDERS: Record<string, Decider> = {
  /**
   * The engine's, once an install the bot `botId` began from its task `taskId` ended, also after
   * the run that began it; no client sends it. Its line, and nothing else: `failed` is why it
   * didn't install, else `signIn` is the agent's state as the look after it found it. `pathLeft`
   * is the answer's.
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
              (command.payload.pathLeft === true ? ` ${INSTALL_WORDS.pathLeft(program)}` : ""),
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
