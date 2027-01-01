// Why a command of the `clawtrate-engine` program refused, as the fixed word `--json` prints in
// `{ "refused": "<reason>" }`; the person reads the error's own sentence.

import type { UpdateRoomSaid } from "./update-words.ts";

export type RefusalReason =
  /** An argument the command can't take. */
  | "usage"
  /** The command is not available on this system. */
  | "platform"
  /** Run as root. */
  | "root"
  /** No engine answers in the home. */
  | "no-engine"
  /** The engine is busy with other requests. */
  | "busy"
  /** `pair` has no address a device could reach the engine at. */
  | "no-address"
  /** `pair --tailscale`: Tailscale can't serve the engine. */
  | "tunnel"
  /** `lan on` or `lan off`: the engine can't listen on the local network, or refused to. */
  | "lan"
  /** `pair` run as root, and the engine couldn't confirm it was the computer's administrator. */
  | "not-administrator"
  /** The engine's own key is gone, and only a person here asks for a new one (`--new-key`). */
  | "key-gone"
  /** The engine's own key can't be read, or the file in its place can't be moved for a new one. */
  | "key-unreadable"
  /** Several people use the engine, and no device can be marked here: `sudo` asks for no password. */
  | "mark-unconfirmable"
  /** The same, as the bots' account isn't an administrator. */
  | "mark-not-administrator"
  /** The tunnel took too long to answer; no code was made. */
  | "slow"
  /** The home's settings file can't be read or understood. */
  | "settings"
  /** A link, a folder or a file the engine did not write is at the service's unit's path. */
  | "unit-not-ours"
  /** An engine the service does not run holds the home. */
  | "engine-running"
  /** A path or a PATH a service's unit can't carry. */
  | "unit-value"
  /** A Mac with nobody logged in at its screen, so the service has no session to load into. */
  | "no-session"
  /** `service install`: the service's engine ends at once, as another program holds its port. */
  | "port-in-use"
  /** `update`: the engine was not run from a release package, so it can't update itself. */
  | "not-packaged"
  /** `update`: the feed or its signature could not be fetched. */
  | "no-feed"
  /** `update`: the feed is not signed by a key the engine holds. */
  | "bad-signature"
  /** `update`: the signed feed can't be read as a release. */
  | "bad-feed"
  /** `update`: the release has no package for this system and architecture. */
  | "no-file"
  /** `update`: the feed's version is older than the running one. */
  | "not-newer"
  /** `update`: the package's size or hash is not the feed's. */
  | "bad-download"
  /** `update`: the package's contents, signature or version did not pass. */
  | "bad-package"
  /** `update`: the new version's engine did not come up, so the one that ran before is back. */
  | "rolled-back"
  /** `update`: neither the new version's engine nor the one that ran before came up. */
  | "not-running"
  /** `update --back`: no earlier version is kept. */
  | "no-previous"
  /** `update`: the new version migrates the record, and there is not room to copy it first. */
  | "no-room"
  /** `update`: the new version migrates the record, and it could not be copied first. */
  | "no-copy"
  /** `update --back`: the version kept reads only an older record than the update left. */
  | "record-newer"
  /** `update`: the disk filled up while the new version was downloaded or put in place. */
  | "disk-full"
  /** `update`: an error that is no file's or folder's. */
  | "unexpected"
  /** Anything else. */
  | "failed";

export class Refusal extends Error {
  readonly reason: RefusalReason;
  /** With `no-room`: how many bytes more have to be free. */
  readonly missing: number | undefined;
  /** With `no-room`: the bytes that have to be free, and those that are. */
  readonly room: UpdateRoomSaid | undefined;
  constructor(
    message: string,
    reason: RefusalReason,
    options?: ErrorOptions & { missing?: number; room?: UpdateRoomSaid },
  ) {
    super(message, options);
    this.name = "Refusal";
    this.reason = reason;
    this.missing = options?.missing;
    this.room = options?.room;
  }
}

/** The reason for `error`: its own, `usage` for arguments Node's parser refused, else `failed`. */
export const refusalOf = (error: unknown): RefusalReason => {
  if (error instanceof Refusal) return error.reason;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_PARSE_ARGS_") ? "usage" : "failed";
};

/** What `--json` prints for a refusal: one line of JSON. */
export const refusalJson = (error: unknown): string => {
  const said = error instanceof Refusal ? error : undefined;
  const refused = refusalOf(error);
  return `${JSON.stringify({ refused, missing: said?.missing, room: said?.room })}\n`;
};
