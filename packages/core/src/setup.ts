// Setting up on this computer: the OpenClaw versions this build was tested with and installs, why
// a sandboxed run couldn't look, and the host's own platform.

/** The OpenClaw version this build is tested against (`docs/decisions.md`). */
export const TESTED_OPENCLAW_VERSION = "2026.10.6";

/**
 * Why a run that must look in a sandbox couldn't (`docs/development/setup.md`):
 * it was given none; its description's place or shape; its home and working
 * folder; its development instance's state, ownership or config; or a pairing
 * its scenario doesn't offer.
 */
export type SetupRefusal = "missing" | "file" | "home" | "state" | "pairing";

/** The pinned OpenClaw release used by the desktop installer. */
export const INSTALL_OPENCLAW_VERSION = "2026.11.13";

/**
 * Every OpenClaw version Clawtrate's setup installs or has installed, the pin among them: an
 * install whose records name one of these is Clawtrate's own after the pin moves on. A version
 * is never taken out. The next pin is added before the pin moves to it, so a Mac set up on it
 * is still recognised if that move is undone.
 */
export const INSTALL_OPENCLAW_VERSIONS: readonly string[] = [
  "2026.11.10",
  "2026.11.11",
  "2026.11.12",
  "2026.11.13",
];

/** The host's own computer: its `process.platform`. */
export type SetupOffer = { platform: string };
