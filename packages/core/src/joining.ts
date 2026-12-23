// A device that joins from the engine's own computer waits for a yes from a device already connected
// (`docs/engine-v2.md`). This device's own wait, after it gave its code (`ConnectionState.join`), and
// the devices that wait, as the engine shows them to a connection that may change settings
// (`ClawtrateState.joining`), with the command that answers one (`answerJoin`).

/** This device's wait for a yes, as the engine said it (`join.waiting`), and how it ended. */
export type JoinWait = {
  /** When the engine ends it if no answer came, in epoch milliseconds. */
  expiresAt: number;
  /** What the computer's administrator runs there to let it in with no yes, when the engine says. */
  command?: string;
  /**
   * `declined`: a no, or sharing turned off; `expired`: no answer in time (`join.ended`). `closed`:
   * its socket closed while it waited. Its code is used up either way. `nobody`: none started, as no
   * device there may say yes and its account isn't an administrator; its code is still good.
   */
  ended?: "declined" | "expired" | "closed" | "nobody";
  /**
   * How this device reached it, for the command's last word (`joinCommand`), set by the host: from
   * that computer itself or through SSH (`here`), on its local network, or at an address its owner
   * gave it. Absent at its own Tailscale address, and when that can't be told.
   */
  way?: "here" | "lan" | "own-address";
};

/** The administrator's command with what goes with the way this device came in. Never an address. */
export const joinCommand = ({ command, way }: JoinWait): string | undefined =>
  command && (way === "here" || way === "lan" ? `${command} --${way}` : command);

const PLAIN_PATH = /^[\w@%+=:,./-]+$/;
/** What a person doesn't see in a line of text, or that moves the rest of it. */
const HIDDEN = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u;
/**
 * Whether `command` is one an engine writes for its administrator (`servedCommand`): its launcher or
 * its program, and its home, each from `~` and quoted only where a shell needs it, on one line with
 * nothing hidden in it. Any other is not shown, and not copied.
 */
export function isAdministratorCommand(command: string): boolean {
  if (command.length > MAX_JOIN_COMMAND_CHARS || HIDDEN.test(command)) return false;
  const word = String.raw`~/([\w@%+=:,./-]+|'(?:[^']|'\\'')+')`;
  const [, ...typed] = new RegExp(`^sudo ${word} pair --home ${word}$`).exec(command) ?? [];
  if (typed.length === 0) return false;
  const paths = typed.map((each) => {
    if (!each.startsWith("'")) return each;
    const path = each.slice(1, -1).replaceAll(`'\\''`, "'");
    return PLAIN_PATH.test(path) ? "" : path;
  });
  return (
    paths.every((path) => path.split("/").every((part) => !["", ".", ".."].includes(part))) &&
    (paths[0] === ".local/bin/clawtrate-engine" ||
      paths[0]!.endsWith("/current/bin/clawtrate-engine"))
  );
}

/** A device that gave a code and waits for a yes. `name` is only what it calls itself. */
export type JoinRequest = {
  id: string;
  /** The code it gave: an app that asked for that code knows it. */
  codeId: string;
  name: string;
  askedAt: number;
  expiresAt: number;
};

/**
 * The devices that wait, the longest waiting first, and whether this connection may say yes. Any of
 * them may say no. `answered`: the last request answered, on any device: one that went without it
 * ended by itself. There while a device that joins would wait, though none does.
 */
export type Joining = {
  letIn: boolean;
  requests: JoinRequest[];
  answered?: { id: string; yes: boolean };
};

/** The most devices an engine keeps waiting at once (`MAX_WAITING_JOINS`). */
export const MAX_JOIN_REQUESTS = 5;
/** The longest administrator's command kept; a longer one is not kept. */
export const MAX_JOIN_COMMAND_CHARS = 1_024;

/** What a yes or a no came to: the engine's own words for a refusal, else failed. */
export type JoinAnswer =
  | { kind: "answered" }
  | { kind: "refused"; reason: string }
  | { kind: "failed" };
