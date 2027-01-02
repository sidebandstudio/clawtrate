// The part of the Agent Client Protocol (ACP, version 1) this adapter speaks, written from the
// protocol's schema: only the fields it reads or sends. What an agent sends is checked where it is
// read; nothing here trusts a shape.

import { versionAlone } from "../tried.ts";

/** The protocol versions this adapter speaks. It asks for the highest. */
export const ACP_VERSIONS: readonly number[] = [1];

/** The version the agent answered `initialize` with, when this adapter speaks it. */
export function negotiatedVersion(answered: unknown): number | undefined {
  return typeof answered === "number" && ACP_VERSIONS.includes(answered) ? answered : undefined;
}

/**
 * The program reported a version this adapter was not proven on, or none it can read: it is not
 * run. A check that could not be made (no answer, the program ended) is another error.
 */
export class UnsupportedVersionError extends Error {
  override readonly name = "UnsupportedVersionError";
  /** What the program reported, when it reported a string. */
  readonly version: string | undefined;
  constructor(message: string, version: string | undefined) {
    super(message);
    this.version = version;
  }
}

/** The three numbers a version such as "1.19.6" or "v2.0.1" begins with; undefined without them. */
const numbersOf = (version: string): number[] | undefined =>
  /^v?(\d+)\.(\d+)\.(\d+)/.exec(versionAlone(version))?.slice(1).map(Number);

/**
 * Whether a version has anything after a dash past its three numbers, such as "1.5.30-rc.1",
 * "1.5.30-1" or "1.5.30-experimental". Which of those is a pre-release can't be told.
 */
const isDashed = (version: string): boolean => /^v?\d+\.\d+\.\d+-/u.test(versionAlone(version));

/**
 * Whether `version` is `first` or newer; undefined when it cannot be read. One with anything after
 * a dash past the numbers of `first` comes before it, as a pre-release does.
 */
export function isFrom(version: string, first: string): boolean | undefined {
  const parts = numbersOf(version);
  if (parts === undefined) return undefined;
  const from = numbersOf(first)!;
  const differs = parts.findIndex((part, index) => part !== from[index]);
  if (differs === -1) return !isDashed(version) || isDashed(first);
  return parts[differs]! > from[differs]!;
}

/** The protocol's error codes this adapter tells apart. */
export const ACP_ERRORS = {
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  authRequired: -32000,
  resourceNotFound: -32002,
} as const;

export interface AgentCapabilitiesV1 {
  readonly loadSession?: boolean;
  readonly mcpCapabilities?: { readonly http?: boolean; readonly sse?: boolean };
  readonly promptCapabilities?: {
    readonly image?: boolean;
    readonly embeddedContext?: boolean;
  };
  readonly sessionCapabilities?: {
    readonly resume?: unknown;
    readonly close?: unknown;
    /** Present when the agent deletes a conversation from its own list (`session/delete`). */
    readonly delete?: unknown;
    /** Present when the agent takes the client's instructions with a session. */
    readonly systemPrompt?: unknown;
  };
}

export interface InitializeResult {
  readonly protocolVersion?: unknown;
  readonly agentCapabilities?: AgentCapabilitiesV1;
  readonly agentInfo?: { readonly name?: unknown; readonly version?: unknown };
}

export interface McpServerHttp {
  readonly type: "http";
  readonly name: string;
  readonly url: string;
  readonly headers: readonly { readonly name: string; readonly value: string }[];
}

export interface TextBlock {
  readonly type: "text";
  readonly text: string;
}

/** What `session/new`, `session/load` and `session/resume` answer. */
export interface SessionSetup {
  readonly sessionId?: unknown;
  readonly configOptions?: unknown;
  readonly models?: unknown;
}

export interface PermissionOption {
  readonly optionId: string;
  readonly name: string;
  readonly kind?: string;
}

/** A value is a plain object, as JSON gives one. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A string, or undefined. */
export const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
