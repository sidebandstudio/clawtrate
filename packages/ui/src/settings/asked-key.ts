// A recording and a bot waiting for a key both open the service's sheet. Only a bot's
// request has an id for the host to answer.
import { isSpeechService, type SpeechPageAsk, type SpeechServiceId } from "@clawtrate/core";

type AskedKey = { id?: number; service: SpeechServiceId };

/** A press beside a recording never answers a bot's request. */
export const dictationRow = (service: SpeechServiceId) => `voice-key:local:${service}`;

export const askedRow = ({ id, service }: Pick<SpeechPageAsk, "id" | "service">) =>
  `voice-key:${id}:${service}`;

export function askedKey(row: string | null | undefined): AskedKey | null {
  const [, id, service] = /^voice-key:(local|\d+):(\w+)$/.exec(row ?? "") ?? [];
  if (!isSpeechService(service)) return null;
  return id === "local" ? { service } : { id: Number(id), service };
}
