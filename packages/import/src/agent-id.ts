// An agent id as OpenClaw names its folders and keys with it.
// Ported from OpenClaw's packages/normalization-core/src/agent-id.ts (MIT, commit 82cdef4).

const DEFAULT_AGENT_ID = "main";
const VALID_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const INVALID_CHARS_RE = /[^a-z0-9_-]+/g;
const LEADING_DASH_RE = /^-+/;

export function normalizeAgentId(value: string | undefined | null): string {
  const trimmed = (value ?? "").trim();
  const normalized = trimmed.toLowerCase();
  if (VALID_ID_RE.test(trimmed)) return normalized;
  const dashed = normalized.replace(INVALID_CHARS_RE, "-").replace(LEADING_DASH_RE, "");
  let end = dashed.length;
  while (end > 0 && dashed[end - 1] === "-") end -= 1;
  return dashed.slice(0, Math.min(end, 64)) || DEFAULT_AGENT_ID;
}
