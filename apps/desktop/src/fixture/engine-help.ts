// Get help on the engine (#1649) in the fixture: a made-up engine's answer to `help.check`, put in
// words by the engine client's own `engineHelpChecks`. Asked about a bot, its Claude Code is signed
// out and the run failed for it; asked about none, Claude Code is ready and Codex isn't installed.
import type { ClawtrateState, HelpState, HelpSubject } from "@clawtrate/core";
// Only Get help's words: the client's whole index would load the engine's wire, which needs
// Intl.Segmenter as it loads, and some scenes take that away.
import { engineHelpChecks } from "@clawtrate/engine-client/help";

export function engineHelp(
  state: ClawtrateState,
  subject: HelpSubject | null,
  now: number,
): HelpState {
  const checks = engineHelpChecks(
    subject === null
      ? {
          agents: [
            {
              agent: "claude",
              state: "ready",
              version: "2.1.9 (Claude Code)",
              signInCommand: "claude",
            },
            { agent: "codex", state: "not-found", signInCommand: "codex login" },
          ],
        }
      : {
          agents: [
            {
              agent: "claude",
              state: "not-signed-in",
              version: "2.1.9 (Claude Code)",
              signInCommand: "claude",
            },
          ],
          bot: {
            id: subject.botId,
            folderMissing: false,
            subscription: { id: "claude", name: "Claude Code", homeChanged: false, out: null },
          },
          ...(subject.run && {
            turn: {
              id: subject.run.runId,
              status: "failed",
              failureKind: "not-signed-in",
              resetsAt: null,
            },
          }),
        },
  );
  return {
    status: "ready",
    origin: { gatewayId: null, target: state.connection.target },
    checks,
    repair: null,
    checkedAt: now,
    subject,
    attempts: [],
  };
}
