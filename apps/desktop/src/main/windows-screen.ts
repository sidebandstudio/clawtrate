import {
  FRAME_MS,
  type ComputerAction,
  type ComputerHost,
  type ComputerResult,
} from "@clawtrate/engine/computer";

// Match the desktop port's action timeout and the Mac viewer's idle limit.
const ACTION_MS = 30_000;
const IDLE_MS = 4000;
const CONSENT_MS = 2 * 60_000;

export type WindowsDesktop = {
  user: string;
  session: string;
  display: string;
  local: boolean;
  unlocked: boolean;
  elevated: boolean;
  securePrompt: boolean;
  administrator: "absent" | "excluded" | "unsafe";
  excluded: Record<"consent" | "pairing" | "keys" | "preview", boolean>;
};

export type ScreenWindow =
  | {
      kind: "ask";
      title: string;
      requestedBy: string;
      detail: string;
      allow: { label: "Allow"; press(): void };
      decline: { label: "Don't allow"; press(): void };
    }
  | {
      kind: "live" | "paused";
      title: string;
      preview: Uint8Array | null;
      stop: { label: "Stop"; press(): void };
      resume?: { label: "Resume"; press(): void };
    }
  | { kind: "ended"; reason: string };

type Frame = {
  /** The desktop and exclusions verified for these exact bytes at capture time. */
  desktop: WindowsDesktop;
  png: Uint8Array;
  width: number;
  height: number;
};

export interface WindowsScreen {
  inspect(): WindowsDesktop | undefined;
  /** Report every change, including a switch away and back between two frames. */
  watch(signal: AbortSignal, changed: (desktop: WindowsDesktop | undefined) => void): void;
  /** Transfer a fresh buffer. On abort discard all queued frames and stop the source. */
  next(kind: "preview" | "screenshot", signal: AbortSignal): Promise<Frame>;
}

export interface LocalWindow {
  user: string;
  session: string;
  /** Fires on exit or loss of the local window or its controls. */
  closed: AbortSignal;
  /** Verify the current press on this button in this window. Unknown unless proven physical. */
  pressedHere(
    button: "Allow" | "Resume" | "Don't allow",
  ): "physical" | "remote" | "injected" | "unknown";
  /** Replace the previous view synchronously. False if the window or Stop isn't visible. */
  show(view: ScreenWindow): boolean;
}

type Run = {
  /** Supplied by the local host for this run, never taken from a chat or tool arguments. */
  requestedBy: string;
  program: string;
  service: string;
  /** Trusted run deadline on the same monotonic clock as performance.now(). */
  until: number;
  disconnected: AbortSignal;
  ended(reason: string): void;
};

const failed = { status: "failed" } as const;
const uncertain = "Clawtrate couldn't verify the session on this PC.";
const expired = "The time to view this PC ran out.";
const stale = "Clawtrate couldn't get a fresh picture of this PC.";
const lost = "Clawtrate couldn't keep the preview and Stop visible.";
const stopped = "Computer use stopped.";

/** One per bot in the open local window. Only a refusal survives a run, until the window closes. */
export function windowsScreen(screen: WindowsScreen, window: LocalWindow, bot: string) {
  let declined = false;
  let active = false;
  return (run: Run) => {
    if (declined || active) {
      run.ended(declined ? "Screen access wasn't allowed." : "This PC is already in use.");
      return undefined;
    }
    active = true;
    return sessionHost(screen, window, bot, run, (reason, refused) => {
      active = false;
      declined = refused;
      run.ended(reason);
    });
  };
}

/** One local run. No build supplies these adapters. The window alone gets the buttons. */
function sessionHost(
  screen: WindowsScreen,
  window: LocalWindow,
  bot: string,
  run: Run,
  ended: (reason: string, refused: boolean) => void,
) {
  const { requestedBy, program, service, disconnected } = run;
  let until = run.until;
  const { user, session, closed } = window;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let display: string | undefined;
  let phase: "idle" | "ask" | "live" | "paused" = "idle";
  let stream: AbortController | undefined;
  let currentResume: (() => void) | undefined;
  let preview: Uint8Array | null = null;
  let pending: ((result: ComputerResult) => void) | undefined;
  // One result may be between the host and its caller. Stop and pause invalidate it.
  let outgoing: { picture: ComputerResult; expires: number } | undefined;
  let timer: NodeJS.Timeout;
  let deadline = until;
  let timeout = expired;
  const stop = { label: "Stop" as const, press: () => end(stopped) };

  function clear() {
    const previous = stream;
    stream = undefined;
    outgoing = undefined;
    preview?.fill(0);
    preview = null;
    previous?.abort();
    pending?.(failed);
  }

  function end(reason: string, refused = false) {
    if (signal.aborted) return;
    lifetime.abort();
    clearTimeout(timer);
    clear();
    try {
      window.show({ kind: "ended", reason });
    } catch {
      // A window that has already closed can't display the reason.
    }
    ended(reason, refused);
  }

  function limit(at: number, reason: string) {
    clearTimeout(timer);
    deadline = Math.min(until, at);
    timeout = deadline === until ? expired : reason;
    timer = setTimeout(() => end(timeout), Math.ceil(deadline - performance.now()));
  }

  function present(view: ScreenWindow) {
    if (signal.aborted) return;
    try {
      if (window.show(view) === true) return;
    } catch {
      // Losing the local controls ends the session even if the window can't explain why.
    }
    end(lost);
  }

  function inspect() {
    try {
      return screen.inspect();
    } catch {
      return undefined;
    }
  }

  function safe(now: WindowsDesktop | undefined): boolean {
    if (signal.aborted) return false;
    if (performance.now() >= deadline) end(timeout);
    else if (!now || now.local !== true || !user || !session || now.elevated !== false)
      end(uncertain);
    else if (now.user !== user || now.session !== session)
      end("The Windows user or session changed.");
    else if (now.unlocked !== true) end("This PC is locked.");
    else if (!now.display) end("This PC has no available display.");
    else if (display && now.display !== display) end("The display on this PC changed.");
    else if (now.securePrompt !== false) end("Windows needs a person to answer a secure prompt.");
    else if (now.administrator !== "absent" && now.administrator !== "excluded")
      end("Clawtrate couldn't hide an administrator window.");
    else {
      display = now.display;
      const hidden = now.excluded;
      if (
        phase !== "live" ||
        (hidden?.consent === true &&
          hidden.pairing === true &&
          hidden.keys === true &&
          hidden.preview === true)
      )
        return true;
      phase = "paused";
      clear();
      limit(until, expired);
      const resume = () => {
        if (phase === "paused" && resume === currentResume) start();
      };
      currentResume = resume;
      present({
        kind: "paused",
        title: "Paused because Clawtrate couldn't hide its own windows.",
        preview: null,
        stop,
        resume: { label: "Resume", press: resume },
      });
    }
    return false;
  }

  function live() {
    present({ kind: "live", title: `${bot} can see this PC`, preview, stop });
  }

  async function frames(current: AbortController) {
    try {
      while (stream === current && safe(inspect())) {
        const answer = pending;
        const requested = performance.now();
        const frame = await screen.next(answer ? "screenshot" : "preview", current.signal);
        const { png, width, height } = frame;
        try {
          if (stream !== current || !safe(frame.desktop) || !safe(inspect())) return;
          if (
            performance.now() - requested >= FRAME_MS ||
            !png.length ||
            !Number.isInteger(width) ||
            !Number.isInteger(height) ||
            width < 1 ||
            height < 1 ||
            Math.max(width, height) > 1440
          )
            return end(stale);
          preview?.fill(0);
          preview = png;
          live();
          if (stream !== current || !safe(inspect())) return;
          const image = answer
            ? Buffer.from(png.buffer, png.byteOffset, png.byteLength).toString("base64")
            : undefined;
          // The session can change during encoding, before its notification reaches the app.
          if (answer && (stream !== current || !safe(inspect()))) return;
          // Showing the preview and encoding a picture can outlast either deadline.
          const now = performance.now();
          if (now >= deadline) return end(timeout);
          if (now - requested >= FRAME_MS) return end(stale);
          if (answer && image !== undefined) {
            const picture: ComputerResult = { status: "picture", png: image, width, height };
            outgoing = { picture, expires: Math.min(deadline, requested + FRAME_MS) };
            answer(picture);
          }
          limit(now + IDLE_MS, lost);
        } finally {
          if (preview !== png) png.fill(0);
        }
      }
    } catch {
      if (stream === current) end("Clawtrate couldn't capture the screen on this PC.");
    }
  }

  function physical(button: Parameters<LocalWindow["pressedHere"]>[0]) {
    if (signal.aborted) return false;
    try {
      return window.pressedHere(button) === "physical";
    } catch {
      end(uncertain);
      return false;
    }
  }

  function start() {
    if (!physical(phase === "ask" ? "Allow" : "Resume")) return;
    if (phase === "ask") until = Math.min(until, performance.now() + CONSENT_MS);
    currentResume = undefined;
    phase = "live";
    if (!safe(inspect())) return;
    // Allow starts the preview but the first picture still belongs to the original call.
    const idle = performance.now() + IDLE_MS;
    if (idle < deadline) limit(idle, lost);
    const current = (stream = new AbortController());
    live();
    if (stream === current) void frames(current);
  }

  function ask(started: number) {
    phase = "ask";
    limit(started + ACTION_MS, "The screen request expired.");
    if (performance.now() >= deadline) return end(timeout);
    present({
      kind: "ask",
      title: `${bot} wants to see this PC`,
      requestedBy: `Requested by ${requestedBy}`,
      detail: `For up to 2 minutes in this session, ${bot}, its agent program ${program} and the ${service} service can see everything visible on this screen, including notifications.`,
      allow: {
        label: "Allow",
        press() {
          if (phase === "ask") start();
        },
      },
      decline: {
        label: "Don't allow",
        press: () => {
          if (phase !== "ask" || !physical("Don't allow") || !safe(inspect())) return;
          end("Screen access wasn't allowed.", true);
        },
      },
    });
  }

  const exit = () => end("Clawtrate closed on this PC.");
  const disconnect = () => end("The connection to the bot ended.");
  if (closed.aborted) exit();
  else if (disconnected.aborted) disconnect();
  else if (!Number.isFinite(until) || until <= performance.now()) end(expired);
  else if (
    ![bot, requestedBy, program, service].every(
      (label) => label?.trim() && !/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(label),
    )
  )
    end("Clawtrate couldn't identify who would see this PC.");
  else {
    closed.addEventListener("abort", exit, { signal });
    disconnected.addEventListener("abort", disconnect, { signal });
    limit(until, expired);
    try {
      screen.watch(signal, safe);
    } catch {
      end(uncertain);
    }
  }

  const host: ComputerHost = {
    close: stop.press,
    async perform(action, cancel): Promise<ComputerResult> {
      const started = performance.now();
      if (cancel.aborted || signal.aborted || !safe(inspect()) || phase === "paused") return failed;
      if (action.action === "check") return { status: "ready" };
      if (action.action !== "screenshot" || pending || outgoing) return failed;
      return new Promise<ComputerResult>((resolve) => {
        pending = (result) => {
          pending = undefined;
          cancel.removeEventListener("abort", stop.press);
          resolve(result);
        };
        cancel.addEventListener("abort", stop.press, { once: true });
        if (phase === "idle") ask(started);
      });
    },
  };

  // Keep the raw host private. A caller must check again on its side of the promise,
  // immediately before handing the result to this run's synchronous reply.
  return {
    close: host.close,
    async perform(
      action: ComputerAction,
      cancel: AbortSignal,
      reply: (result: ComputerResult) => void,
    ) {
      const result = await host.perform(action, cancel);
      if (result.status !== "picture") return reply(result);
      const queued = outgoing;
      if (!queued || queued.picture !== result) return reply(failed);
      outgoing = undefined;
      if (cancel.aborted) {
        stop.press();
        return reply(failed);
      }
      if (!safe(inspect()) || phase !== "live") return reply(failed);
      if (performance.now() >= queued.expires) {
        end(stale);
        return reply(failed);
      }
      reply(result);
    },
  };
}
