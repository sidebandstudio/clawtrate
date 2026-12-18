import { randomUUID } from "node:crypto";
import type { ComputerHost, ComputerResult, ComputerSession } from "../computer.ts";
import type { DirectCall } from "../server.ts";
import type { Payload } from "../types.ts";
import type { ToolContext } from "./tool.ts";
import { viewerAction } from "./computer-actions.ts";

// An input must reach the driver while the picture is current. A stalled viewer hands back
// even if its socket is still open (for example, after a renderer crash).
const FRESH_MS = 1200;
const IDLE_MS = 4000;
const refused = { refused: "This view has ended." };
type View = { taskId: string; view: string };
type Frame = { id: string; until: number };
type Remote = View & {
  socket: AbortSignal;
  session: ComputerSession;
  size?: { width: number; height: number };
  busy: boolean;
  inputs: number;
  frames: Frame[];
};
type Hold = { stop: AbortController; remote?: Remote; ready: boolean };
const matches = (which: View, payload: Payload) =>
  which.taskId === payload.taskId && which.view === payload.view;

/** One pause for the entire Mac. Only the paired socket and view that took it may send input. */
export function computerView(
  host: ComputerHost | null,
  pause: () => Promise<ComputerResult> | undefined,
) {
  let held: Hold | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const live = new WeakMap<AbortSignal, View & { until: number }>();

  function release() {
    const last = held;
    held = undefined;
    clearTimeout(timer);
    if (!last) return;
    last.remote?.socket.removeEventListener("abort", release);
    last.stop.abort();
    last.remote?.session.close();
  }
  function renew() {
    clearTimeout(timer);
    timer = setTimeout(release, IDLE_MS);
    timer.unref();
  }

  function callers(record: ToolContext["record"], working: (taskId: string) => boolean) {
    const local = (taskId: string) =>
      record.view((state) => {
        const task = state.task(taskId);
        const bot = task && state.bot(task.botId);
        return bot?.status === "ready" && bot.worksOn === null;
      });

    const control: DirectCall = async (payload, socket, caller) => {
      const { take, taskId, view } = payload;
      if (typeof take !== "boolean" || socket.aborted) return refused;
      const paired = caller?.deviceId !== undefined;
      if (held) {
        const remote = held.remote;
        if (remote ? remote.socket !== socket || !matches(remote, payload) : paired) return refused;
        if (!take) release();
        return { value: take && held?.ready === true };
      }
      if (!take) return { value: false };
      const hold: Hold = { stop: new AbortController(), ready: false };
      if (paired) {
        const last = live.get(socket);
        if (
          !host?.controller ||
          !last ||
          !matches(last, payload) ||
          last.until <= performance.now() ||
          typeof taskId !== "string" ||
          typeof view !== "string" ||
          !local(taskId)
        )
          return refused;
        live.delete(socket);
        hold.remote = {
          socket,
          taskId,
          view,
          session: host.controller(),
          busy: false,
          inputs: 0,
          frames: [],
        };
        socket.addEventListener("abort", release, { once: true });
        renew();
      }
      held = hold;
      try {
        // Stop new bot input before waiting for the one atomic action already sent to the Mac.
        await pause()?.catch(() => undefined);
        if (held !== hold) return refused;
        if (hold.remote) {
          // Bind this driver's pixel coordinates once. Keep only the size. Subsequent frames
          // use the live display stream so a capture never queues a click behind it.
          const picture = await hold.remote.session.perform(
            { action: "screenshot" },
            hold.stop.signal,
          );
          if (held !== hold || picture.status !== "picture" || !local(hold.remote.taskId))
            return refused;
          hold.remote.size = { width: picture.width, height: picture.height };
          renew();
        }
        hold.ready = true;
        return { value: true };
      } finally {
        if (held === hold && !hold.ready) release();
      }
    };

    const read: DirectCall = async (payload, socket, caller) => {
      const { taskId, full, view } = payload;
      if (
        !host?.preview ||
        typeof taskId !== "string" ||
        typeof full !== "boolean" ||
        socket.aborted
      )
        return { refused: "This view is unavailable." };
      if (!local(taskId)) return { refused: "This task isn't on this Mac." };
      const before = held;
      const capturedAfter =
        before?.ready && !before.remote?.busy ? before.remote?.inputs : undefined;
      const until = performance.now() + FRESH_MS;
      const frame = await host.preview(full);
      if (socket.aborted || !local(taskId)) return refused;
      if (before?.remote && before === held && frame.status !== "frame") release();
      const remote = held?.remote;
      const mine = remote?.socket === socket && matches(remote, payload);
      let frameId: string | undefined;
      if (
        caller?.deviceId !== undefined &&
        full &&
        typeof view === "string" &&
        view.length > 0 &&
        view.length <= 64 &&
        frame.status === "frame" &&
        until > performance.now()
      ) {
        if (!held) live.set(socket, { taskId, view, until });
        if (remote && mine && held === before && remote.inputs === capturedAfter) {
          renew();
          frameId = randomUUID();
          // The previous frame can still be on screen while its replacement is in flight.
          remote.frames = [...remote.frames.slice(-1), { id: frameId, until }];
        }
      }
      return {
        value: {
          ...frame,
          working: working(taskId),
          control: held?.ready === true,
          ...(held?.ready &&
            (remote ? !mine : caller?.deviceId !== undefined) && { occupied: true }),
          ...(frameId && { frameId }),
        },
      };
    };

    const input: DirectCall = async (payload, socket, caller) => {
      const active = held;
      const remote = active?.remote;
      if (
        !active?.ready ||
        !remote?.size ||
        caller?.deviceId === undefined ||
        remote.socket !== socket ||
        socket.aborted ||
        !matches(remote, payload)
      )
        return refused;
      if (!local(remote.taskId)) {
        release();
        return refused;
      }
      const frame = remote.frames.find(({ id }) => id === payload.frameId);
      const action = viewerAction(payload.input, remote.size);
      if (!frame || !action || remote.busy) return refused;
      remote.frames = [];
      const remaining = Math.floor(frame.until - performance.now());
      if (remaining <= 0) return refused;
      remote.busy = true;
      remote.inputs++;
      const signal = AbortSignal.any([active.stop.signal, AbortSignal.timeout(remaining)]);
      try {
        const result = await remote.session.perform(action, signal);
        if (
          held !== active ||
          signal.aborted ||
          (result.status !== "confirmed" && result.status !== "sent")
        ) {
          if (held === active) release();
          return refused;
        }
        return { value: true };
      } catch {
        if (held === active) release();
        return refused;
      } finally {
        remote.busy = false;
      }
    };
    return { "computer.view": read, "computer.control": control, "computer.input": input };
  }

  return {
    callers,
    release,
    held: () => held?.stop.signal,
    deleted(taskId: string | null) {
      if (held?.remote?.taskId === taskId) release();
    },
  };
}
