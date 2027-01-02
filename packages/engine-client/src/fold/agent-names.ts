// Its own module, with no values from the engine's wire, so a screen can name an agent without
// loading the wire (the fixture's Get help does: \`commands/help.ts\`).
import type { BotAgent } from "@clawtrate/engine/wire";

/** The agents' names, as a person reads them. */
export const AGENT_NAMES: Readonly<Record<BotAgent, string>> = {
  codex: "Codex",
  claude: "Claude Code",
  opencode: "OpenCode",
  kiro: "Kiro",
  copilot: "GitHub Copilot",
  pi: "pi",
  antigravity: "Antigravity",
};
