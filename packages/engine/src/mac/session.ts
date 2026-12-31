import type { ComputerActivity, ComputerHost, ComputerSession } from "../computer.ts";

const failed = { status: "failed" } as const;

/** Stop at the Mac before notifying the engine. Messages already in flight cannot reopen it. */
export function windowlessComputer(
  create: (userStopped: () => void) => ComputerHost,
  show: NonNullable<ComputerHost["activity"]>,
): ComputerHost {
  type Session = { notify: () => void; stop: () => void; end: AbortController };
  let active: Session | undefined;
  const retired = new WeakSet<() => void>();
  let control: ComputerSession | undefined;
  const host = create(() => active?.stop());

  function close(current: Session) {
    if (active !== current) return;
    active = undefined;
    retired.add(current.notify);
    current.end.abort();
    control?.close();
    host.closePreview?.();
    host.close();
    show(null);
  }

  function begin(notify: () => void) {
    const current: Session = {
      notify,
      end: new AbortController(),
      stop() {
        if (active !== current) return;
        close(current);
        notify();
      },
    };
    return current;
  }

  return {
    activity(actor: ComputerActivity | null) {
      if (actor && retired.has(actor.stop)) return;
      if (active && active.notify !== actor?.stop) close(active);
      if (!actor) return;
      const current = (active ??= begin(actor.stop));
      show({ ...actor, stop: current.stop });
    },
    async perform(action, signal) {
      if (action.action === "check") return host.perform(action, signal);
      const current = active;
      if (!current) return failed;
      const { typed, ...result } = await host.perform(
        action,
        AbortSignal.any([signal, current.end.signal]),
      );
      // How much of a text went in is true whatever ended it.
      return { ...(active === current ? result : failed), ...(typed && { typed }) };
    },
    close: () => host.close(),
    ...(host.prepareCapture && {
      async prepareCapture(signal: AbortSignal) {
        const current = active;
        if (!current) return { status: "capture-failed" as const };
        const result = await host.prepareCapture!(AbortSignal.any([signal, current.end.signal]));
        return current === active ? result : { status: "capture-failed" as const };
      },
    }),
    ...(host.preview && {
      async preview(full: boolean) {
        const current = active;
        if (!current) return failed;
        const frame = await host.preview!(full);
        return current === active ? frame : failed;
      },
      closePreview: () => host.closePreview?.(),
    }),
    ...(host.controller && {
      controller(): ComputerSession {
        const current = active;
        if (!current) return { perform: async () => failed, close() {} };
        control?.close();
        const driver = host.controller!();
        const lease: ComputerSession = {
          ...(driver.released && { released: () => driver.released!() }),
          async perform(action, signal, until) {
            if (control !== lease) return failed;
            const result = await driver.perform(
              action,
              AbortSignal.any([signal, current.end.signal]),
              until,
            );
            return control === lease && active === current ? result : failed;
          },
          close() {
            if (control !== lease) return;
            control = undefined;
            driver.close();
          },
        };
        control = lease;
        return lease;
      },
    }),
  };
}
