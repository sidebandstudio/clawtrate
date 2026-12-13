import { spawn } from "node:child_process";
import type { startKeeper } from "../../src/setup/attempt-lock.ts";

/**
 * A keeper whose shell ends when it is told to, while a child of its group, which ignores the
 * signal, keeps the lock's descriptor open `seconds` longer: what a keeper's pause can be when a
 * busy or sleeping Mac hasn't yet let it end.
 */
export function lingeringKeeper(seconds: number): typeof startKeeper {
  const loop = `(trap '' TERM; sleep ${seconds}) & while :; do sleep 0.05; done`;
  return ((lockFile: string, _pgid: number, fd: number | null, platform: NodeJS.Platform) => {
    const options = { env: { PATH: "/usr/bin:/bin" }, detached: true } as const;
    const child =
      platform === "darwin"
        ? spawn("/bin/sh", ["-c", loop], { ...options, stdio: ["ignore", "ignore", "ignore", fd!] })
        : spawn("/usr/bin/flock", ["-s", lockFile, "/bin/sh", "-c", loop], {
            ...options,
            stdio: "ignore",
          });
    child.unref();
    return child;
  }) as unknown as typeof startKeeper;
}
