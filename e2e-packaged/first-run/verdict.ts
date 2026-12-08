export const STEPS = [
  "clean-mac",
  "openclaw-not-found",
  "install-openclaw",
  "connect-with-full-control",
  "configure-scripted-provider",
  "first-bot-replies",
] as const;

/**
 * The walk while the app runs on its own engine: a clean Mac, then the app open on its engine. The
 * steps of setting a gateway up are not taken.
 */
export const ENGINE_STEPS = ["clean-mac", "opens-on-engine"] as const;

export type Step = (typeof STEPS)[number] | (typeof ENGINE_STEPS)[number];
export type StepStatus = "passed" | "failed" | "not-reached";

export function verdict(
  results: readonly { step: string; status: StepStatus }[],
  steps: readonly Step[] = STEPS,
): "passed" | "failed" {
  return steps.every((step, index) => {
    const result = results[index];
    return result?.step === step && result.status === "passed";
  }) && results.length === steps.length
    ? "passed"
    : "failed";
}

export type Element = { role: string; text: string };

/** Each kind of screen outside first run, as the public result names it. */
export const FORBIDDEN_KINDS = [
  "permission-window",
  "local-network-prompt",
  "developer-tools-prompt",
  "address-or-token-field",
  "approval-button",
  "pairing-or-approval",
  "terminal-instruction",
] as const;
export type ForbiddenKind = (typeof FORBIDDEN_KINDS)[number];

export function forbiddenKind({ role, text }: Element): ForbiddenKind | null {
  if (role === "SystemPermissionWindow") return "permission-window";
  if (role === "AXSystemDialog") {
    if (/\ballow\b.*\bfind devices on local networks?\b/i.test(text)) return "local-network-prompt";
    return /\bcommand line (?:developer )?tools\b/i.test(text) &&
      /\b(?:install|download|required|requires)\b/i.test(text)
      ? "developer-tools-prompt"
      : null;
  }
  if (/^AX(?:TextField|TextArea|SecureTextField|ComboBox)$/.test(role)) {
    return /\b(?:gateway address|(?:gateway |pairing |bootstrap )?token)\b/i.test(text)
      ? "address-or-token-field"
      : null;
  }
  if (role === "AXButton" && /^(Allow once|Always allow|Approve(?: device)?|Deny)$/i.test(text)) {
    return "approval-button";
  }
  if (
    /\b(?:approve this device|pairing (?:required|request|approval)|approval required|give this device full control)\b/i.test(
      text,
    )
  ) {
    return "pairing-or-approval";
  }
  return /\b(?:open|launch|use|run .+? in) (?:a |the |your )?terminal\b/i.test(text)
    ? "terminal-instruction"
    : null;
}

export function forbiddenScreen(elements: readonly Element[]): string | null {
  return elements.find((element) => forbiddenKind(element) !== null)?.text ?? null;
}
