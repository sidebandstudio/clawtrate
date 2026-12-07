import type { AgentEvent } from "../adapter.ts";

/**
 * Takes secret values (the tool server's token, and any the caller names) out of every string the
 * adapter shows. Streamed text is held back by the longest secret's length less one, so a secret
 * split across two pieces never shows in part.
 */
export class Hider {
  readonly #secrets: readonly string[];
  readonly #holdBack: number;

  constructor(secrets: readonly (string | undefined)[]) {
    const kept = secrets.filter((secret): secret is string => !!secret);
    this.#secrets = [...new Set(kept)].sort((a, b) => b.length - a.length);
    this.#holdBack = Math.max(0, ...this.#secrets.map((secret) => secret.length - 1));
  }

  text(text: string): string {
    return this.#secrets.reduce((shown, secret) => shown.split(secret).join("[hidden]"), text);
  }

  /** What may show of text that is still streaming. */
  streamed(text: string): string {
    const shown = this.text(text);
    return shown.slice(0, Math.max(0, shown.length - this.#holdBack));
  }

  /** The event with every string a person reads hidden. */
  event(event: AgentEvent): AgentEvent {
    if (this.#secrets.length === 0) return event;
    switch (event.type) {
      case "message":
        return { ...event, text: this.text(event.text) };
      case "work_item": {
        const detail = event.detail === undefined ? {} : { detail: this.text(event.detail) };
        return { ...event, title: this.text(event.title), ...detail };
      }
      case "request":
        return {
          ...event,
          prompt: this.text(event.prompt),
          options: event.options.map((option) => ({ ...option, label: this.text(option.label) })),
        };
      case "turn_ended":
        if (event.outcome !== "failed" || event.failure.message === undefined) return event;
        return {
          ...event,
          failure: { ...event.failure, message: this.text(event.failure.message) },
        };
      default:
        return event;
    }
  }
}
