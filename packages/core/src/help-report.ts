// Get help's outgoing text (#5792). Build it afresh from known kinds. A check's displayed
// words can include names, folders and error text, even when the engine wrote them.
import type { HostInfo } from "./bridge.ts";
import type { HelpCheck, HelpCheckId } from "./diagnostics.ts";
import type { EngineAgentKind } from "./types.ts";

// The Mac accepts only this exact link. No report content goes into it.
export const REPORT_EMAIL = "hello@sideband.studio";
export const REPORT_MAILTO = `mailto:${REPORT_EMAIL}?subject=Clawtrate%20problem%20report`;

const PROGRAMS: Record<EngineAgentKind, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  kiro: "Kiro",
  copilot: "GitHub Copilot",
};

const LABELS: Partial<Record<HelpCheckId, string>> = {
  engine: "Engine connection",
  computer: "Work computer",
  program: "Program check",
  subscription: "Subscription check",
  folder: "Bot folder",
  space: "Free space",
  attempt: "Failed run",
};

const FINDINGS = {
  offline: "Clawtrate isn’t connected to the engine.",
  silent: "The engine didn’t answer the checks.",
  older: "The engine is too old to run the checks.",
  away: "The work computer isn’t connected.",
  duplicate: "Two computers connected as the same work computer.",
  missing: "The program isn’t installed.",
  unavailable: "The program wasn’t available.",
  "run-unavailable": "The program wasn’t available for this run.",
  unchecked: "Clawtrate couldn’t check the program.",
  subscription: "The subscription is no longer available.",
  moved: "The subscription’s folder changed.",
  limit: "The subscription reached its usage limit.",
  folder: "The bot’s folder is missing.",
  space: "The engine’s computer is low on space.",
  busy: "The program was busy and didn’t take the run.",
  "usage-limit": "The run stopped at a usage limit.",
  "not-found": "The program was missing when the run started.",
  "process-ended": "The program stopped during the run.",
  "engine-restarted": "The engine restarted during the run.",
  "model-refused": "The program refused the chosen model.",
  "home-changed": "The run couldn’t start because the subscription’s folder changed.",
  "choice-needed": "The run needed a model to be chosen.",
  "machine-away": "The work computer disconnected during the run.",
  other: "The run failed.",
};

export type HelpFinding = keyof typeof FINDINGS;
export type ReportLine = { label: string; text: string; finding: boolean };

const versionNumber = (value: unknown): string | undefined =>
  typeof value === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value) ? value : undefined;

/** Validate the whole field before any truncation. Never accept arbitrary build labels. */
export function reportProgramVersion(agent: EngineAgentKind, value?: string): string | undefined {
  if (typeof value !== "string") return undefined;
  if (agent === "claude") return versionNumber(value.replace(/ \(Claude Code\)$/, ""));
  if (agent === "codex") return versionNumber(value.replace(/^codex-cli /, ""));
  return versionNumber(value);
}

function version(name: string, value?: string): ReportLine {
  const label = name + " version";
  return { label, text: value ? name + " " + value : label + " unavailable", finding: false };
}

/** Only this list reaches the report sheet. Leave out check text, host details and subject. */
export function helpReport(
  info: Pick<HostInfo, "version" | "macOSVersion">,
  checks: readonly HelpCheck[],
  aboutBot: boolean,
): ReportLine[] {
  const os = info.macOSVersion;
  const mac = typeof os === "string" && /^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/.test(os);
  const details = [
    version("Clawtrate", versionNumber(info.version)),
    version("macOS", mac ? os + " on this Mac" : undefined),
  ];
  const findings: ReportLine[] = [];
  for (const { id, outcome, finding, agent, programVersion } of checks) {
    const problem = outcome === "problem" || outcome === "unknown";
    const name =
      id === "program" && typeof agent === "string" && Object.hasOwn(PROGRAMS, agent)
        ? PROGRAMS[agent]
        : undefined;
    if (name && (aboutBot || problem)) details.push(version(name, versionNumber(programVersion)));
    if (!problem || typeof finding !== "string" || !Object.hasOwn(FINDINGS, finding)) continue;
    if (!Object.hasOwn(LABELS, id)) continue;
    const text = FINDINGS[finding];
    // A general check may have the same problem on two different programs.
    const program = name && !aboutBot ? name : null;
    const line = program ? text.replace(/the program/i, program) : text;
    const label = program ? program + " check" : LABELS[id]!;
    if (!findings.some((each) => each.text === line))
      findings.push({ label, text: line, finding: true });
  }
  return findings.length ? [...details, ...findings] : [];
}
