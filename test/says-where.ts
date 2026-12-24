// A wait in a test that takes long says where it is: a test that runs into its limit names only itself.

/** The system's own, whatever a test puts in its place. */
const { setTimeout, clearTimeout } = globalThis;
/** Less than a test's own limit (`testTimeout`, 15 s). */
const LONG_MS = 12_000;

/** Prints where it was called from unless what it gives is called within `ms`. */
export function saysWhere(ms = LONG_MS): () => void {
  const { stack = "" } = new Error("Still waiting here.");
  const told = setTimeout(() => console.error(stack), ms);
  told.unref();
  return () => clearTimeout(told);
}
