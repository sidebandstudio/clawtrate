// Where Settings › Voice opens for a bot that waits for a key (#5132): the service's own sheet, with
// the ask it is for.
import { isSpeechService, type SpeechPageAsk, type SpeechServiceId } from "@clawtrate/core";

type AskedKey = { id: number; service: SpeechServiceId };

export const askedRow = ({ id, service }: Pick<SpeechPageAsk, "id" | "service">) =>
  `voice-key:${id}:${service}`;

export function askedKey(row: string | null | undefined): AskedKey | null {
  const [, id, service] = /^voice-key:(\d+):(\w+)$/.exec(row ?? "") ?? [];
  return isSpeechService(service) ? { id: Number(id), service } : null;
}
