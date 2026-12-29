// This app and its engine were copied to another Mac together (#7319). The engine has an id of its own
// there, so what the page kept under the id of the first one moves: drafts, forms and what is set for
// its bots. What would go to the engine by itself waits for a press from then on, as the first Mac may
// have sent it since.
import { isStoredAppWrite, sha256Hex, utf8Bytes, type ClawtrateBridge } from "@clawtrate/core";
import { isPressedForm } from "./bots/bot-forms.ts";
import { storage } from "./kept-drafts.ts";

/** Which move is through. The first engine's words kept here later are of a computer in the list. */
const MOVED = "clawtrate.copied-words";

/** On an app's entry that waited to be saved in the copy. */
export const COPIED_ENTRY =
  "Clawtrate was copied to this Mac while this waited. It may be saved already. Check before you try again.";

/** The entry's value with nothing in it that goes by itself. */
function held(name: string, value: string): string {
  try {
    if (isStoredAppWrite(name)) {
      const entry = JSON.parse(value) as { refused?: unknown };
      return JSON.stringify({ ...entry, refused: entry.refused ?? COPIED_ENTRY });
    }
    // A Create that isn't known to have ended: its form is New bot's again, as it was typed.
    if (isPressedForm(name, value)) {
      const at = value.indexOf("{");
      const { create: _create, ...form } = JSON.parse(value.slice(at)) as Record<string, unknown>;
      return value.slice(0, at) + JSON.stringify(form);
    }
  } catch {
    // Nothing this app wrote.
  }
  return value;
}

/** The id of this computer's own bots in the list, as the host makes it from their engine's (`pairingId`). */
export const localHomeOf = (engineId: string): string =>
  sha256Hex(utf8Bytes(`local\n${engineId}`)).slice(0, 32);

/** Moves all that is kept under the engine id `from` to `to`, once. */
export function moveCopiedWords(from: string, to: string): void {
  const move = `${from} ${to}`;
  const homes = [localHomeOf(from), localHomeOf(to)] as const;
  const own = (text: string) => text.replaceAll(from, to).replaceAll(...homes);
  try {
    const kept = storage();
    if (kept.getItem(MOVED) === move) return;
    for (const name of Array.from({ length: kept.length }, (_, at) => kept.key(at) ?? "")) {
      const value = kept.getItem(name);
      if (value === null || own(name + value) === name + value) continue;
      const [now, moved] = [own(name), held(name, own(value))];
      // Written in its new place first: a page that ends in between finds it in both, as it is there.
      if (now === name || kept.getItem(now) === null) kept.setItem(now, moved);
      if (now !== name && kept.getItem(now) === moved) kept.removeItem(name);
    }
    kept.setItem(MOVED, move);
  } catch {
    // No storage, or no room in it: what isn't moved stays whole where it is, for the next start.
  }
}

/** Moves them as soon as this computer's own engine says that it is a copy. */
export function followCopied(bridge: ClawtrateBridge): void {
  const look = () => {
    const { connection, engineCopied } = bridge.getState();
    if (engineCopied?.from && connection.gatewayId && connection.status === "connected")
      moveCopiedWords(engineCopied.from, connection.gatewayId);
  };
  look();
  bridge.subscribe(look);
}
