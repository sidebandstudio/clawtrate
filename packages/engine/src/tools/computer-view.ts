import { randomUUID } from "node:crypto";
import {
  FRAME_MS,
  inspectInstallation,
  macTime,
  type ComputerHost,
  type ComputerPreview,
  type ComputerSession,
} from "../computer.ts";
import type { DirectCall } from "../server.ts";
import { MAC_OWN_WINDOW } from "../wire/frames.ts";
import type { Payload } from "../types.ts";
import type { ToolContext } from "./tool.ts";
import type { computerActivity } from "./computer-activity.ts";
import { viewerAction } from "./computer-actions.ts";
import { computerWords } from "./computer-words.ts";

// An input must reach the driver while the picture is current. A stalled viewer hands back
// even if its socket is still open (for example, after a renderer crash).
const IDLE_MS = 4000;
/** Maximum wait for the bot or a device to confirm it has let go. */
export const HALT_MS = 3000;
const unconfirmed = {
  refused: "The Mac couldn't confirm that the keys and mouse buttons were released.",
};
const refused = { refused: "This view has ended." };
const unavailable = { refused: "This view is unavailable." };
// A transport failure preserves the last control selection in the app. Explicitly clear it on Stop.
const ended = { value: { status: "failed", control: false, working: false } };
/** Only views opened from the chat end with a specific run. */
type View = { taskId: string; view: string; turnId?: string };
type Frame = { id: string; until: number };
type Remote = View & {
  socket: AbortSignal;
  stop: AbortController;
  session?: ComputerSession;
  size?: { width: number; height: number };
  busy: boolean;
  inputs: number;
  frames: Frame[];
};
type Hold = { stop: AbortController; remote?: Remote; ready: boolean; transferring: boolean };
type Capture = {
  /** The owner at the start of capture, including for a second viewer joining it. */
  turnId: string | undefined;
  before: Hold | undefined;
  capturedAfter: number | undefined;
  until: number;
  picture: Promise<ComputerPreview>;
};
const matches = (which: View, payload: Payload) =>
  which.taskId === payload.taskId && which.view === payload.view && which.turnId === payload.turnId;

/** The view of an engine with no screen to show: said to the owner, and nothing is looked at. */
export const VIEW_UNAVAILABLE_CALLERS: Readonly<Record<string, DirectCall>> = {
  "computer.view": async () => unavailable,
};

/** One pause for the entire Mac. Only the paired socket and view that took it may send input. */
export function computerView(
  host: Pick<ComputerHost, "preview" | "controller" | "installation"> | null,
  /** Resolves once nothing more of the bot's can reach the Mac. */
  pause: () => Promise<unknown> | undefined,
  activity?: ReturnType<typeof computerActivity>,
  /** What a sentence calls the engine's computer now. */
  name?: () => string | undefined,
  /** Told each time `paused` may answer otherwise. */
  changed?: () => void,
  stopUse?: () => void,
) {
  let held: Hold | undefined;
  // The same release gates all contenders, even after handback or a socket closing.
  let releasing: { stop: AbortController; done: Promise<boolean> } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const views = () => ({
    live: new WeakMap<AbortSignal, View & { until: number }>(),
    displaced: new WeakMap<AbortSignal, View>(),
    full: undefined as Capture | undefined,
  });
  let session: ReturnType<typeof views> | undefined = views();
  const stoppedTurns = new Map<string, string>();
  /** What the view, the bot's task and the menu bar all say: someone has control now. */
  const paused = () => !!held && (held.ready || held.transferring);

  async function confirm(answer: Promise<boolean>, stop: AbortController) {
    const deadline = performance.now() + HALT_MS;
    const late = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => late.resolve(false), HALT_MS);
    let released = false;
    try {
      released = (await Promise.race([answer, late.promise])) && performance.now() < deadline;
    } catch {
      // Losing the app is not confirmation.
    } finally {
      clearTimeout(timer);
    }
    if (!released && session) {
      // Stop the run before waking it. A late reply cannot revive this session.
      if (activity?.active()) activity.stop();
      else if (stopUse) stopUse();
      else {
        session = undefined;
        release();
      }
    }
    releasing = undefined;
    if (!held) stop.abort();
    return released;
  }

  function retire(remote: Remote, stop: AbortController) {
    remote.socket.removeEventListener("abort", release);
    remote.stop.abort();
    const controller = remote.session;
    let answer: boolean | Promise<boolean>;
    try {
      controller?.close();
      if (!remote.busy) return;
      answer = controller?.released?.() ?? false;
    } catch {
      answer = false;
    }
    if (answer !== true) releasing = { stop, done: confirm(Promise.resolve(answer), stop) };
  }

  function release() {
    const last = held;
    held = undefined;
    clearTimeout(timer);
    if (!last) return;
    if (last.remote) retire(last.remote, last.stop);
    activity?.control(undefined);
    if (!releasing) last.stop.abort();
    changed?.();
  }
  function renew() {
    clearTimeout(timer);
    timer = setTimeout(release, IDLE_MS);
    timer.unref();
  }

  function callers(
    record: ToolContext["record"],
    working: (taskId: string) => boolean,
    /** Whether the bot takes a picture there now, or just did. */
    looks?: () => boolean,
    /** The bot that owns the Mac and has already seen its screen. */
    owner?: () => string | undefined,
  ) {
    // Never echo the requested turn. The tab asks without one, and may share its picture with a chat.
    // Full pictures are shared across tasks. At capture, check the Mac's owner independently
    // of who asked first. At delivery, only the owner's own task can receive its turn id.
    const verified = (taskId?: string) => {
      const id = owner?.();
      if (!id) return;
      const turn = record.view((state) => state.turn(id));
      if (!turn || turn.status !== "running" || turn.stopRequested) return;
      if (taskId !== undefined && turn.taskId !== taskId) return;
      return working(turn.taskId) ? id : undefined;
    };
    const over = ({ taskId, turnId }: Payload) =>
      turnId !== undefined && (typeof taskId !== "string" || turnId !== verified(taskId));
    const local = (taskId: string) =>
      record.view((state) => {
        const task = state.task(taskId);
        const bot = task && state.bot(task.botId);
        return bot?.status === "ready" && bot.worksOn === null;
      });

    const control: DirectCall = async (payload, socket, caller) => {
      const { take, taskId, view } = payload;
      if (typeof take !== "boolean" || socket.aborted) return refused;
      if (!session) return refused;
      const { live, displaced } = session;
      const paired = caller?.deviceId !== undefined;
      if (held) {
        const remote = held.remote;
        const same = remote ? remote.socket === socket && matches(remote, payload) : !paired;
        if (same) {
          if (take && over(payload)) {
            if (remote) release();
            return refused;
          }
          if (!take) {
            release();
            if (releasing && !(await releasing.done)) return unconfirmed;
          }
          return { value: take && held?.ready === true };
        }
        // Only another live paired view can replace a paired holder. A late handback from
        // the previous device cannot release the new one, or override a pause on the Mac.
        if (!remote || !paired || !take) return refused;
      }
      if (!take) return { value: false };
      if (over(payload)) return refused;
      // The bot waits on this same signal throughout a transfer, including driver startup.
      const hold: Hold = {
        stop: held?.stop ?? releasing?.stop ?? new AbortController(),
        ready: false,
        // From someone who has it. One still waiting for the bot to stop has nothing to pass on.
        transferring: paused(),
      };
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
          stop: new AbortController(),
          taskId,
          view,
          ...(last.turnId !== undefined && { turnId: last.turnId }),
          busy: false,
          inputs: 0,
          frames: [],
        };
        if (held?.remote) {
          const previous = held.remote;
          displaced.set(previous.socket, {
            taskId: previous.taskId,
            view: previous.view,
            ...(previous.turnId && { turnId: previous.turnId }),
          });
          retire(previous, hold.stop);
        }
        displaced.delete(socket);
        socket.addEventListener("abort", release, { once: true });
        renew();
      }
      held = hold;
      try {
        if (releasing && !(await releasing.done)) return unconfirmed;
        if (held !== hold || socket.aborted || over(payload)) return refused;
        // Stop the bot before starting a controller, which itself can close another driver.
        if ((await pause()) === "unconfirmed") return unconfirmed;
        if (held !== hold || socket.aborted || over(payload)) return refused;
        if (hold.remote) {
          if (!host?.controller || !local(hold.remote.taskId)) return refused;
          hold.remote.session = host.controller();
          // Bind this driver's pixel coordinates once. Keep only the size. Subsequent frames
          // use the live display stream so a capture never queues a click behind it.
          const picture = await hold.remote.session.perform(
            { action: "screenshot" },
            hold.remote.stop.signal,
          );
          if (
            held !== hold ||
            socket.aborted ||
            picture.status !== "picture" ||
            !local(hold.remote.taskId) ||
            over(payload)
          )
            return refused;
          hold.remote.size = { width: picture.width, height: picture.height };
          renew();
        }
        hold.ready = true;
        activity?.control(hold.remote?.socket);
        if (held !== hold) return refused;
        changed?.();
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
        return unavailable;
      if (!local(taskId)) return { refused: computerWords(name?.()).otherTask };
      const current = session;
      if (!current || stoppedTurns.has(taskId) || over(payload)) return ended;
      // Starting a view must never wake a missing app or retire a waiting Allow card.
      // An active host already checks each frame itself.
      if (host.installation && !activity?.active()) {
        const status = await inspectInstallation(host.installation, socket);
        if (socket.aborted || !local(taskId)) return refused;
        if (session !== current || stoppedTurns.has(taskId) || over(payload)) return ended;
        if (status !== "ready") {
          if (status !== "locked" && status !== "display") return ended;
          return { value: { status, control: false, working: false } };
        }
      }
      const { live, displaced } = current;
      activity?.watch(socket, caller?.deviceName, IDLE_MS, () => {
        // Watching can precede the bot's first computer call. Stop covers the turn on view too.
        const turn = record.view((state) => state.runningTurn(taskId));
        if (turn) stoppedTurns.set(taskId, turn.id);
      });
      if (session !== current || over(payload)) return ended;
      // The pipe and the app link can both share a pending full picture. A later viewer
      // joins the original read, including the time and control state it started with.
      const requested = performance.now();
      const capture = (full && current.full) || {
        turnId: verified(),
        before: held,
        capturedAfter: held?.ready && !held.remote?.busy ? held.remote?.inputs : undefined,
        until: requested + FRAME_MS,
        picture: host.preview(full),
      };
      if (full) current.full = capture;
      const { before, capturedAfter, until } = capture;
      let frame: ComputerPreview;
      try {
        frame = await capture.picture;
      } finally {
        if (current.full === capture) current.full = undefined;
      }
      if (socket.aborted || !local(taskId)) return refused;
      if (session !== current || over(payload)) return ended;
      const turnId =
        capture.turnId && capture.turnId === verified(taskId) ? capture.turnId : undefined;
      if (payload.turnId !== undefined && turnId !== payload.turnId) return ended;
      if (before?.remote && before === held && frame.status !== "frame") release();
      const remote = held?.remote;
      const mine = remote?.socket === socket && matches(remote, payload);
      const control = paused();
      const lost = displaced.get(socket);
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
        if (!held || (remote && !mine))
          live.set(socket, {
            taskId,
            view,
            until,
            ...(typeof payload.turnId === "string" && { turnId: payload.turnId }),
          });
        if (remote && mine && held === before && remote.inputs === capturedAfter) {
          renew();
          frameId = randomUUID();
          // A short drag can span several refreshes. Only its original frame authorizes it.
          remote.frames = [
            ...remote.frames.filter((f) => f.until > performance.now()).slice(-7),
            { id: frameId, until },
          ];
        }
      }
      const works = working(taskId);
      return {
        value: {
          ...frame,
          ...(frame.status === "frame" && turnId && { turnId }),
          working: works,
          ...(works && looks?.() && { looks: true }),
          control,
          ...(control &&
            (remote ? !mine || !held?.ready : caller?.deviceId !== undefined) && {
              occupied: true,
            }),
          ...(lost && full && matches(lost, payload) && { taken: true }),
          // The viewer counts from its own request, which can be later than capture start.
          ...(frameId && { frameId, validForMs: Math.floor(until - requested) }),
        },
      };
    };

    const input: DirectCall = async (payload, socket, caller) => {
      const active = held;
      const remote = active?.remote;
      if (
        !active?.ready ||
        !remote?.size ||
        !remote.session ||
        caller?.deviceId === undefined ||
        remote.socket !== socket ||
        socket.aborted ||
        !matches(remote, payload)
      )
        return refused;
      if (!local(remote.taskId) || over(payload)) {
        release();
        return refused;
      }
      const frame = remote.frames.find(({ id }) => id === payload.frameId);
      const action = viewerAction(payload.input, remote.size);
      if (!frame || !action || remote.busy) return refused;
      remote.frames = [];
      const now = macTime();
      const remaining = Math.floor(frame.until - performance.now());
      if (remaining <= 0) return refused;
      remote.busy = true;
      remote.inputs++;
      const signal = AbortSignal.any([remote.stop.signal, AbortSignal.timeout(remaining)]);
      try {
        const result = await remote.session.perform(action, signal, now + remaining);
        // Nothing was sent. The device keeps control and can use another window.
        if (held === active && !signal.aborted && result.status === "own-window")
          return { refused: MAC_OWN_WINDOW };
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
    stopped: (taskId: string, turnId: string) => stoppedTurns.get(taskId) === turnId,
    // A local Stop invalidates every frame and pending read, including on other sockets.
    stop() {
      session = undefined;
      release();
    },
    start() {
      session ??= views();
    },
    held: () => held?.stop.signal ?? releasing?.stop.signal,
    paused,
    end(taskId: string | null, turnId: unknown) {
      if (!taskId) return;
      const remote = held?.remote;
      if (remote?.taskId === taskId && (turnId === undefined || remote.turnId === turnId))
        release();
      if (turnId === undefined || stoppedTurns.get(taskId) === turnId) stoppedTurns.delete(taskId);
    },
  };
}
