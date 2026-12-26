// Setting up on this computer: the OpenClaw version this build installs, why a sandboxed run
// couldn't look, and the host's own platform.

/**
 * Why a run that must look in a sandbox couldn't (`docs/development/setup.md`):
 * it was given none; its description's place or shape; its home and working
 * folder; its development instance's state, ownership or config; or a pairing
 * its scenario doesn't offer.
 */
export type SetupRefusal = "missing" | "file" | "home" | "state" | "pairing";

/** The pinned OpenClaw release used by the desktop installer. */
export const INSTALL_OPENCLAW_VERSION = "2026.11.13";

/** The host's own computer: its `process.platform`. */
export type SetupOffer = { platform: string };
