import type { ComputerAction, ComputerHost, ComputerResult } from "@clawtrate/engine";

export type ComputerRequest =
  { type: "computer"; id: number; action: ComputerAction } | { type: "computer-end" };
export type ComputerReply = { type: "computer-result"; id: number; result: ComputerResult };

/** The same private port that carries the engine's start and stop. Never a renderer channel. */
interface Port<Message> {
  postMessage(message: Message): void;
  on(event: "message", listener: (event: { data: unknown }) => void): unknown;
}

/** The utility process. A late answer cannot satisfy the next call. */
export function computerOnPort(port: Port<ComputerRequest>): ComputerHost {
  let next = 0;
  let pending: ((result: ComputerResult) => void) | undefined;
  const close = () => {
    pending?.({ status: "failed" });
    port.postMessage({ type: "computer-end" });
  };
  port.on("message", ({ data }) => {
    const reply = data as ComputerReply | null;
    if (reply?.type === "computer-result" && reply.id === next) pending?.(reply.result);
  });
  return {
    close,
    perform(action, signal) {
      if (pending || signal.aborted) return Promise.resolve({ status: "failed" });
      return new Promise((resolve) => {
        const timer = setTimeout(close, 30000);
        pending = (result) => {
          clearTimeout(timer);
          signal.removeEventListener("abort", close);
          pending = undefined;
          resolve(result);
        };
        signal.addEventListener("abort", close, { once: true });
        port.postMessage({ type: "computer", id: ++next, action });
      });
    },
  };
}

/** The main process. The port and its driver belong to one start of the engine. */
export function serveComputer(port: Port<ComputerReply>, host: ComputerHost): () => void {
  let stopped = false;
  let active: AbortController | undefined;
  const end = () => {
    active?.abort();
    active = undefined;
    host.close();
  };
  port.on("message", ({ data }) => {
    const request = data as ComputerRequest | null;
    if (stopped) return;
    if (request?.type === "computer-end") return end();
    if (request?.type !== "computer" || active) return;
    const call = (active = new AbortController());
    const reply = (result: ComputerResult) => {
      if (active !== call) return;
      active = undefined;
      port.postMessage({ type: "computer-result", id: request.id, result });
    };
    void host.perform(request.action, call.signal).then(reply, () => reply({ status: "failed" }));
  });
  return () => {
    stopped = true;
    end();
  };
}
