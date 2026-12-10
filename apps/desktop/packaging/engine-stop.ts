// How `pnpm engine:package` stops on Ctrl-C or SIGTERM. Every outside tool runs through
// `spawnSync`, which blocks the event loop, so a signal that comes while one runs is only queued:
// its handler runs once the loop turns. The run turns it after each step (`checkpoint`), so a
// queued signal cleans up, and the run writes nothing more once a stop was asked for.
import { Stop } from "./release-beta.ts";

export class Stopping {
  /** The signal that asked the run to stop, once one has. */
  signal: NodeJS.Signals | null = null;
  private readonly cleanups: Array<() => void> = [];
  private readonly exit: (code: number) => void;

  constructor(exit: (code: number) => void = (code) => process.exit(code)) {
    this.exit = exit;
  }

  /** Runs `cleanup` on a signal or an exit, newest first, until the returned call takes it off. */
  onStop(cleanup: () => void): () => void {
    this.cleanups.push(cleanup);
    return () => {
      const at = this.cleanups.lastIndexOf(cleanup);
      if (at !== -1) this.cleanups.splice(at, 1);
    };
  }

  private runCleanups = () => {
    for (const cleanup of this.cleanups.splice(0).reverse()) {
      try {
        cleanup();
      } catch (error) {
        console.error((error as Error).message);
      }
    }
  };

  private handle = (signal: NodeJS.Signals) => {
    if (this.signal) return;
    this.signal = signal;
    this.runCleanups();
    this.exit(130);
  };

  /** Listens for SIGINT, SIGTERM and the process's exit; the returned call stops listening. */
  install(): () => void {
    process.on("SIGINT", this.handle);
    process.on("SIGTERM", this.handle);
    process.on("exit", this.runCleanups);
    return () => {
      process.off("SIGINT", this.handle);
      process.off("SIGTERM", this.handle);
      process.off("exit", this.runCleanups);
    };
  }

  /** Lets a signal queued during a blocking step run its handler; stops the run if one did. */
  async checkpoint(): Promise<void> {
    // Twice: called from the loop's poll phase, the first turn reaches the check phase without
    // polling again, and a signal is read in the poll phase. The second always passes one.
    for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setImmediate(resolve));
    if (this.signal) throw new Stop(`Stopped by ${this.signal}. Nothing was written.`);
  }
}
