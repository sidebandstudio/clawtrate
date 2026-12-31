// Codex's requests waiting for the person: shown as request events, answered part by part, and
// replied to once every part has its answer.

import { NotTakenError, type RequestAnswer, type RequestEvent } from "../adapter.ts";
import type { CodexAsk } from "./requests.ts";
import type { RpcId } from "./rpc.ts";
import type { Turn } from "./turn.ts";

interface Asked {
  readonly rpcId: RpcId;
  readonly ask: CodexAsk;
  readonly turn: Turn;
  readonly answers: (RequestAnswer | null | undefined)[];
  readonly events: readonly RequestEvent[];
}

export class OpenAsks {
  readonly #byEvent = new Map<string, Asked>();

  /** The events that show the request, one a part. */
  add(rpcId: RpcId, ask: CodexAsk, turn: Turn): readonly RequestEvent[] {
    const single = ask.parts.length === 1;
    const events = ask.parts.map((part, index): RequestEvent => ({
      type: "request",
      turnId: turn.id,
      id: single ? String(rpcId) : `${rpcId}/${index + 1}`,
      kind: part.kind,
      prompt: part.prompt,
      options: part.options,
      status: "open",
      ...(part.action === undefined ? {} : { action: part.action }),
      ...(part.secret && { secret: true as const }),
      ...(part.kind === "question" && !part.freeText && { optionsOnly: true as const }),
      ...(ask.itemId === undefined ? {} : { itemId: ask.itemId }),
      ...part.details,
    }));
    const asked: Asked = { rpcId, ask, turn, answers: events.map(() => undefined), events };
    for (const event of events) this.#byEvent.set(event.id, asked);
    return events;
  }

  /**
   * The answered event, and Codex's reply once the last part is answered. `given`: the requests
   * whose answers are in that reply, none before it.
   */
  answer(
    requestId: string,
    answer: RequestAnswer,
  ): {
    readonly event: RequestEvent;
    readonly given: readonly string[];
    readonly reply?: { id: RpcId; result: unknown };
  } {
    const asked = this.#byEvent.get(requestId);
    if (!asked) throw new Error(`no open request ${requestId}`);
    const index = asked.events.findIndex((event) => event.id === requestId);
    const part = asked.ask.parts[index]!;
    const fits =
      "optionId" in answer
        ? part.options.some((option) => option.id === answer.optionId)
        : part.freeText;
    if (!fits) throw new NotTakenError(`request ${requestId} does not take that answer`);
    this.#byEvent.delete(requestId);
    asked.answers[index] = answer;
    const event: RequestEvent = { ...asked.events[index]!, status: "answered" };
    if (asked.answers.some((given) => given === undefined)) return { event, given: [] };
    const result = asked.ask.reply(asked.answers as (RequestAnswer | null)[]);
    const ids = asked.events.map(({ id }) => id);
    return { event, given: ids, reply: { id: asked.rpcId, result } };
  }

  /** Codex settled the request itself; the parts still open are dismissed. */
  dismiss(rpcId: RpcId): RequestEvent[] {
    const dismissed: RequestEvent[] = [];
    for (const [id, asked] of this.#byEvent) {
      if (asked.rpcId !== rpcId) continue;
      this.#byEvent.delete(id);
      dismissed.push({ ...asked.events.find((event) => event.id === id)!, status: "dismissed" });
    }
    return dismissed;
  }

  /** Drops what a turn left; its events are settled with the turn's other open work. */
  forget(turn: Turn): void {
    for (const [id, asked] of this.#byEvent) if (asked.turn === turn) this.#byEvent.delete(id);
  }
}
