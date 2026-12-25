// What the hooks a person set up in Claude Code said of a call before it runs, for a card that is
// put up while they run beside ours (`Asks`). Claude Code says when each of them starts and ends,
// and what it printed, but not for which call. So where several calls were under way at once, what a
// hook said can't be told apart, and a change in it counts for none of them. One set to run in the
// background has no say, and Claude Code waits for no such one, nor always says when it ends.

import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

/**
 * What they said, once each has ended: one refuses the call, the `input` one gives it, or neither.
 * `unclear`: they give it more than one, or it can't be told what is meant for this call. `open`:
 * one still runs, and may say more.
 */
export type Theirs =
  | "refused"
  | "unclear"
  | { readonly input?: Record<string, unknown>; readonly open?: true };

export class TheirHooks {
  readonly #running = new Set<string>();
  #said: Theirs[] = [];
  /** The calls under way, and whether two of them were at once since none was. */
  readonly #calls = new Set<string>();
  #several = false;
  readonly #waiting = new Set<() => void>();

  /** A call is about to be used. */
  starts(toolUseId: string): void {
    if (this.#calls.size > 0 && !this.#calls.has(toolUseId)) this.#several = true;
    this.#calls.add(toolUseId);
  }

  /** A call has its result. `more`: others were made with it, whose hooks may have started already. */
  ended(toolUseId: string, more: boolean): void {
    const under = this.#calls.delete(toolUseId);
    if (this.#calls.size > 0) return;
    if (under) this.#over();
    // One that still runs then has no say in the next call.
    if (!more) this.#running.clear();
  }

  /** No call is under way any more, nor any hook. */
  clear(): void {
    this.#calls.clear();
    this.#over();
    this.#running.clear();
    this.#wakeAll();
  }

  #over(): void {
    this.#several = false;
    this.#said = [];
  }

  #wakeAll(): void {
    for (const wake of this.#waiting) wake();
  }

  /** Takes what Claude Code says of a hook; any other message is let be. */
  took(message: SDKMessage): void {
    if (message.type !== "system") return;
    if (message.subtype !== "hook_started" && message.subtype !== "hook_response") return;
    if (message.hook_event !== "PreToolUse") return;
    if (message.subtype === "hook_started") {
      this.#running.add(message.hook_id);
      return;
    }
    if (!this.#running.delete(message.hook_id)) return;
    this.#said.push(readSaid(message.stdout || message.output, message.exit_code));
    this.#wakeAll();
  }

  /** What they said of the call that waits, once none of them runs any more, or `enough` is over. */
  async of(signal: AbortSignal, enough: () => Promise<void>): Promise<Theirs> {
    let over = false;
    if (this.#running.size > 0)
      void enough().then(() => {
        over = true;
        this.#wakeAll();
      });
    while (this.#running.size > 0 && !signal.aborted && !over) {
      await new Promise<void>((resolve) => {
        const wake = () => {
          this.#waiting.delete(wake);
          signal.removeEventListener("abort", wake);
          resolve();
        };
        this.#waiting.add(wake);
        signal.addEventListener("abort", wake, { once: true });
      });
    }
    if (signal.aborted) return "unclear";
    if (!this.#several && this.#said.includes("refused")) return "refused";
    if (this.#said.includes("unclear")) return "unclear";
    const inputs = this.#said.flatMap((said) =>
      typeof said === "object" && said.input !== undefined ? [said.input] : [],
    );
    const open = this.#running.size > 0 && { open: true as const };
    if (inputs.length === 0) return { ...open };
    if (this.#several || new Set(inputs.map((input) => JSON.stringify(input))).size > 1)
      return "unclear";
    return { input: inputs[0]!, ...open };
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What one hook said, by what it printed and the code it ended with. */
function readSaid(printed: string, exitCode: number | undefined): Theirs {
  if (exitCode === 2) return "refused";
  const text = printed.trim();
  // Only an object says something of the call; other words are for the bot.
  if (!text.startsWith("{")) return {};
  let said: unknown;
  try {
    said = JSON.parse(text);
  } catch {
    return "unclear";
  }
  if (!isRecord(said)) return "unclear";
  const { hookSpecificOutput: own } = said;
  const { permissionDecision, updatedInput } = isRecord(own) ? own : {};
  if (said.decision === "block" || said.continue === false || permissionDecision === "deny")
    return "refused";
  if (updatedInput === undefined) return {};
  return isRecord(updatedInput) ? { input: updatedInput } : "unclear";
}
