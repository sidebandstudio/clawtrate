import type { ComputerActivity, ComputerHost } from "@clawtrate/engine";
import { windowlessComputer } from "@clawtrate/engine/mac";
import type { AttachComputer } from "./computer-inbox.ts";

/** The two engines share one display, one Stop action and one input owner. */
export function computerOwner(
  connect: AttachComputer,
  show: NonNullable<ComputerHost["activity"]>,
) {
  let local: ComputerActivity | null = null;
  let remote: object | undefined;
  let paused = false;

  const attach: AttachComputer = (socket, ended) => {
    if (paused || local || remote) return null;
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

  function embedded(create: (stopped: () => void) => ComputerHost): ComputerHost {
    const host = windowlessComputer(create, (actor) => {
      local = actor;
      show(actor);
    });
    return {
      ...host,
      activity(actor) {
        if (actor && (paused || remote)) return actor.stop();
        host.activity!(actor);
      },
      async perform(action, signal) {
        if (paused || remote) return { status: "failed" };
        return host.perform(action, signal);
      },
    };
  }

  return {
    attach,
    embedded,
    // The inbox owns the paired stream and is closed or paused by the same event.
    pause() {
      paused = true;
      local?.stop();
    },
    resume() {
      paused = false;
    },
  };
}
