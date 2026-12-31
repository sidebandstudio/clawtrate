import { sha256Hex, utf8Bytes } from "@clawtrate/core";

/** The id of this computer's own bots in the list, as the host makes it from their engine's (`pairingId`). */
export const localHomeOf = (engineId: string): string =>
  sha256Hex(utf8Bytes(`local\n${engineId}`)).slice(0, 32);
