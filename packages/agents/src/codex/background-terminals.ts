// The two requests about the commands a Codex conversation has running in the background. Codex
// leaves them out of the TypeScript it generates, as they are experimental, so these are written by
// hand from its Rust types: openai/codex rust-v0.171.0,
// codex-rs/app-server-protocol/src/protocol/v2/thread.rs (Apache-2.0, see protocol/LICENSE).

import type { LegacyAppPathString } from "./protocol/LegacyAppPathString.ts";

/** A command still running: its work item, and Codex's own id for it, not the computer's. */
export interface ThreadBackgroundTerminal {
  readonly itemId: string;
  readonly processId: string;
  readonly command: string;
  readonly cwd: LegacyAppPathString;
  readonly osPid: number | null;
  readonly cpuPercent: number | null;
  readonly rssKb: number | null;
}

/** `thread/backgroundTerminals/list` */
export interface ThreadBackgroundTerminalsListParams {
  readonly threadId: string;
  readonly cursor?: string | null;
  readonly limit?: number | null;
}

export interface ThreadBackgroundTerminalsListResponse {
  readonly data: readonly ThreadBackgroundTerminal[];
  /** Where the next page starts; null on the last. */
  readonly nextCursor: string | null;
}

/** `thread/backgroundTerminals/terminate` */
export interface ThreadBackgroundTerminalsTerminateParams {
  readonly threadId: string;
  readonly processId: string;
}

export interface ThreadBackgroundTerminalsTerminateResponse {
  readonly terminated: boolean;
}
