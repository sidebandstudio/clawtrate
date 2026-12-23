import type { ComputerActivity, ComputerHost } from "../computer.ts";

/** The bot and all its viewers share a single Stop action on the Mac. */
export function computerActivity(host: ComputerHost | null, stop: () => void) {
  if (!host?.activity) return;
  const notify = host.activity.bind(host);
  type Watcher = {
    name: string | undefined;
    leave: () => void;
    timer: NodeJS.Timeout;
    stopTurn: () => void;
  };
  const watching = new Map<AbortSignal, Watcher>();
  let controller: AbortSignal | undefined;
  let bot: { name: string; waiting?: true } | undefined;
  let current: ComputerActivity | null = null;

  function update() {
    const controlling = controller && watching.get(controller);
    // Keep the same watching device while it is present. Poll order must not flicker the menu.
    const viewer = watching.values().next().value;
    const actor = controlling
      ? { kind: "controlling" as const, name: controlling.name }
      : bot !== undefined
        ? { kind: "bot" as const, ...bot }
        : viewer && { kind: "watching" as const, name: viewer.name };
    if (!actor) {
      if (current) {
        current = null;
        notify(null);
      }
      return;
    }
    const waiting = actor.kind === "bot" && actor.waiting === true;
    const waited = current?.kind === "bot" && current.waiting === true;
    if (actor.kind === current?.kind && actor.name === current.name && waiting === waited) return;
    const cancel: () => void =
      current?.stop ??
      (() => {
        if (current?.stop !== cancel) return;
        for (const viewer of watching.values()) viewer.stopTurn();
        clear();
        stop();
      });
    current = { ...actor, stop: cancel };
    notify(current);
  }

  function clear() {
    for (const [socket, watcher] of watching) {
      clearTimeout(watcher.timer);
      socket.removeEventListener("abort", watcher.leave);
    }
    watching.clear();
    controller = undefined;
    bot = undefined;
    update();
  }

  return {
    active: () => current !== null,
    /** What the Mac's own Stop does. */
    stop: () => current?.stop(),
    /** `waiting`: while the person uses the Mac. */
    bot(name: string | undefined, waiting = false) {
      bot = name === undefined ? undefined : { name, ...(waiting && { waiting }) };
      update();
    },
    watch(socket: AbortSignal, name: string | undefined, idleMs: number, stopTurn: () => void) {
      const last = watching.get(socket);
      if (last) {
        last.timer.refresh();
        last.stopTurn = stopTurn;
        if (last.name === name) return;
        last.name = name;
      } else {
        const leave = () => {
          const watcher = watching.get(socket);
          if (watcher?.leave !== leave) return;
          clearTimeout(watcher.timer);
          socket.removeEventListener("abort", leave);
          watching.delete(socket);
          update();
        };
        socket.addEventListener("abort", leave, { once: true });
        watching.set(socket, { name, leave, stopTurn, timer: setTimeout(leave, idleMs).unref() });
      }
      update();
    },
    control(socket: AbortSignal | undefined) {
      controller = socket;
      update();
    },
    clear,
  };
}
