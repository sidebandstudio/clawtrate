// What the page keeps in its storage, a person's unsent words first of all, on the disk soon after
// it is written (#5865). Chromium writes a page's storage there about once a minute by itself.

/** A write goes to the disk once nothing more was written for this long. */
const QUIET_MS = 1_000;
/** While somebody goes on typing, it goes there this often. */
const TYPING_MS = 5_000;

export function typedOnDisk(flush: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When the first write that isn't on the disk yet came. */
  let since: number | undefined;
  const now = () => {
    clearTimeout(timer);
    since = undefined;
    flush();
  };
  return {
    /** The page wrote something. */
    written() {
      // Never the time of day, which may be set back while somebody types.
      since ??= performance.now();
      clearTimeout(timer);
      timer = setTimeout(
        now,
        Math.min(QUIET_MS, Math.max(0, since + TYPING_MS - performance.now())),
      );
    },
    /**
     * At once: the app is about to end, also what the page hasn't said yet; or a message is about to
     * leave its box, and until its engine has it the disk is all that keeps it. Chromium doesn't say
     * when it is written.
     */
    now,
  };
}
