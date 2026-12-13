// The permission modes Codex enforces itself, as its approval policy and sandbox. Each one here is
// one the recordings show Codex running under.

import type { PermissionMode } from "../adapter.ts";
import type { AskForApproval } from "./protocol/v2/AskForApproval.ts";
import type { SandboxPolicy } from "./protocol/v2/SandboxPolicy.ts";

export const CODEX_PERMISSION_MODES: readonly PermissionMode[] = [
  "read-only",
  "ask",
  "full-access",
];

export function permissionPolicy(mode: PermissionMode = "full-access"): {
  readonly approvalPolicy: AskForApproval;
  readonly sandboxPolicy: SandboxPolicy;
} {
  switch (mode) {
    case "read-only":
      return { approvalPolicy: "never", sandboxPolicy: { type: "readOnly", networkAccess: false } };
    case "ask":
      return {
        approvalPolicy: "on-request",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
      };
    case "full-access":
      // Nothing asks, and the agent has the run of the computer.
      return { approvalPolicy: "never", sandboxPolicy: { type: "dangerFullAccess" } };
    default:
      throw new Error(`Codex does not offer the permission mode "${mode}"`);
  }
}
