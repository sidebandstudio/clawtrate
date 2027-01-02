// How an ACP agent's program is found and started. What differs between agents is in its
// `AcpAgent`; the rest is the same for every one.

import { join } from "node:path";
import type {
  AgentModel,
  AskPart,
  OpenSessionInput,
  PermissionMode,
  ProgramLaunch,
  TurnFailure,
} from "../adapter.ts";
import {
  isProgram,
  launchedFile,
  launchedProgram,
  programOnPath,
  THESE_FILES,
  type WindowsFiles,
} from "../find.ts";
import { resolveOnWindows, THIS_HOST, windowsCommand, type LaunchHost } from "../codex/launch.ts";
import type { AskedFor, QuestionForm } from "./asks.ts";
import type { Setting, SettingName } from "./config.ts";
import type { PrintedSignIn } from "./device-sign-in.ts";
import type { LocalAccess, OwnFile } from "./local-access.ts";
import type { OpenCodeRule } from "./opencode-rules.ts";

/**
 * How a turn's text goes to a program that has commands of its own. Every agent says one:
 *
 * - `only`: the commands a turn may run, in lower case. A turn whose text starts with "/" and the
 *   name of any other, whatever its case and the space before it, is not sent, so a command a
 *   later version adds is refused until it is named here.
 * - `"words"`: every message is read as words. One whose first character is no letter and no digit
 *   has `WORDS_LEAD` before it.
 * - `asWritten`: a turn goes as it is, and why that is right for this program.
 */
export type OwnCommands =
  | { readonly only: readonly string[] }
  | "words"
  | { readonly asWritten: string };

/** The commands a turn may run in `agent`'s program; undefined for one that isn't held to a list. */
export const commandsSent = ({ ownCommands }: AcpAgent): readonly string[] | undefined =>
  typeof ownCommands === "object" && "only" in ownCommands ? ownCommands.only : undefined;

/** Whether `agent` reads every message as words: also one that says nothing of its commands. */
export const readsWords = ({ ownCommands }: AcpAgent): boolean => typeof ownCommands !== "object";

/** The line before a message to an agent that reads every one as words. */
export const WORDS_LEAD = "Message:\n";

/** Why a turn can't go on, and the words the program then puts in the reply for it. */
export interface SaidFailure {
  readonly failure: TurnFailure;
  readonly echo?: string;
}

/** One agent that speaks ACP: its program and what it does differently. */
export interface AcpAgent {
  /** The adapter's kind. */
  readonly kind: string;
  /** Its name in a message, such as an error's. */
  readonly name: string;
  /** Its program's name on the PATH. */
  readonly program: string;
  /** What starts the program as an ACP agent on its standard input and output. */
  readonly args: readonly string[];
  /**
   * Where the program is below `node_modules`, for one whose npm package is only that program. On
   * Windows it is then started itself where npm's or pnpm's own launcher leads to it: started
   * through `cmd.exe`, a stop would end `cmd.exe` alone and leave the program running.
   */
  readonly npmProgram?: readonly string[];
  /**
   * npm's own settings for every start of the program, a look's runs too: each variable, unless
   * the environment sets it, in any case, as npm reads its variables.
   */
  readonly npmSettings?: Readonly<Record<string, string>>;
  /** Variables of every start of the program, a look's runs too, whatever the environment says. */
  readonly everyStart?: Readonly<Record<string, string>>;
  /**
   * For a program that installs something of its own as it starts, which a look's short run doesn't
   * wait for: what keeps such a run from it (`shortRunEnv`). Never a bot's session. With a plugin
   * the person added, the runs wait for that and install what is missing, so all of them are as the
   * person set the program up.
   */
  readonly shortRun?: {
    /** The run that lists those plugins, and whether what it printed says there is none. */
    readonly plugins: {
      readonly args: readonly string[];
      readonly none: (stdout: string) => boolean;
    };
    /** npm's own setting: the run fetches nothing. */
    readonly npmOffline: string;
    /**
     * The variable of the folder the program keeps its locks in. A run that needs nothing of the
     * person's from there has one of the engine's own, `folder` in the one it runs in.
     */
    readonly state: { readonly variable: string; readonly folder: string };
  };
  /**
   * The variable the program reads its settings and sign-in folder from; none when it has no one
   * such folder, and then a session cannot be given a `home`.
   */
  readonly homeVariable?: string;
  /**
   * Whether the program keeps a conversation that a later start can load or resume. A session
   * still uses only what the program advertises when it starts.
   */
  readonly canResumeAfterRestart: boolean;
  /**
   * The environment that binds every model call of the program to `model`, for this process only;
   * undefined when `model` cannot be bound. An agent without one is not bound. `engineAsks`: the
   * engine's own tools it asks about itself, so the program doesn't. `theirs`: what the person's
   * own settings forbid (`rulesInForce`).
   */
  readonly bind?: (
    model: string,
    permissionMode?: PermissionMode,
    engineAsks?: readonly string[],
    theirs?: readonly OpenCodeRule[],
  ) => Readonly<Record<string, string>> | undefined;
  /**
   * The permission modes the binding holds the program to: given one, every call asks as it says,
   * whatever the person's settings or the folder's. None: the program asks as its own settings
   * say, and a session given a mode is refused.
   */
  readonly permissionModes?: readonly PermissionMode[];
  /** The systems where it offers no `ask` yet: there the mode is left out, and refused. */
  readonly asksNotOn?: readonly NodeJS.Platform[];
  /**
   * For a program that runs each conversation as one of several agents, offered as its session's
   * mode: for a permission mode, the one every prompt goes out in, set and confirmed before it, in
   * a conversation taken up again too. For another permission mode a conversation keeps the one it
   * is in, or goes on in the first the program offers once that one is gone.
   */
  readonly sessionModes?: Partial<Record<PermissionMode, string>>;
  /**
   * How such a program says which rules it runs that mode by: what is asked of it before every
   * prompt, and whether the answer says they are the ones the start's own variables, `env`, give.
   */
  readonly rulesInForce?: {
    /** The paths asked, for the conversation `id` in the folder `cwd`. */
    readonly paths: (cwd: string, id: string) => readonly string[];
    /**
     * One more, answered only once the program has loaded what the person added to it. It is asked
     * once and never broken off: the program can stop loading with it.
     */
    readonly loaded: (cwd: string) => string;
    /**
     * Whether they are, by their answers in that order, for the program as it was started, and
     * then what the bot does without there, `without`, said before the prompt; undefined where an
     * answer says nothing of it.
     * `theirs` is what the start was bound with; when the person's settings, as this start read
     * them, forbid something else, that: the program has to start again with it. `toolTwice`: they
     * can't be, with a tool of the person's under this name of the program's own.
     */
    readonly read: (
      answers: readonly unknown[],
      launch: Pick<ProgramLaunch, "cwd" | "env">,
      theirs: readonly OpenCodeRule[],
    ) =>
      | false
      | { readonly theirs: readonly OpenCodeRule[] }
      | { readonly without: readonly AskPart[] }
      | { readonly toolTwice: string }
      | undefined;
  };
  /**
   * For a program that goes on with a conversation in the folder it began in, whichever it is opened
   * for: what is asked of it once it took up the conversation `id`, and whether the answer names
   * another folder than `cwd`; undefined where it says nothing of one. One of another folder is left
   * as it is, and a new one takes its place.
   */
  readonly otherFolder?: {
    readonly path: (cwd: string, id: string) => string;
    readonly read: (answer: unknown, cwd: string) => boolean | undefined;
  };
  /**
   * For a program that answers a conversation it doesn't have as it does any other error: where it
   * is asked for the conversation `id`, and whether its answer with status 404 says it has none. A
   * new one takes its place then.
   */
  readonly gone?: {
    readonly path: (cwd: string, id: string) => string;
    readonly read: (answer: unknown) => boolean;
  };
  /**
   * For an agent held to a permission mode by how it starts rather than by a binding: for each mode
   * it offers, the arguments after `args` and the variables over the session's that start it so.
   */
  readonly modeLaunch?: Partial<
    Record<
      PermissionMode,
      { readonly args: readonly string[]; readonly env: Readonly<Record<string, string>> }
    >
  >;
  /** What becomes of a turn whose text could start with a command of the program's own. */
  readonly ownCommands: OwnCommands;
  /**
   * For a program that says in no answer why a turn couldn't go on, with only words in the reply
   * for it: its own event that says why as data.
   */
  readonly failureEvent?: {
    /** What the handshake asks for the event with, as the client's `_meta`. */
    readonly subscribe: Readonly<Record<string, unknown>>;
    /** The notification it comes as. */
    readonly method: string;
    /** The failure one event says, for a kind Clawtrate knows. */
    readonly read: (params: Record<string, unknown>) => SaidFailure | undefined;
  };
  /**
   * How a look reads the sign-in of a program with no command for it: by loading a conversation
   * that can't exist (`NO_CONVERSATION`). Refused with the protocol's auth-required code, it is
   * signed out; not found, signed in. Nothing is opened or kept.
   */
  readonly signInByLoad?: boolean;
  /**
   * A setup of the program's own, outside the person's settings, that it reads after the binding
   * and that can change where a call goes: its path, found by its name alone and never read; or
   * undefined when there is none.
   */
  readonly bindingOverride?: (
    env: Readonly<Record<string, string>>,
    host: LaunchHost,
  ) => string | undefined;
  /**
   * The program's major versions this adapter was proven on, as the program reports its version
   * in its handshake; a program reporting another, or none it can read, is not run. Not given:
   * any version runs.
   */
  readonly majors?: readonly number[];
  /**
   * For a program whose name another program can have: its version alone, read from what
   * `--version` printed, when that is said the way this program says it; undefined for anything
   * else. Its version is read first in each look and before each start of a session, and nothing
   * else of a program is run until it says its version so, at `from.runs` or later: a start fails
   * with `ProgramNotFoundError`, and a look finds no program. An agent with one has no sign-in the
   * engine starts (`signIn`, `deviceSignIn`), which isn't held to it. Not given: any program of the
   * name runs.
   */
  readonly ownVersion?: (stdout: string) => string | undefined;
  /**
   * The name the program gives itself in its handshake (`agentInfo.name`): one that gives another,
   * or none, is sent nothing more. Not given: any name.
   */
  readonly handshakeName?: string;
  /** The agent's own form of a question, read into questions; undefined for any other form. */
  readonly questionForm?: (request: unknown) => QuestionForm | undefined;
  /**
   * How a look reads whether the program is signed in: the arguments of one short run of it, and
   * either what its standard output says or, for a program that says it by how it ends, which
   * exit status says which. Not given: a look says nothing of its sign-in.
   */
  readonly signInList?:
    | {
        readonly args: readonly string[];
        /** Whether it lists any sign-in; undefined when its output can't be read as such a list. */
        readonly read: (stdout: string) => boolean | undefined;
      }
    | {
        readonly args: readonly string[];
        /**
         * The exit status that says it is signed in, and the one that says it isn't; any other
         * says neither. Nothing it prints is read or kept.
         */
        readonly exits: { readonly signedIn: number; readonly signedOut: number };
      };
  /**
   * The file its maker's installer puts the program in on Windows, from the session's environment;
   * undefined when that doesn't say. Looked at only when the PATH has none: an engine that was
   * running before the install doesn't get the PATH it changed. Not given: only the PATH is looked at.
   */
  readonly windowsInstall?: (env: Readonly<Record<string, string>>) => string | undefined;
  /**
   * The arguments of its own sign-in that opens its page in the browser of this computer and ends
   * by itself, with nothing asked in a terminal. Not given: it has none such.
   */
  readonly signIn?: readonly string[];
  /** Its sign-in that prints a page and a short code. Not given: it has none such. */
  readonly deviceSignIn?: PrintedSignIn;
  /** It keeps its sign-in in the system's key store, and asks in a terminal where there is none. */
  readonly keepsInKeyStore?: true;
  /**
   * How a look lists the models the program can run: the arguments of one short run of it, and
   * what its standard output says, read; undefined when it says nothing usable. Not given: a look
   * only finds the program.
   */
  /**
   * The arguments of one short run of the program that removes the conversation `id`, which a
   * look opened only to learn its default model; undefined for an id it won't pass on.
   */
  readonly removeConversation?: (id: string) => readonly string[] | undefined;
  readonly modelList?: {
    readonly args: readonly string[];
    readonly read: (stdout: string) => readonly AgentModel[] | undefined;
    /**
     * How a look learns which of them are the agent's own free ones, for an agent that has some:
     * one more short run, only when the list has a model `of` takes, and whether each model it
     * names is free, undefined where it doesn't say. It is the newer list: a model `of` takes that
     * it doesn't name is gone. A run that fails, or names none, says nothing of any.
     */
    readonly free?: {
      readonly of: (id: string) => boolean;
      readonly args: readonly string[];
      readonly read: (stdout: string) => ReadonlyMap<string, boolean | undefined>;
    };
  };
  /**
   * For an agent with no `modelList`: how a look reads its models from a session it opens with no
   * model, from what its model setting lists and names as current; undefined when that is nothing
   * usable. The same session tells a sign-in it needs: it is refused with the protocol's own code.
   * The look itself gives the current model the levels of the session's effort setting, `effort`
   * (`withEfforts`); a reader gives a model levels only where it knows the agent offers the same
   * levels on it, and those stand.
   */
  readonly sessionModels?: (
    values: readonly string[],
    current: string | undefined,
    effort?: Pick<Setting, "current" | "values">,
  ) => readonly AgentModel[] | undefined;
  /**
   * How long a session that opened with no model setting waits for one in a later
   * `config_option_update`: an agent that can answer before its model list has loaded. Not given:
   * a session opens with the settings its answer gives.
   */
  readonly modelSettingWaitMs?: number;
  /**
   * The ids the agent gives its settings by, read when it gives one with no category. Not given:
   * only a category names a setting.
   */
  readonly settingIds?: Partial<Record<SettingName, string>>;
  /**
   * The kinds of a permission request's options shown to the person; the agent's other options
   * are left out, never answered. Not given: every option it gives.
   */
  readonly permissionKinds?: readonly string[];
  /**
   * What a permission request's tool call runs, changes or opens, whole, for its card. Not given:
   * its title is shown.
   */
  readonly askedFor?: (call: Record<string, unknown>) => AskedFor;
  /**
   * For a program whose question about a file leaves out which, and that says it on its own port:
   * for a bot that asks before changes, the card says what stands there, and a question that names
   * no one file there is refused. Not given: such a question is shown by its title.
   */
  readonly openQuestion?: {
    /** Whether the question about `call` leaves out its file. */
    readonly needed: (call: Record<string, unknown>) => boolean;
    /** The paths asked, for the folder `cwd`. */
    readonly paths: (cwd: string) => readonly string[];
    /**
     * By their answers in that order, for the question about the call `callId` in the conversation
     * `id`: what the card `says`, or where the question is refused, if it is there at all.
     */
    readonly read: (
      answers: readonly unknown[],
      cwd: string,
      id: string,
      callId: string,
    ) => { readonly says?: string; readonly refuse?: string };
    /** What is sent there: a no, with what the bot is told. */
    readonly refusal: object;
  };
  /**
   * For a program that ends its run on a no with no reason, and takes one on its own port: where
   * its open questions stand for the folder `cwd`, where the one about the call `callId` in the
   * conversation `id` is refused by that answer, and what is sent there. Not given: it hears a no
   * over the protocol alone.
   */
  readonly saysNo?: {
    readonly path: (cwd: string) => string;
    readonly read: (answer: unknown, cwd: string, id: string, callId: string) => string | undefined;
    readonly refusal: object;
  };
  /**
   * For a program that says when its own free models are used up outside the protocol: what is
   * asked of it while a turn on one of those models is quiet. Not given: nothing is asked.
   */
  readonly freeLimit?: {
    /** Whether `model` is one of its own. */
    readonly of: (model: string) => boolean;
    /** The one path asked, for the conversations in the folder `cwd`. */
    readonly path: (cwd: string) => string;
    /** What the answer says of the conversation `id`; undefined unless its turn can't go on. */
    readonly read: (answer: unknown, id: string, now: number) => FreeLimit | undefined;
  };
  /**
   * What each start of the program gets of its own: the arguments after `args`, and the variables
   * over the session's, `env`. Not given: every start is the same.
   */
  readonly ownStart?: (given: {
    readonly access: LocalAccess;
    readonly env: Readonly<Record<string, string>>;
    readonly permissionMode?: PermissionMode | undefined;
    /** Where this start's `ownFile` is. */
    readonly file?: string;
  }) => {
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string>>;
  };
  /** A program each start gets of its own, gone when it ends; undefined when it needs none. */
  readonly ownFile?: (
    input: Pick<OpenSessionInput, "env" | "permissionMode">,
    host: LaunchHost,
  ) => OwnFile | undefined;
  /**
   * For a program that runs nothing it asked about before the answer: a turn ends when such a call
   * goes on while its question is still open. Not given: the turn goes on.
   */
  readonly waitsForAnswer?: true;
  /**
   * The first version that runs here, and the first that runs a session that asks before changes
   * and takes all of `ownStart`. The program's version is read before each start of a program
   * with `ownStart` or `ownVersion`. Not given: none is read.
   */
  readonly from?: { readonly runs: string; readonly asks: string };
  /**
   * How the program is started for one question (`askOnce`) so it has no tools at all: no files,
   * commands, network, tool servers, plugins or hooks, whatever the person's own settings say. Set
   * only where its own settings are shown to hold it so; "asks first" is never a stand-in. Not
   * given: the agent can't be asked a question. Whatever it says, the question's session offers no
   * tool server or client capability, and ends at the first tool call or request the agent makes.
   */
  readonly ask?: {
    /** The arguments after `args`. */
    readonly args: readonly string[];
    /** The variables over the question's environment. */
    readonly env: Readonly<Record<string, string>>;
    /**
     * For a program held to a model by its environment: the variables that hold every call of
     * this process to `model` with no tools; undefined when it can't be held so.
     */
    readonly bind?: (model: string) => Readonly<Record<string, string>> | undefined;
  };
}

/** Whether `env` sets npm's variable `name`, which npm reads in any case. */
export const setsForNpm = (env: Readonly<Record<string, string>>, name: string): boolean =>
  Object.keys(env).some((key) => key.toLowerCase() === name);

/**
 * The environment of a look's short run of `agent` (`AcpAgent.shortRun`), over `env`; with `cwd`,
 * for one that has a state folder of the engine's own there. That folder never goes without
 * `npmOffline`: two runs would then install into one folder and not see each other's lock.
 */
export function shortRunEnv(
  { shortRun }: AcpAgent,
  env: Readonly<Record<string, string>>,
  cwd?: string,
): Readonly<Record<string, string>> {
  if (shortRun === undefined) return env;
  const { npmOffline, state } = shortRun;
  const own = {
    [npmOffline]: "true",
    ...(cwd !== undefined && { [state.variable]: join(cwd, state.folder) }),
  };
  const names = new Set(Object.keys(own).map((name) => name.toLowerCase()));
  // npm reads its variables in any case, and the last one counts.
  const rest = Object.entries(env).filter(([name]) => !names.has(name.toLowerCase()));
  return { ...Object.fromEntries(rest), ...own };
}

/** The program's own free models are used up: `until` when, in milliseconds since the epoch. */
export interface FreeLimit {
  readonly until?: number;
}

/**
 * The agent's program: `programPath` alone when it is given, or the first on the session's PATH,
 * then, on Windows, where its installer puts it (`windowsInstall`); undefined when none. On
 * Windows, a launcher that only starts the program is followed to it (`npmProgram`). Any other is
 * started as it is: it can set something up first, or start another program.
 */
export async function findAcpProgram(
  agent: AcpAgent,
  env: Readonly<Record<string, string>>,
  programPath?: string,
  host: LaunchHost = THIS_HOST,
  files: WindowsFiles = THESE_FILES,
): Promise<string | undefined> {
  if (host.platform === "win32") {
    const resolved = resolveOnWindows(programPath ?? agent.program, env, host);
    if (host.exists(resolved)) {
      const { npmProgram } = agent;
      return (npmProgram && (await launchedProgram(resolved, npmProgram, files))) ?? resolved;
    }
    const installed = programPath === undefined ? agent.windowsInstall?.(env) : undefined;
    return installed !== undefined && host.exists(installed) ? installed : undefined;
  }
  if (programPath !== undefined) return (await isProgram(programPath)) ? programPath : undefined;
  return programOnPath(agent.program, env);
}

/**
 * On Windows, the file of the copy `findAcpProgram` found: npm's or pnpm's launcher followed to the
 * package's own file, a program or a Node script.
 */
export async function acpFileOnWindows(
  found: string,
  files: WindowsFiles = THESE_FILES,
): Promise<string> {
  if (!/\.cmd$/iu.test(found)) return found;
  return (await launchedFile(found, "script", files))?.real ?? found;
}

/**
 * The program found by `findAcpProgram`, started as an ACP agent in the session's folder with the
 * session's environment. A `home` is set only through the agent's own variable; one it has none
 * for is refused, never guessed.
 */
export function acpLaunch(
  agent: AcpAgent,
  program: string,
  input: Pick<OpenSessionInput, "cwd" | "env" | "home">,
  host: LaunchHost = THIS_HOST,
): ProgramLaunch {
  const env: Record<string, string> = { ...input.env, ...agent.everyStart };
  for (const [name, value] of Object.entries(agent.npmSettings ?? {}))
    if (!setsForNpm(input.env, name)) env[name] = value;
  if (input.home !== undefined) {
    if (agent.homeVariable === undefined)
      throw new Error(`${agent.name} has no setting for a folder of its own`);
    env[agent.homeVariable] = input.home;
  }
  for (const [name, value] of Object.entries(env)) {
    if (name.includes("\0") || value.includes("\0"))
      throw new Error(`the environment variable ${name.replaceAll("\0", "")} holds a NUL byte`);
  }
  if (program.includes("\0") || input.cwd.includes("\0"))
    throw new Error("the program or its folder holds a NUL byte");
  if (host.platform !== "win32") return { command: program, args: agent.args, cwd: input.cwd, env };
  return { ...windowsCommand(program, agent.args, env), cwd: input.cwd, env };
}
