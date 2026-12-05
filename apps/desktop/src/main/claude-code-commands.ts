// A bot on the person's Claude plan through Claude Code on this Mac (#1657), answered on the desktop
// host: whether Claude Code is installed and signed in (only the host can ask a program on this
// Mac, `setup/claude-code.ts`), the move that points one bot at it, its Undo, and which moves of
// this host's making stand. Each is answered only where this host can look (the
// packaged Mac app's local connect), only for the app's own page, and only while it is connected
// now to a gateway proven to be on this Mac (`gatewayOnThisMac`, local connect's proof of the
// socket), checked at entry and again after every wait. The check is always a value, never a
// rejection, and only `ClaudeCodeCheck` crosses back. The move is kept here, by an id of the
// host's own: Undo names that id and nothing else, so it can only put back what this host moved,
// on the gateway it moved it on, and the page draws Undo only from what the host says stands.

import {
  MAX_CLAUDE_CODE_MOVES,
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type ClaudeCodeChange,
  type ClaudeCodeCheck,
  type ClaudeCodeMove,
  type ClaudeCodeUndo,
  type ConnectionState,
  type GatewayStamp,
} from "@clawtrate/core";
import { randomUUID } from "node:crypto";

export type ClaudeCodeCommand = Extract<
  BridgeCommand,
  { type: "checkClaudeCode" | "useClaudeCode" | "undoClaudeCode" | "claudeCodeMoves" }
>;

export const isClaudeCodeCommand = (command: BridgeCommand): command is ClaudeCodeCommand =>
  command.type === "checkClaudeCode" ||
  command.type === "useClaudeCode" ||
  command.type === "undoClaudeCode" ||
  command.type === "claudeCodeMoves";

const UNAVAILABLE: ClaudeCodeCheck = { status: "unavailable", version: null, plan: null };
/** The words a refused move or Undo carries: the same as the page's for a host that can't look. */
export const ELSEWHERE = "This works in Clawtrate for Mac, for a gateway on the same Mac.";
/** The words a move is refused with when this host's check finds no plan right before it. */
export const NO_PLAN_NOW =
  "Claude Code on this Mac isn't signed in to a Claude plan now, so the bot wasn't pointed at it. Check again.";

/** What the host needs of the client for a move and its Undo. */
export type ClaudeCodeClient = {
  readonly state: { connection: ConnectionState };
  /** Connected now to a gateway whose sockets local connect proved are on this Mac. */
  gatewayOnThisMac(): boolean;
  useClaudeCode(
    botId: string,
    stamp: GatewayStamp,
  ): Promise<{ change: ClaudeCodeChange; applied: "yes" | "no" | "unknown" }>;
  undoClaudeCode(
    change: ClaudeCodeChange,
    stamp: GatewayStamp,
  ): Promise<{ kept: Array<"model" | "runtime">; restored: boolean }>;
};

type Kept = { change: ClaudeCodeChange; gatewayId: string; move: ClaudeCodeMove };

/**
 * The host's own record of each move, by its id, so Undo puts back only what this host moved, on
 * the gateway it moved it on, and a page that left and came back finds it. At most
 * `MAX_CLAUDE_CODE_MOVES`.
 */
export class ClaudeCodeMoves {
  private readonly moves = new Map<string, Kept>();
  /** Moves and Undos still going, by gateway: asking what stands waits for them. */
  private readonly going = new Map<string, Set<Promise<unknown>>>();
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

  /** Runs `work` as a move or Undo on that gateway: `settled` waits for it. */
  async during<T>(gatewayId: string, work: () => Promise<T>): Promise<T> {
    const going = work();
    const settled = going.catch(() => {});
    const all = this.going.get(gatewayId) ?? new Set();
    this.going.set(gatewayId, all.add(settled));
    try {
      return await going;
    } finally {
      all.delete(settled);
      if (all.size === 0 && this.going.get(gatewayId) === all) this.going.delete(gatewayId);
    }
  }

  /** Once no move or Undo on that gateway is going. */
  async settled(gatewayId: string): Promise<void> {
    for (let all = this.going.get(gatewayId); all?.size; all = this.going.get(gatewayId))
      await Promise.all(all);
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
 * Code signed in to a plan (`NO_PLAN_NOW`).
 */
export async function answerClaudeCodeCommand(
  command: ClaudeCodeCommand,
  host: ClaudeCodeHost,
  caller: () => boolean,
): Promise<ClaudeCodeCheck | ClaudeCodeMove | ClaudeCodeMove[] | ClaudeCodeUndo> {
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
    await host.moves.settled(gatewayId);
    return stillHere() ? host.moves.standing(gatewayId) : [];
  }
  if (gatewayId === null || !stillHere()) throw new Error(ELSEWHERE);
  if (command.type === "useClaudeCode") {
    const { botId, stamp } = command;
    return host.moves.during(gatewayId, async () => {
      const found = await host.check!().catch(() => null);
      if (!stillHere()) throw new Error(ELSEWHERE);
      if (found?.status !== "plan") throw new Error(NO_PLAN_NOW);
      const { change, applied } = await host.client.useClaudeCode(botId, stamp);
      // Kept from here on, whatever happens next, so Undo stays.
      const move = host.moves.add({
        change,
        gatewayId,
        move: { botId: change.botId, applied, plan: found.plan },
      });
      if (!stillHere()) throw new Error(ELSEWHERE);
      return move;
    });
  }
  const kept = host.moves.get(command.id);
  if (!kept || kept.gatewayId !== gatewayId)
    throw new Error("This change wasn't made here, so there's nothing of it to put back.");
  return host.moves.during(gatewayId, async () => {
    const undone = await host.client.undoClaudeCode(kept.change, command.stamp);
    if (undone.restored) host.moves.forget(command.id);
    if (!stillHere()) throw new Error(ELSEWHERE);
    return undone;
  });
}
