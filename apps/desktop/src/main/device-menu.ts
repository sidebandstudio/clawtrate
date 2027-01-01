/** A native press belongs to the local connection that offered it. No code travels with it. */
export type DeviceChoice = { origin: string; click(): void };

export function deviceMenuRequest(
  current: () => string | null,
  open: () => void,
  signal: () => void,
) {
  let pending: string | null = null;
  return {
    choice(): DeviceChoice | null {
      const origin = current();
      if (pending !== origin) pending = null;
      if (origin === null) return null;
      return {
        origin,
        click() {
          // A native menu can stay open while the person switches computers.
          if (current() !== origin || pending === origin) return;
          pending = origin;
          open();
          signal();
        },
      };
    },
    take() {
      const origin = pending;
      pending = null;
      return origin !== null && origin === current() ? origin : null;
    },
  };
}

/** The Dock has only the extra action. Windows has no Mac activity or quit lines. */
export function deviceMenus<T>(platform: string, choice: DeviceChoice | null, usual: T[]) {
  const line = choice && { label: "Connect a device…", click: choice.click };
  const dock = platform === "darwin" && line ? [line] : [];
  if (platform === "win32") return { dock, tray: line ? [line] : [] };
  return { dock, tray: dock.length ? [...usual.slice(0, -1), ...dock, ...usual.slice(-1)] : usual };
}
