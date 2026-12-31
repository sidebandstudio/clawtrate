import { gatewayStamp, sameStamp, type ClawtrateState, type GatewayStamp } from "@clawtrate/core";

/** Every answer belongs to the connection and the bot that requested it. */
export function profileConnection(
  state: Pick<ClawtrateState, "connection" | "bots">,
  stamp: GatewayStamp,
  botId: string,
): number | null {
  const { connection } = state;
  return connection.status === "connected" &&
    sameStamp(stamp, gatewayStamp(connection)) &&
    state.bots.some((bot) => bot.id === botId)
    ? connection.connectedAt
    : null;
}

type Flight = { key: string; answer: Promise<unknown> };

/** A repeated refresh joins the read already out. A different selection waits its turn. */
export function createProfileReader() {
  const flights = new Map<string, Flight>();
  return function read<T>(
    slot: string,
    key: string,
    current: () => boolean,
    load: () => Promise<T>,
  ): Promise<T> {
    const previous = flights.get(slot);
    if (previous?.key === key) return previous.answer as Promise<T>;
    const check = () => {
      if (!current()) throw new Error("The bot profile's connection changed.");
    };
    const run = async () => {
      check();
      const answer = await load();
      check();
      return answer;
    };
    const answer = (previous?.answer ?? Promise.resolve()).then(run, run).finally(() => {
      if (flights.get(slot)?.answer === answer) flights.delete(slot);
    });
    flights.set(slot, { key, answer });
    return answer;
  };
}

type Redactors = { redact: (text: string) => string; redactExcerpt: (text: string) => string };

export function profileText(text: string, scrub: (text: string) => string) {
  // Again once the direction controls are out: one could have split a credential.
  return scrub(scrub(text).replace(/\p{Bidi_Control}/gu, ""));
}

export function profileWords(
  { text, cut }: { text: string; cut: boolean },
  { redact, redactExcerpt }: Redactors,
): string {
  const clean = profileText(text, cut ? redactExcerpt : redact);
  return cut ? `${clean}…` : clean;
}

export function profileIssue(error: string, subject: string): string {
  return /\b(?:unknown|unsupported) method\b/i.test(error)
    ? `This gateway doesn't report ${subject}.`
    : `Couldn't load ${subject}.`;
}
