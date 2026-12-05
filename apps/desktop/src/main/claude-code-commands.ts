// A bot on the person's Claude plan through Claude Code on this Mac (#1657), answered on the desktop
// host: whether Claude Code is installed and signed in (only the host can ask a program on this
// Mac, `setup/claude-code.ts`), the move that points one bot at it, a bot made on the plan
// (first-bot setup, New bot), its Undo, and which moves of this host's making stand. Each is
// answered only where this host can look (the packaged Mac app's local connect), only for the
// app's own page, and only while it is connected now to a gateway proven to be on this Mac
// (`gatewayOnThisMac`, local connect's proof of the socket), checked at entry and again after
// every wait; the client asks the same guard right before each write it sends. The check is
// always a value, never a rejection, and only `ClaudeCodeCheck` crosses back. The move is kept
// here, by an id of the host's own: Undo names that id and nothing else, so it can only put back
// what this host moved, on the gateway it moved it on, and the page draws Undo only from what the
// host says stands.

import {
  MAX_CLAUDE_CODE_MOVES,
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type ClaudeCodeChange,
  type ClaudeCodeCheck,
  type ClaudeCodeHooks,
  type ClaudeCodeMade,
  type ClaudeCodeMove,
  type ClaudeCodeUndo,
  type ConnectionState,
  type CreatedBot,
  type GatewayStamp,
} from "@clawtrate/core";
import { randomUUID } from "node:crypto";

export type ClaudeCodeCommand = Extract<
  BridgeCommand,
  {
    type:
      | "checkClaudeCode"
      | "useClaudeCode"
      | "undoClaudeCode"
      | "claudeCodeMoves"
      | "createClaudeCodeBot";
  }
>;

export const isClaudeCodeCommand = (command: BridgeCommand): command is ClaudeCodeCommand =>
  command.type === "checkClaudeCode" ||
  command.type === "useClaudeCode" ||
  command.type === "undoClaudeCode" ||
  command.type === "claudeCodeMoves" ||
  command.type === "createClaudeCodeBot";

const UNAVAILABLE: ClaudeCodeCheck = { status: "unavailable", version: null, plan: null };
/** The words a refused move or Undo carries: the same as the page's for a host that can't look. */
export const ELSEWHERE = "This works in Clawtrate for Mac, for a gateway on the same Mac.";
/** The words a move is refused with when this host's check finds no plan right before it. */
export const NO_PLAN_NOW =
  "Claude Code on this Mac isn't signed in to a Claude plan now, so the bot wasn't pointed at it. Check again.";
/** The words a bot made on the plan is refused with when this host's check finds no plan first. */
export const NO_PLAN_NOW_MADE =
  "Claude Code on this Mac isn't signed in to a Claude plan now, so no bot was made. Check again.";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What the host needs of the client for a move and its Undo. */
export type ClaudeCodeClient = {
  readonly state: { connection: ConnectionState };
  /** Connected now to a gateway whose sockets local connect proved are on this Mac. */
  gatewayOnThisMac(): boolean;
  useClaudeCode(
    botId: string,
    stamp: GatewayStamp,
    hooks: ClaudeCodeHooks,
  ): Promise<{ change: ClaudeCodeChange; applied: "yes" | "no" | "unknown" }>;
  undoClaudeCode(
    change: ClaudeCodeChange,
    stamp: GatewayStamp,
    hooks: Pick<ClaudeCodeHooks, "guard">,
  ): Promise<ClaudeCodeUndo>;
  createClaudeCodeBot(
    input: { name: string; avatar: string | null; job?: string },
    stamp: GatewayStamp,
    hooks: ClaudeCodeHooks,
  ): Promise<CreatedBot>;
};

type Kept = { change: ClaudeCodeChange; gatewayId: string; move: ClaudeCodeMove };

/**
 * The host's own record of each move, by its id, so Undo puts back only what this host moved, on
 * the gateway it moved it on, and a page that left and came back finds it. At most
 * `MAX_CLAUDE_CODE_MOVES`.
 */
export class ClaudeCodeMoves {
  private readonly moves = new Map<string, Kept>();
  /** Every move and Undo still going, settled or not: asking what stands waits for them. */
  private going: Promise<void> = Promise.resolve();
  private readonly newId: () => string;

  constructor(newId: () => string = randomUUID) {
    this.newId = newId;
  }

  add(kept: Omit<Kept, "move"> & { move: Omit<ClaudeCodeMove, "id"> }): ClaudeCodeMove {
    const move = { ...kept.move, id: this.newId() };
    this.moves.set(move.id, { ...kept, move });
    while (this.moves.size > MAX_CLAUDE_CODE_MOVES)
      this.moves.delete(this.moves.keys().next().value!);
    return move;
  }

  get(id: string): Kept | undefined {
    return this.moves.get(id);
  }

  forget(id: string): void {
    this.moves.delete(id);
  }

  /** The moves kept on that gateway, the latest for each bot, oldest first. */
  standing(gatewayId: string): ClaudeCodeMove[] {
    const latest = new Map<string, ClaudeCodeMove>();
    for (const kept of this.moves.values())
      if (kept.gatewayId === gatewayId) {
        latest.delete(kept.change.botId);
        latest.set(kept.change.botId, kept.move);
      }
    return [...latest.values()];
  }

  /** Runs `work` as a move or Undo: `settled` waits for it. */
  during<T>(work: () => Promise<T>): Promise<T> {
    const going = work();
    // Settled to nothing: what is waited for keeps no answer.
    this.going = Promise.all([this.going, going.catch(() => {})]).then(() => {});
    return going;
  }

  /** Once no move or Undo is going, one started meanwhile included. */
  async settled(): Promise<void> {
    for (let last; last !== this.going;) await (last = this.going);
  }
}

export type ClaudeCodeHost = {
  /** The check on this Mac: null where this host can't look (not the packaged Mac app). */
  check: (() => Promise<ClaudeCodeCheck>) | null;
  client: ClaudeCodeClient;
  moves: ClaudeCodeMoves;
};

/**
 * One of the four, for the page `caller` says is still the app's own. The check answers
 * `unavailable` wherever it can't look, and for a connection or a page that changed while it
 * looked. The move, its Undo and what stands are answered only while this host can look and is
 * connected now to a gateway proven on this Mac, the one and the target `stamp` names, for the
 * same page: checked at entry and after every wait; refused (`ELSEWHERE`) or, for what stands,
 * none otherwise. A move is made only while this host's own check, right before it, finds Claude
 * Code signed in to a plan (`NO_PLAN_NOW`). A bot is made on the plan only so too
 * (`NO_PLAN_NOW_MADE`), and moved only once it was made whole, as any bot is: the plan found and
 * the context checked again; a made bot that isn't moved keeps its result, with why.
 */
export async function answerClaudeCodeCommand(
  command: ClaudeCodeCommand,
  host: ClaudeCodeHost,
  caller: () => boolean,
): Promise<ClaudeCodeCheck | ClaudeCodeMove | ClaudeCodeMove[] | ClaudeCodeMade | ClaudeCodeUndo> {
  const here = () => host.check !== null && host.client.gatewayOnThisMac() && caller();
  if (command.type === "checkClaudeCode") {
    if (!host.check || !here()) return UNAVAILABLE;
    // The answer is for the connection and the page it was asked for: either changed since, and
    // it is for none.
    const { gatewayUrl, gatewayId, target } = host.client.state.connection;
    const same = () => {
      const now = host.client.state.connection;
      return (
        here() &&
        now.gatewayUrl === gatewayUrl &&
        now.gatewayId === gatewayId &&
        now.target === target
      );
    };
    try {
      const answer = await host.check();
      return same() ? answer : UNAVAILABLE;
    } catch {
      return same() ? { status: "unknown", version: null, plan: null } : UNAVAILABLE;
    }
  }
  // Only for a gateway that has named itself: what Undo is held to.
  const gatewayId = command.stamp.gatewayId;
  const stillHere = () =>
    here() && sameStamp(gatewayStamp(host.client.state.connection), command.stamp);
  if (command.type === "claudeCodeMoves") {
    if (gatewayId === null || !stillHere()) return [];
    await host.moves.settled();
    return stillHere() ? host.moves.standing(gatewayId) : [];
  }
  if (gatewayId === null || !stillHere()) throw new Error(ELSEWHERE);
  // Asked by the client right before each request goes out, after every wait of its own: the
  // context gone, nothing further is sent.
  const guard = () => {
    if (!stillHere()) throw new Error(ELSEWHERE);
  };
  /** The plan found by this host's own check now, in this context before and after; else why. */
  const planNow = async (refused: string) => {
    guard();
    const found = await host.check!().catch(() => null);
    guard();
    if (found?.status !== "plan") throw new Error(refused);
    return found.plan;
  };
  const move = async (botId: string): Promise<ClaudeCodeMove> => {
    let plan: ClaudeCodeMove["plan"] = null;
    // The plan found after the client's catalog read, right before the write.
    const ready = async () => void (plan = await planNow(NO_PLAN_NOW));
    const { change, applied } = await host.client.useClaudeCode(botId, command.stamp, {
      guard,
      ready,
    });
    // Kept from here on, whatever happens next, so Undo stays.
    const kept = host.moves.add({
      change,
      gatewayId,
      move: { botId: change.botId, applied, plan },
    });
    if (!stillHere()) throw new Error(ELSEWHERE);
    return kept;
  };
  if (command.type === "useClaudeCode") return host.moves.during(() => move(command.botId));
  if (command.type === "createClaudeCodeBot") {
    const { name, avatar, job, stamp } = command;
    return host.moves.during(async (): Promise<ClaudeCodeMade> => {
      const input = { name, avatar, ...(job === undefined ? {} : { job }) };
      const { botId, missing } = await host.client.createClaudeCodeBot(input, stamp, {
        guard,
        ready: async () => void (await planNow(NO_PLAN_NOW_MADE)),
      });
      // A bot not made whole is left to New bot's own Finish, unmoved.
      if (missing.length > 0) return { botId, missing, move: null, notMoved: null };
      try {
        return { botId, missing, move: await move(botId), notMoved: null };
      } catch (error) {
        return { botId, missing, move: null, notMoved: message(error) };
      }
    });
  }
  const kept = host.moves.get(command.id);
  if (!kept || kept.gatewayId !== gatewayId)
    throw new Error("This change wasn't made here, so there's nothing of it to put back.");
  return host.moves.during(async () => {
    const undone = await host.client.undoClaudeCode(kept.change, command.stamp, { guard });
    if (undone.restored) host.moves.forget(command.id);
    if (!stillHere()) throw new Error(ELSEWHERE);
    return undone;
  });
}
