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
   * its socket closed while it waited. Its code is used up either way.
   */
  ended?: "declined" | "expired" | "closed";
};

/** A device that gave a code and waits for a yes. `name` is only what it calls itself. */
export type JoinRequest = {
  id: string;
  /** The code it gave: an app that asked for that code knows it. */
  codeId: string;
  name: string;
  askedAt: number;
  expiresAt: number;
};

/** The devices that wait, and whether this connection may say yes. Any of them may say no. */
export type Joining = { letIn: boolean; requests: JoinRequest[] };

/** The most devices an engine keeps waiting at once (`MAX_WAITING_JOINS`). */
export const MAX_JOIN_REQUESTS = 5;
/** The longest administrator's command kept; a longer one is not kept. */
export const MAX_JOIN_COMMAND_CHARS = 1_024;

/** What a yes or a no came to: the engine's own words for a refusal, else failed. */
export type JoinAnswer =
  | { kind: "answered" }
  | { kind: "refused"; reason: string }
  | { kind: "failed" };
