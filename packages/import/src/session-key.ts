// Chat keys and session ids as OpenClaw accepts them. Ported from OpenClaw (MIT, commit 82cdef4):
// toAgentStoreSessionKey in src/routing/session-key.ts, parseAgentSessionKeyParts in
// packages/session-url-contract/src/session-key.ts, and validateSessionId in
// src/config/sessions/paths.ts with the checkpoint name rule of transcript-file-names.ts.
// OpenClaw keeps the letter case of opaque peer ids in Signal and Matrix keys; such a key is
// kept here exactly as written, never folded.
import { normalizeAgentId } from "./agent-id.ts";

const SAFE_SESSION_ID = /^[\p{L}\p{N}][\p{L}\p{N}\p{M}._-]{0,127}$/u;
const CHECKPOINT =
  /^(.+)\.checkpoint\.([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.jsonl$/i;

/** A session id OpenClaw would name a transcript file by: `<id>.jsonl` directly in its folder. */
export function isSafeSessionId(id: string): boolean {
  return (
    id === id.trim() &&
    id === id.normalize("NFC") &&
    SAFE_SESSION_ID.test(id) &&
    Buffer.byteLength(`${id}.jsonl`, "utf8") <= 255 &&
    !CHECKPOINT.test(`${id}.jsonl`)
  );
}

function fold(key: string): string {
  const folded = key.toLowerCase();
  return folded.includes("signal:") || folded.includes("matrix:") || folded.includes(":thread:$")
    ? key
    : folded;
}

export function parseAgentKey(key: string): { agentId: string; rest: string } | undefined {
  if (key.slice(0, 6).toLowerCase() !== "agent:") return undefined;
  const end = key.indexOf(":", 6);
  if (end === -1) return undefined;
  const agentId = key.slice(6, end).trim();
  const rest = key.slice(end + 1);
  return agentId && rest && !rest.startsWith(":") ? { agentId, rest } : undefined;
}

/** The key OpenClaw stores chat `key` of bot `agent` under: `main` and `agent:main:main` are one. */
export function storeKey(agent: string, key: string): string {
  const raw = key.trim();
  const lowered = raw.toLowerCase();
  if (!raw || lowered === "main") return `agent:${normalizeAgentId(agent)}:main`;
  const normalized = fold(raw);
  const parsed = parseAgentKey(normalized);
  if (parsed) return `agent:${parsed.agentId}:${parsed.rest}`;
  if (lowered.startsWith("agent:")) return normalized;
  return `agent:${normalizeAgentId(agent)}:${normalized}`;
}
