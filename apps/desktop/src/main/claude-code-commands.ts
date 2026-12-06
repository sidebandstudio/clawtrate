// A bot on the person's Claude plan through Claude Code on this Mac (#1657), answered on the desktop
// host: whether Claude Code is installed and signed in (only the host can ask a program on this
// Mac, `setup/claude-code.ts`), the move that points one bot at it, a bot made on the plan
// (first-bot setup, New bot), its Undo, and which moves of this host's making stand. Each is
// answered only for the app's own page, while connected now. Where this host can look (the
// packaged Mac app's local connect) and the gateway is proven to be on this Mac
// (`gatewayOnThisMac`, local connect's proof of the socket), it checks, and moves only on a plan it
// finds (`local`). Anywhere else on the desktop host it can't check (F-681: `elsewhere`, a gateway
// on another computer, or one it can't prove is here): it says so, and moves a bot unchecked, with
// the same one write. A press carries the mode and the connection (its hello) its card was shown
// on, and is written only while both are still so: checked at entry and again after every wait;
// the client asks the same guard right before each write it sends. The check is always a value,
// never a rejection, and only `ClaudeCodeCheck` crosses back. The move is kept here, by an id of
// the host's own: Undo names that id and nothing else, so it can only put back what this host
// moved, on the gateway it moved it on, and the page draws Undo only from what the host says
// stands.

import {
  CONNECTION_CHANGED,
  MAX_CLAUDE_CODE_MOVES,
  gatewayStamp,
  sameStamp,
  type BridgeCommand,
  type ClaudeCodeChange,
  type ClaudeCodeCheck,
  type ClaudeCodeHooks,
  type ClaudeCodeMade,
  type ClaudeCodeMove,
  type ClaudeCodeShown,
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

/** A move as kept: `local` where it was made on a plan this host checked on this Mac. */
type Kept = { change: ClaudeCodeChange; gatewayId: string; local: boolean; move: ClaudeCodeMove };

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
  /**
   * The check on this Mac: null where this host can't look (not the packaged Mac app). `still` is
   * asked when its turn in the queue of looks comes: false, and nothing is looked at (F-681).
   */
  check: ((still: () => boolean) => Promise<ClaudeCodeCheck>) | null;
  client: ClaudeCodeClient;
  moves: ClaudeCodeMoves;
};

/**
 * One of the four, for the page `caller` says is still the app's own, connected now. The check
 * answers `unavailable` for a page or a connection that isn't, or that changed while it looked;
 * `elsewhere` where it can't look (not the packaged Mac app, or a gateway not proven on this Mac);
 * else what it found, each with the mode and the connection it was given on (`shown`). A move,
 * or a bot made on the plan, is answered only for the gateway and the target `stamp` names, while
 * the mode and the connection its card showed are still so (`shown`): checked at entry and after
 * every wait; refused otherwise (`ELSEWHERE` where it was shown checked here and the proof is
 * gone, `CONNECTION_CHANGED` for anything else). Checked here, it is made only while this host's
 * own check, right before it, finds Claude Code signed in to a plan (`NO_PLAN_NOW`,
 * `NO_PLAN_NOW_MADE`); elsewhere, with no check. A bot is moved only once it was made whole, as
 * any bot is; a made bot that isn't moved keeps its result, with why. Undo and what stands are
 * answered for that gateway while connected now, Undo of a move made checked here only while the
 * proof still holds.
 */
export async function answerClaudeCodeCommand(
  command: ClaudeCodeCommand,
  host: ClaudeCodeHost,
  caller: () => boolean,
): Promise<ClaudeCodeCheck | ClaudeCodeMove | ClaudeCodeMove[] | ClaudeCodeMade | ClaudeCodeUndo> {
  const connected = () => caller() && host.client.state.connection.status === "connected";
  /** Checked here: this host can look, and the gateway is proven on this Mac. */
  const local = () => host.check !== null && host.client.gatewayOnThisMac();
  const modeNow = (): ClaudeCodeShown["mode"] => (local() ? "local" : "elsewhere");
  if (command.type === "checkClaudeCode") {
    if (!connected()) return UNAVAILABLE;
    // The answer is for the connection, its mode and the page it was asked for: any changed since,
    // and it is for none.
    const { gatewayUrl, gatewayId, target, hello } = host.client.state.connection;
    const shown: ClaudeCodeShown = { mode: modeNow(), hello };
    const same = () => {
      const now = host.client.state.connection;
      return (
        connected() &&
        modeNow() === shown.mode &&
        now.gatewayUrl === gatewayUrl &&
        now.gatewayId === gatewayId &&
        now.target === target &&
        now.hello === hello
      );
    };
    // Nothing is looked at where the gateway isn't proven here: it says so.
    if (shown.mode === "elsewhere")
      return { status: "elsewhere", version: null, plan: null, shown };
    try {
      const answer = await host.check!(same);
      return same() ? { ...answer, shown } : UNAVAILABLE;
    } catch {
      return same() ? { status: "unknown", version: null, plan: null, shown } : UNAVAILABLE;
    }
  }
  // Only for a gateway that has named itself: what Undo is held to.
  const gatewayId = command.stamp.gatewayId;
  const onStamp = () =>
    connected() && sameStamp(gatewayStamp(host.client.state.connection), command.stamp);
  if (command.type === "claudeCodeMoves") {
    if (gatewayId === null || !onStamp()) return [];
    await host.moves.settled();
    return onStamp() ? host.moves.standing(gatewayId) : [];
  }
  /**
   * Held to what a card showed (F-681): its gateway, and its mode and connection, at entry and
   * again right before each request; with `proof`, only while the gateway is proven on this Mac.
   */
  const heldTo = (shown: ClaudeCodeShown, proof: boolean) => () => {
    const needsProof = proof || shown.mode === "local";
    if (!onStamp() || (needsProof && !local()))
      throw new Error(needsProof ? ELSEWHERE : CONNECTION_CHANGED);
    if (modeNow() !== shown.mode || host.client.state.connection.hello !== shown.hello)
      throw new Error(CONNECTION_CHANGED);
  };
  if (command.type === "undoClaudeCode") {
    // Put back only on the mode and the connection its result card showed, as a move is made; a
    // move made checked here only while the proof holds, as it was made.
    const { shown } = command;
    const kept = gatewayId === null ? undefined : host.moves.get(command.id);
    const guard = heldTo(shown, kept?.local === true);
    if (gatewayId === null)
      throw new Error(shown.mode === "local" ? ELSEWHERE : CONNECTION_CHANGED);
    guard();
    if (!kept || kept.gatewayId !== gatewayId)
      throw new Error("This change wasn't made here, so there's nothing of it to put back.");
    return host.moves.during(async () => {
      const undone = await host.client.undoClaudeCode(kept.change, command.stamp, { guard });
      if (undone.restored) host.moves.forget(command.id);
      guard();
      return undone;
    });
  }
  // A move, or a bot made on the plan: held to what its card showed. Asked by the client right
  // before each request goes out, after every wait of its own: the context gone, the proof come or
  // gone, or another connection since, and nothing further is sent.
  const { shown } = command;
  const guard = heldTo(shown, false);
  if (gatewayId === null) throw new Error(shown.mode === "local" ? ELSEWHERE : CONNECTION_CHANGED);
  guard();
  /** Whether a look whose turn has come is still for this press. */
  const stillHeld = () => {
    try {
      guard();
      return true;
    } catch {
      return false;
    }
  };
  /** The plan found by this host's own check now, in this context before and after; else why. */
  const planNow = async (refused: string) => {
    guard();
    const found = await host.check!(stillHeld).catch(() => null);
    guard();
    if (found?.status !== "plan") throw new Error(refused);
    return found.plan;
  };
  const move = async (botId: string): Promise<ClaudeCodeMove> => {
    let plan: ClaudeCodeMove["plan"] = null;
    // Checked here: the plan found after the client's catalog read, right before the write.
    // Elsewhere: nothing to check; the guard alone, right before it.
    const { change, applied } = await host.client.useClaudeCode(botId, command.stamp, {
      guard,
      ...(shown.mode === "local"
        ? { ready: async () => void (plan = await planNow(NO_PLAN_NOW)) }
        : {}),
    });
    // Kept from here on, whatever happens next, so Undo stays.
    const local = shown.mode === "local";
    const kept = host.moves.add({
      change,
      gatewayId,
      local,
      move: { botId: change.botId, applied, plan, onThisMac: local },
    });
    guard();
    return kept;
  };
  if (command.type === "useClaudeCode") return host.moves.during(() => move(command.botId));
  const { name, avatar, job, stamp } = command;
  return host.moves.during(async (): Promise<ClaudeCodeMade> => {
    const input = { name, avatar, ...(job === undefined ? {} : { job }) };
    const { botId, missing } = await host.client.createClaudeCodeBot(input, stamp, {
      guard,
      ...(shown.mode === "local"
        ? { ready: async () => void (await planNow(NO_PLAN_NOW_MADE)) }
        : {}),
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
