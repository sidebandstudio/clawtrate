// Reads the `- Label: value` lines of a workspace's IDENTITY.md, as OpenClaw does.
// Ported from OpenClaw's src/agents/identity-file.ts (MIT, commit 82cdef4).

export type IdentityFile = { name?: string; emoji?: string; theme?: string; avatar?: string };

const FIELDS = ["name", "emoji", "theme", "avatar"] as const;

const PLACEHOLDERS = new Set([
  "not set yet",
  "pick something you like",
  "ai? robot? familiar? ghost in the machine? something weirder?",
  "how do you come across? sharp? warm? chaotic? calm?",
  "your signature - pick one that feels right",
  "workspace-relative path, http(s) url, or data uri",
]);

function normalizeValue(value: string): string {
  let normalized = value
    .trim()
    .replace(/^[*_`\s]+|[*_`\s]+$/g, "")
    .trim();
  if (normalized.startsWith("(") && normalized.endsWith(")"))
    normalized = normalized.slice(1, -1).trim();
  return normalized.replace(/[–—]/g, "-").replace(/\s+/g, " ").toLowerCase();
}

function parseLine(line: string): { label: string; value: string } | undefined {
  const cleaned = line
    .trim()
    .replace(/^\s*-\s*/, "")
    .replace(/^([*_`]+)([A-Za-z]+):\1/u, "$2:");
  const colon = cleaned.indexOf(":");
  if (colon === -1) return undefined;
  return {
    label: cleaned.slice(0, colon).replace(/[*_`]/g, "").trim().toLowerCase(),
    value: cleaned.slice(colon + 1),
  };
}

function stripDecoration(value: string): string {
  let cleaned = value.trim();
  for (;;) {
    const paired = cleaned.match(/^(\*{1,2}|_{1,2}|`+)([\s\S]+)\1$/u);
    if (!paired?.[1] || paired[2] === undefined) return cleaned;
    cleaned = paired[2].trim();
    if (paired[1].startsWith("`")) return cleaned;
  }
}

export function parseIdentity(content: string): IdentityFile {
  const identity: IdentityFile = {};
  for (const line of content.split(/\r?\n/)) {
    const parsed = parseLine(line);
    if (!parsed) continue;
    const value = stripDecoration(parsed.value);
    if (!value || PLACEHOLDERS.has(normalizeValue(value))) continue;
    const field = FIELDS.find((each) => each === parsed.label);
    if (field) identity[field] = value;
  }
  return identity;
}
