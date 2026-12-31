import type {
  ComputerAction,
  ComputerActivity,
  ComputerHost,
  ComputerResult,
  ComputerPreview,
} from "@clawtrate/engine";
import type { AvatarColor } from "@clawtrate/core/avatar";

type Actor =
  | { kind: "bot"; name: string; waiting?: true | undefined }
  | { kind: "watching" | "controlling"; name: string | undefined };
export type ComputerRequest =
  | { type: "computer-show"; session: number; actor: Actor }
  | { type: "computer-hide"; session: number }
  | { type: "computer-cursor"; colour: AvatarColor | undefined }
  | { type: "computer"; id: number; action: ComputerAction; session?: number }
  | { type: "computer-end"; session?: number }
  | { type: "computer-preview"; id: number; full: boolean; session?: number };
export type ComputerReply =
  | { type: "computer-stopped"; session: number }
  | { type: "computer-result"; id: number; result: ComputerResult }
  | { type: "computer-frame"; id: number; frame: ComputerPreview };

/** The same private port that carries the engine's start and stop. Never a renderer channel. */
interface Port<Message> {
  postMessage(message: Message): void;
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
}

/** The utility process. A late answer cannot satisfy the next call. */
export function computerOnPort(port: Port<ComputerRequest>, useActivity = false): ComputerHost {
  let next = 0;
  let view = 0;
  let last = 0;
  let current: { session: number; stop: () => void } | undefined;
  const retired = new WeakSet<() => void>();
  const stamp = () => (current ? { session: current.session } : {});
  let reading: ((frame: ComputerPreview) => void) | undefined;
  let pending: ((result: ComputerResult, stopped?: boolean) => void) | undefined;
  const counts = new Map<number, (result: ComputerResult) => void>();
  const cancel = (stopped = false) => {
    reading?.({ status: "failed" });
    pending?.({ status: "failed" }, stopped);
  };
  const close = () => {
    cancel();
    port.postMessage({ type: "computer-end", ...stamp() });
  };
  function retire() {
    const old = current!;
    current = undefined;
    retired.add(old.stop);
    cancel(true);
    return old;
  }
  function activity(actor: ComputerActivity | null) {
    if (actor && retired.has(actor.stop)) return;
    if (current && current.stop !== actor?.stop)
      port.postMessage({ type: "computer-hide", session: retire().session });
    if (!actor) return;
    const { stop, ...label } = actor;
    current ??= { session: ++last, stop };
    port.postMessage({ type: "computer-show", session: current.session, actor: label });
  }
  port.on("message", ({ data }) => {
    const reply = data as ComputerReply | null;
    if (reply?.type === "computer-stopped" && current && reply.session === current.session)
      retire().stop();
    if (reply?.type === "computer-frame" && reply.id === view) reading?.(reply.frame);
    if (reply?.type === "computer-result") {
      counts.get(reply.id)?.(reply.result);
      if (reply.id === next) pending?.(reply.result);
    }
  });
  return {
    close,
    cursor: (colour) => port.postMessage({ type: "computer-cursor", colour }),
    ...(useActivity && { activity }),
    preview(full) {
      if (reading || (useActivity && !current)) return Promise.resolve({ status: "failed" });
      return new Promise((resolve) => {
        const timer = setTimeout(() => reading?.({ status: "failed" }), 5500);
        reading = (frame) => {
          clearTimeout(timer);
          reading = undefined;
          resolve(frame);
        };
        port.postMessage({ type: "computer-preview", id: ++view, full, ...stamp() });
      });
    },
    perform(action, signal) {
      if (pending || signal.aborted || (useActivity && !current && action.action !== "check"))
        return Promise.resolve({ status: "failed" });
      return new Promise((resolve) => {
        const timer = setTimeout(close, 30000);
        const id = ++next;
        pending = (result, stopped) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", close);
          pending = undefined;
          if (!stopped || action.action !== "type") return resolve(result);
          // Release the port now. Only this call can still receive its count.
          const deadline = setTimeout(() => finish(result), 250);
          function finish({ typed }: ComputerResult) {
            clearTimeout(deadline);
            counts.delete(id);
            resolve({ status: "failed", ...(typed && { typed }) });
          }
          counts.set(id, finish);
        };
        signal.addEventListener("abort", close, { once: true });
        port.postMessage({ type: "computer", id, action, ...stamp() });
      });
    },
  };
}

/** The main process. The port and its driver belong to one start of the engine. */
export function serveComputer(port: Port<ComputerReply>, host: ComputerHost): () => void {
  let stopped = false;
  let active: AbortController | undefined;
  let last = 0;
  let shown: { session: number; stop: () => void } | undefined;
  const abort = () => {
    active?.abort();
    active = undefined;
  };
  function hide() {
    shown = undefined;
    abort();
    host.activity?.(null);
  }
  function show(session: number, actor: Actor) {
    if (!host.activity || !Number.isSafeInteger(session) || session < 1) return;
    if (session !== shown?.session) {
      if (session <= last) return;
      if (shown) hide();
      last = session;
      shown = {
        session,
        stop() {
          if (shown?.session !== session) return;
          // Stop at the app first. Input already travelling on the port is now stale.
          hide();
          port.postMessage({ type: "computer-stopped", session });
        },
      };
    }
    host.activity({ ...actor, stop: shown.stop });
  }
  port.on("message", ({ data }) => {
    const request = data as ComputerRequest | null;
    if (stopped || !request) return;
    if (request.type === "computer-show") return show(request.session, request.actor);
    if (request.type === "computer-cursor") return host.cursor?.(request.colour);
    if (request.session !== shown?.session) return;
    if (request.type === "computer-hide") return hide();
    if (request.type === "computer-end") {
      abort();
      host.close();
      return;
    }
    if (
      host.activity &&
      !shown &&
      !(request.type === "computer" && request.action.action === "check")
    )
      return;
    if (request.type === "computer-preview") {
      const send = (frame: ComputerPreview) => {
        if (!stopped && request.session === shown?.session)
          port.postMessage({ type: "computer-frame", id: request.id, frame });
      };
      if (host.preview)
        void host.preview(request.full).then(send, () => send({ status: "failed" }));
      else send({ status: "failed" });
      return;
    }
    if (request?.type !== "computer" || active) return;
    const call = (active = new AbortController());
    const reply = (result: ComputerResult) => {
      if (active === call) active = undefined;
      else if (stopped || request.action.action !== "type") return;
      else result = { status: "failed", typed: result.typed };
      port.postMessage({ type: "computer-result", id: request.id, result });
    };
    void host.perform(request.action, call.signal).then(reply, () => reply({ status: "failed" }));
  });
  return () => {
    if (stopped) return;
    stopped = true;
    if (shown) hide();
    else {
      abort();
      host.close();
    }
  };
}
