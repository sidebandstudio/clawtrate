import type { HelpCheck, HelpCheckId, HelpState, HostInfo } from "@clawtrate/core";
import type { FailureKind } from "@clawtrate/engine/wire";
import { ENGINE_AGENT_NAMES } from "./bots/words.ts";
import { ATTEMPT_WORDS, REPAIR_WORDS, SOURCE_URL } from "./help-prompt.ts";

export const REPORT_CONTACT = "https://sideband.studio/contact";

export const REPORT_WORDS = {
  title: "Report a problem",
  edit: "Describe what happened. You can edit the whole report. Leave out private details.",
  field: "Problem report",
  copy: "Copy report",
  copied: "Report copied.",
  contact: "Write to us privately",
  contactNotice: "Only the Clawtrate team reads this. Paste the report there.",
  contactManual:
    "The report is selected. Copy it with your keyboard, then press “Write to us privately” again.",
  github: "Open on GitHub",
  notice: "GitHub reports are public. You need a GitHub account to post one.",
  paste:
    "This report is too long for a link. Open on GitHub will copy it and open a blank form. Paste it into What happened.",
  back: "Back",
};

const CHECKS: Record<HelpCheckId, string> = {
  connection: "Connection",
  restart: "Gateway restart",
  gateway: "Gateway",
  version: "Gateway version",
  engine: "Engine connection",
  computer: "Computer connection",
  program: "Agent program",
  subscription: "Subscription",
  folder: "Bot folder",
  space: "Free space",
  account: "Account",
  "sign-in": "Sign-in",
  model: "Model",
  attempt: "Run",
  routine: "Routine",
  desktop: "Screen access",
};

const FAILURES = {
  busy: "The agent was busy.",
  "usage-limit": "The subscription reached its usage limit.",
  "not-found": "The agent wasn't installed.",
  "not-signed-in": "The agent was signed out.",
  "process-ended": "The agent stopped during the run.",
  "engine-restarted": "The engine restarted during the run.",
  "model-refused": "The agent refused the model.",
  "home-changed": "The subscription folder changed.",
  "auth-required": "The model needs a sign-in.",
  "choice-needed": "No model was chosen.",
  "machine-away": "The computer wasn't connected.",
  other: "The cause is unknown.",
  "needs-plan": "The agent needs a paid plan.",
  "older-engine": "This engine is too old to run the checks.",
  "not-connected": "Clawtrate isn't connected to the engine.",
  // Also said when the engine refused to check.
  "no-answer": "The checks didn't finish.",
  "two-computers": "Two computers connected as the same one.",
  gone: "The subscription is missing.",
  folder: "The folder is missing.",
  space: "The engine is almost out of space.",
} satisfies Record<FailureKind, string> & Record<string, string>;

const UNKNOWN = "not known";
const SYSTEMS = ["macOS", "iOS", "Windows", "Linux", "Darwin", "Windows_NT"];
const version = (value: string | null | undefined) =>
  typeof value === "string" &&
  /^\d{1,4}\.\d{1,4}(?:\.\d{1,4}(?:-beta\.\d{8}\.\d{1,4})?)?$/.test(value)
    ? value
    : UNKNOWN;

function agentName({ agent }: HelpCheck) {
  return agent && Object.hasOwn(ENGINE_AGENT_NAMES, agent) ? ENGINE_AGENT_NAMES[agent] : undefined;
}

const failed = (check: HelpCheck) => check.outcome === "problem" || check.outcome === "unknown";

export function offersReport(help: HelpState) {
  return help.checks.some(failed) || (help.repair !== null && help.repair !== "restored");
}

// Only fixed words and whole, recognized version formats. Even a check's line can name a bot,
// a subscription or a computer. Never copy a check's words into a report.
export function helpReport(
  help: HelpState,
  info: Pick<HostInfo, "version" | "system" | "engine">,
  serverVersion: string | null,
): string {
  const issues = help.checks.filter(failed).map((check) => {
    const { id, outcome, failureKind } = check;
    const label = Object.hasOwn(CHECKS, id) ? CHECKS[id] : "Check";
    const name = id === "program" ? agentName(check) : undefined;
    const kind = failureKind ?? id;
    const attempt = id === "connection" && help.attempts[0]?.kind;
    const reason =
      attempt && Object.hasOwn(ATTEMPT_WORDS, attempt)
        ? `${ATTEMPT_WORDS[attempt]}.`
        : Object.hasOwn(FAILURES, kind)
          ? FAILURES[kind as keyof typeof FAILURES]
          : outcome === "unknown"
            ? "Couldn't check."
            : "Failed.";
    return `${name ?? label}: ${reason}`;
  });
  if (help.repair && help.repair !== "restored" && Object.hasOwn(REPAIR_WORDS, help.repair))
    issues.push(REPAIR_WORDS[help.repair]);
  const agents = help.checks
    .filter((check) => check.id === "program")
    .map((check) => {
      const name = agentName(check);
      if (!name) return UNKNOWN;
      const number = /^(?:codex-cli )?(\d+\.\d+\.\d+)(?: \(Claude Code\))?$/.exec(
        check.version ?? "",
      );
      return `${name} ${version(number?.[1] ?? check.version)}`;
    });
  const system = info.system;
  const server =
    info.engine && (serverVersion === "source" || serverVersion === "unversioned")
      ? serverVersion
      : version(serverVersion);
  return [
    "What happened",
    "",
    "",
    ...issues,
    "",
    `Clawtrate: ${version(info.version)}`,
    `${info.engine ? "Engine" : "Gateway"}: ${server}`,
    `System: ${system && SYSTEMS.includes(system.name) ? `${system.name} ${version(system.version)}` : UNKNOWN}`,
    `Agent: ${agents.join(", ") || UNKNOWN}`,
  ].join("\n");
}

const MAX_LINK = 2000;
const FORM = `${SOURCE_URL}/issues/new?template=bug.yml`;

// GitHub's bug.yml takes text fields by id. Derive every field from the edit so deleting a
// line also removes it from the link. Budget for escaping and the browser's handoff to GitHub.
export function reportLink(text: string) {
  // Half an emoji, as an editor can leave one, has no place in a link. A browser escapes the ' too.
  const inLink = (part: string) =>
    encodeURIComponent(part.replace(/[\uD800-\uDFFF]/gu, "\uFFFD")).replaceAll("'", "%27");
  if (text.length > MAX_LINK) return { url: FORM, paste: true };
  const app = /^Clawtrate: (.+)$/m.exec(text)?.[1];
  const agent = /^Agent: (.+)$/m.exec(text)?.[1];
  const url =
    FORM +
    "&what=" +
    inLink(text) +
    (app ? "&version=" + inLink(app) : "") +
    (agent ? "&agent=" + inLink(agent) : "");
  return url.length > MAX_LINK ? { url: FORM, paste: true } : { url, paste: false };
}
