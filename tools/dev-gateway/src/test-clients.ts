// The scopes and caps of the paired test clients that end-to-end specs open on an instance with
// the official gateway client, each with only the scopes it needs. All advertise `tool-events`.
//   plain       operator.read, operator.write                      caps tool-events
//   approvals   + operator.approvals                                caps tool-events, approvals, exec-approvals
//   questions   + operator.questions                                caps tool-events
//   admin       operator.admin, operator.read, operator.write      caps tool-events

import type { OperatorSession } from "./operator.ts";

export type ClientName = "plain" | "approvals" | "questions";

export const CLIENTS: Record<ClientName, { scopes: string[]; caps: string[] }> = {
  plain: { scopes: ["operator.read", "operator.write"], caps: ["tool-events"] },
  approvals: {
    scopes: ["operator.read", "operator.write", "operator.approvals"],
    caps: ["tool-events", "approvals", "exec-approvals"],
  },
  questions: {
    scopes: ["operator.read", "operator.write", "operator.questions"],
    caps: ["tool-events"],
  },
};

export const ACCOUNT_CLIENTS = {
  admin: { scopes: ["operator.admin", "operator.read", "operator.write"], caps: ["tool-events"] },
} as const;

/** Open the three clients of `CLIENTS` on an instance, each paired with its own device. */
export async function openCheckClients(
  open: (name: string, scopes: string[], caps: string[]) => Promise<OperatorSession>,
): Promise<Record<ClientName, OperatorSession>> {
  const clients: Partial<Record<ClientName, OperatorSession>> = {};
  for (const name of Object.keys(CLIENTS) as ClientName[]) {
    clients[name] = await open(
      `Clawtrate test client (${name})`,
      CLIENTS[name].scopes,
      CLIENTS[name].caps,
    );
  }
  return clients as Record<ClientName, OperatorSession>;
}
