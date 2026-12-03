// A bot on the person's Claude plan through Claude Code on this Mac (#1657), answered on the desktop
// host: whether Claude Code is installed and signed in (only the host can ask a program on this
// Mac, `setup/claude-code.ts`), the move that points one bot at it, and its Undo. Each is answered
// only where this host can look (the packaged Mac app's local connect), only for the app's own
// page, and only while it is connected now to a gateway on this Mac, the one whose bots Claude Code
// here can serve. The check is always a value, never a rejection, and only `ClaudeCodeCheck`
// crosses back. The move is kept here, by an id of the host's own: Undo names that id and nothing
// else, so it can only put back what this host moved, on the gateway it moved it on. First-bot
// setup and New bot make a bot on the plan the same way: only once this host's own check finds
// Claude Code signed in to a plan, then the move and its first reply as for any bot.

import {
  labelInUse,
  MAX_CLAUDE_CODE_MOVES,
  REPLY_CHECK_LABEL_TRIES,
  REPLY_CHECK_TEXT,
  replyCheckLabel,
  type BridgeCommand,
  type ClaudeCodeChange,
  type ClaudeCodeCheck,
  type ClaudeCodeMade,
  type ClaudeCodeMove,
  type ClaudeCodeUndo,
  type ConnectionState,
  type GatewayStamp,
} from "@clawtrate/core";
import { randomUUID } from "node:crypto";

export type ClaudeCodeCommand = Extract<
  BridgeCommand,
  { type: "checkClaudeCode" | "useClaudeCode" | "undoClaudeCode" | "createClaudeCodeBot" }
>;

export const isClaudeCodeCommand = (command: BridgeCommand): command is ClaudeCodeCommand =>
  command.type === "checkClaudeCode" ||
  command.type === "useClaudeCode" ||
  command.type === "undoClaudeCode" ||
  command.type === "createClaudeCodeBot";

/** A gateway address on this Mac: loopback, by its name or its number. */
export function onThisMac(gatewayUrl: string | null): boolean {
  if (!gatewayUrl) return false;
  try {
    const url = new URL(gatewayUrl);
    return (
      (url.protocol === "ws:" || url.protocol === "wss:") &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

/** Connected now to a gateway on this Mac: a remembered address while disconnected isn't. */
export const connectedHere = (connection: Pick<ConnectionState, "status" | "gatewayUrl">) =>
  connection.status === "connected" && onThisMac(connection.gatewayUrl);

const UNAVAILABLE: ClaudeCodeCheck = { status: "unavailable", version: null, plan: null };
/** The words a refused move or Undo carries: the same as the page's for a host that can't look. */
export const ELSEWHERE = "This works in Clawtrate for Mac, for a gateway on the same Mac.";
/** The words a bot made on the plan is refused with, when this host's check finds no plan now. */
export const NO_PLAN_NOW =
  "Claude Code on this Mac isn't signed in to a Claude plan now, so no bot was made. Check again.";

/** What the host needs of the client for a move, its first reply and its Undo. */
export type ClaudeCodeClient = {
  readonly state: { connection: ConnectionState };
  useClaudeCode(
    botId: string,
    stamp: GatewayStamp,
  ): Promise<{ change: ClaudeCodeChange; applied: "yes" | "no" | "unknown" }>;
  undoClaudeCode(
    change: ClaudeCodeChange,
    stamp: GatewayStamp,
  ): Promise<{ kept: Array<"model" | "runtime">; restored: boolean }>;
  createTaskAsked(
    botId: string,
    text: string,
    options: { label: string },
  ): Promise<{ key: string; runId: string }>;
  createClaudeCodeBot(
    input: { name: string; avatar: string | null; job?: string },
    stamp: GatewayStamp,
  ): Promise<{ botId: string; missing: ClaudeCodeMade["missing"] }>;
};

type Kept = { change: ClaudeCodeChange; gatewayId: string };

/**
 * The host's own record of each move, by its id, so Undo puts back only what this host moved, on
 * the gateway it moved it on. At most `MAX_CLAUDE_CODE_MOVES`.
 */
export class ClaudeCodeMoves {
  private readonly moves = new Map<string, Kept>();
  private readonly newId: () => string;

  constructor(newId: () => string = randomUUID) {
    this.newId = newId;
  }

  add(kept: Kept): string {
    const id = this.newId();
    this.moves.set(id, kept);
    while (this.moves.size > MAX_CLAUDE_CODE_MOVES)
      this.moves.delete(this.moves.keys().next().value!);
    return id;
  }

  get(id: string): Kept | undefined {
    return this.moves.get(id);
  }

  forget(id: string): void {
    this.moves.delete(id);
  }
}

export type ClaudeCodeHost = {
  /** The check on this Mac: null where this host can't look (not the packaged Mac app). */
  check: (() => Promise<ClaudeCodeCheck>) | null;
  client: ClaudeCodeClient;
  moves: ClaudeCodeMoves;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The move of one bot onto Claude Code, kept here for Undo whatever happens next, and its first
 * reply, asked only once the gateway runs the bot on Claude Code, on the same gateway, still
 * connected here.
 */
async function moveAndAsk(
  host: ClaudeCodeHost,
  here: () => boolean,
  botId: string,
  stamp: GatewayStamp,
  gatewayId: string,
): Promise<ClaudeCodeMove> {
  const { change, applied } = await host.client.useClaudeCode(botId, stamp);
  const id = host.moves.add({ change, gatewayId });
  const move: ClaudeCodeMove = {
    id,
    botId: change.botId,
    applied,
    key: null,
    runId: null,
    askError: null,
  };
  if (applied !== "yes") return move;
  // Under the first name no other task of the bot has: a bot moved before has the first.
  for (let attempt = 1; ; attempt++) {
    if (!here() || host.client.state.connection.gatewayId !== gatewayId)
      return { ...move, askError: ELSEWHERE };
    try {
      // The run its message starts is the only one whose reply counts.
      const { key, runId } = await host.client.createTaskAsked(change.botId, REPLY_CHECK_TEXT, {
        label: replyCheckLabel(attempt),
      });
      return { ...move, key, runId };
    } catch (error) {
      if (labelInUse(error) && attempt < REPLY_CHECK_LABEL_TRIES) continue;
      return { ...move, askError: message(error) };
    }
  }
}

/**
 * One of the four, for the page `caller` says is still the app's own. The check answers
 * `unavailable` wherever it can't look. The move, its Undo and a bot made on the plan are refused
 * (`ELSEWHERE`) unless this host can look and is connected now to a gateway on this Mac, the one
 * `stamp` names. A bot is made on the plan only while this host's own check finds Claude Code
 * signed in to a plan (`NO_PLAN_NOW`), and moved only once it was made whole.
 */
export async function answerClaudeCodeCommand(
  command: ClaudeCodeCommand,
  host: ClaudeCodeHost,
  caller: () => boolean,
): Promise<ClaudeCodeCheck | ClaudeCodeMove | ClaudeCodeUndo | ClaudeCodeMade> {
  const here = () => host.check !== null && connectedHere(host.client.state.connection);
  if (command.type === "checkClaudeCode") {
    if (!host.check || !here() || !caller()) return UNAVAILABLE;
    try {
      const answer = await host.check();
      return caller() ? answer : UNAVAILABLE;
    } catch {
      return { status: "unknown", version: null, plan: null };
    }
  }
  // Only for a gateway that has named itself: what Undo is held to.
  const gatewayId = command.stamp.gatewayId;
  if (!here() || !caller() || gatewayId === null) throw new Error(ELSEWHERE);
  if (command.type === "useClaudeCode")
    return moveAndAsk(host, here, command.botId, command.stamp, gatewayId);
  if (command.type === "createClaudeCodeBot") {
    const found = await host.check!().catch(() => null);
    if (found?.status !== "plan") throw new Error(NO_PLAN_NOW);
    if (!here() || !caller() || host.client.state.connection.gatewayId !== gatewayId)
      throw new Error(ELSEWHERE);
    const { botId, missing } = await host.client.createClaudeCodeBot(
      {
        name: command.name,
        avatar: command.avatar,
        ...(command.job === undefined ? {} : { job: command.job }),
      },
      command.stamp,
    );
    // A bot not made whole is left to New bot's own Finish, unmoved.
    if (missing.length > 0) return { botId, missing, move: null };
    if (!here() || host.client.state.connection.gatewayId !== gatewayId)
      return { botId, missing, move: null };
    return { botId, missing, move: await moveAndAsk(host, here, botId, command.stamp, gatewayId) };
  }
  const kept = host.moves.get(command.id);
  if (!kept || kept.gatewayId !== gatewayId)
    throw new Error("This change wasn't made here, so there's nothing of it to put back.");
  const undone = await host.client.undoClaudeCode(kept.change, command.stamp);
  if (undone.restored) host.moves.forget(command.id);
  return undone;
}
