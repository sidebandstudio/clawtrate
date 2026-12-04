import { T3_WINDOW_MS, type T3CatchReturn } from "@clawtrate/core";

/** The approval sheet hands a navigation to the attempt that opened it. */
export type T3ReturnNavigation = {
  origin: string;
  receive: (
    address: string,
    method: string,
    sourceOrigin: string,
    allowedOrigins: readonly string[],
  ) => boolean;
};

/** The callback address is passed through once. The attempt keeps only its expected return. */
export function createT3Return() {
  let current: T3ReturnNavigation | null = null;
  let stop = () => {};
  const catchReturn: T3CatchReturn = async (returnTo, state, signal) => {
    stop();
    const target = parse(returnTo);
    if (signal.aborted || !target || target.protocol !== "http:" || target.hostname !== "127.0.0.1")
      return { taken: true };

    const expires = Date.now() + T3_WINDOW_MS;
    let settle: (address: string | null) => void = () => {};
    const returned = new Promise<string | null>((resolve) => {
      settle = resolve;
    });
    const timer = setTimeout(() => finish(null), T3_WINDOW_MS);
    const abort = () => finish(null);
    function finish(address: string | null) {
      if (current !== navigation) return;
      current = null;
      stop = () => {};
      signal.removeEventListener("abort", abort);
      clearTimeout(timer);
      const complete = settle;
      settle = () => {};
      complete(address);
    }
    const navigation: T3ReturnNavigation = {
      origin: target.origin,
      receive(address, method, sourceOrigin, allowedOrigins) {
        if (current !== navigation) return false;
        if (Date.now() >= expires) {
          finish(null);
          return false;
        }
        if (method !== "GET" || !allowedOrigins.includes(sourceOrigin)) return false;
        const url = parse(address);
        if (
          !url ||
          url.origin !== target.origin ||
          url.pathname !== target.pathname ||
          url.username ||
          url.password ||
          url.hash
        )
          return false;
        if (!matchesState(url.search, state)) return false;
        finish(address);
        return true;
      },
    };
    current = navigation;
    stop = abort;
    signal.addEventListener("abort", abort, { once: true });
    return { listening: true, returned };
  };
  return { catchReturn, navigation: () => current };
}

function matchesState(query: string, state: string): boolean {
  // React Native's URLSearchParams can throw on a malformed escape.
  try {
    const states = new URLSearchParams(query).getAll("state");
    return states.length === 1 && states[0] === state;
  } catch {
    return false;
  }
}

function parse(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
