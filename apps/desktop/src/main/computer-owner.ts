import type { ComputerActivity, ComputerHost } from "@clawtrate/engine";
import { windowlessComputer } from "@clawtrate/engine/mac";
import type { AttachComputer } from "./computer-inbox.ts";

/** Why nobody can use this Mac now, in the words an action is answered with. */
export type Away = "locked" | "display";

/** The two engines share one display, one Stop action and one input owner. */
export function computerOwner(
  connect: AttachComputer,
  show: NonNullable<ComputerHost["activity"]>,
) {
  let local: ComputerActivity | null = null;
  let remote: object | undefined;
  let closed = false;
  let away: Away | undefined;
  /** Told as this Mac goes away and comes back. */
  let changed: (() => void) | undefined;

  const attach: AttachComputer = (socket, ended) => {
    if (closed || away || local || remote) return null;
    const owner = {};
    remote = owner;
    const end = () => {
      if (remote !== owner) return;
      remote = undefined;
      ended();
    };
    try {
      const stop = connect(socket, end);
      if (!stop) {
        end();
        return null;
      }
      return () => {
        if (remote !== owner) return;
        try {
          stop();
        } finally {
          end();
        }
      };
    } catch (error) {
      end();
      throw error;
    }
  };

  /**
   * A lock or sleep ends what runs here at once, and nobody pressed Stop: the bot is told why by the
   * next answer it gets, also once this Mac is back. Only then can it start here again.
   */
  function embedded(create: (stopped: () => void) => ComputerHost): ComputerHost {
    const host = windowlessComputer(create, (actor) => {
      local = actor;
      show(actor);
    });
    /** Who the engine says uses this Mac, whether or not it runs here now. */
    let actor: ComputerActivity | null = null;
    /** Its session here. Each start has its own Stop, as one that ended never runs again. */
    let stop: (() => void) | undefined;
    /** Why a bot's session ended here, until the engine has ended it too. */
    let told: Away | undefined;
    function end() {
      stop = undefined;
      host.activity!(null);
    }
    function run(next: ComputerActivity) {
      stop ??= () => {
        stop = undefined;
        actor?.stop();
      };
      host.activity!({ ...next, stop });
    }
    changed = () => {
      if (away) {
        if (actor?.kind === "bot") told = away;
        if (stop) end();
      } else if (actor && !told) run(actor);
    };
    const why = () => away ?? told;
    return {
      ...host,
      activity(next) {
        if (next && (closed || remote)) return next.stop();
        if (next?.stop !== actor?.stop) {
          told = undefined;
          if (stop) end();
        } else if (next?.kind !== "bot") told = undefined;
        actor = next;
        if (!next) return;
        if (away && next.kind === "bot") told = away;
        if (!why()) run(next);
      },
      async perform(action, signal) {
        if (closed || remote) return { status: "failed" };
        const before = why();
        if (before) return { status: before };
        const result = await host.perform(action, signal);
        const after = why();
        // What was cut off says why, and how much of a text went in.
        return after && result.status === "failed" ? { ...result, status: after } : result;
      },
      ...(host.preview && {
        async preview(full: boolean) {
          const before = why();
          return before && !closed && !remote ? { status: before } : host.preview!(full);
        },
      }),
    };
  }

  return {
    attach,
    embedded,
    // The inbox owns the paired stream and is closed or paused by the same event.
    pause(why: Away) {
      away = why;
      changed?.();
    },
    resume() {
      away = undefined;
      changed?.();
    },
    /** For good: whatever runs here is stopped. */
    close() {
      closed = true;
      local?.stop();
    },
  };
}
