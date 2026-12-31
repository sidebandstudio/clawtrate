// This app and its engine were copied to another Mac together (#7319). The engine has an id of its own
// there, so what the page kept under the id of the first one moves: drafts, forms and what is set for
// its bots. What would go to the engine by itself waits for a press from then on, as the first Mac may
// have sent it since.
import { isStoredAppWrite, type ClawtrateBridge } from "@clawtrate/core";
import { isPressedForm } from "./bots/bot-forms.ts";
import { storage } from "./kept-drafts.ts";
import { localHomeOf } from "./local-home.ts";

/** Which move is through. The first engine's words kept here later are of a computer in the list. */
const MOVED = "clawtrate.copied-words";

/** On an app's entry that waited to be saved in the copy. */
export const COPIED_ENTRY =
  "Clawtrate was copied to this Mac while this waited. It may be saved already. Check before you try again.";

/** The entry's value with nothing in it that goes by itself. */
function held(name: string, value: string, from: string, to: string): string {
  try {
    if (isStoredAppWrite(name)) {
      const entry = JSON.parse(value) as { refused?: unknown };
      return JSON.stringify({ ...entry, refused: entry.refused ?? COPIED_ENTRY });
    }
    // These two forms keep their engine in the record too. Never substitute in a person's text.
    const prefix = `clawtrate.draft.kept/engine:${from}|`;
    if (name.startsWith(prefix)) {
      const at = value.indexOf(" ") + 1;
      if (name.startsWith(prefix + "starter-bots|")) {
        const plan = JSON.parse(value.slice(at)) as { reviewed: { engine: string } };
        if (plan.reviewed.engine === from) {
          plan.reviewed.engine = to;
          return value.slice(0, at) + JSON.stringify(plan);
        }
      }
      if (name.endsWith("|page-edits")) {
        const groups = JSON.parse(value.slice(at)) as { home: string }[][];
        const home = name.slice("clawtrate.draft.kept/".length, -"|page-edits".length);
        for (const group of groups.slice(0, 2))
          for (const note of group) if (note.home === home) note.home = home.replace(from, to);
        return value.slice(0, at) + JSON.stringify(groups);
      }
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

/** Moves all that is kept under the engine id `from` to `to`, once. */
export function moveCopiedWords(from: string, to: string): void {
  const move = `${from} ${to}`;
  const homes = [localHomeOf(from), localHomeOf(to)] as const;
  const own = (name: string) => {
    if (!name.startsWith("clawtrate.")) return name;
    // The scope comes first, even in a thread. A routine also names its engine in its sheet key.
    if (name.startsWith("clawtrate.draft")) {
      const key = name.replace(/^clawtrate\.draft(?:-[a-z-]+)?\.(?:kept\/)?/, "");
      if (key.startsWith(`engine:${from}|routine-form|["${from}",`))
        return name.replace(
          `engine:${from}|routine-form|["${from}",`,
          `engine:${to}|routine-form|["${to}",`,
        );
      return key.startsWith(`engine:${from}|`) || key.startsWith(`["engine:${from}",`)
        ? name.replace(from, to)
        : name;
    }
    if (
      name.startsWith(`clawtrate.app-writes.${from}.`) ||
      name.startsWith(`clawtrate.instructions-draft.${from}\n`) ||
      name.startsWith(`clawtrate.hiddenMac.["${from}",`) ||
      name.startsWith(`clawtrate.libraryPins:gateway:${from}:`) ||
      ["roster", "unfolded", "setup-offers"].some(
        (key) => name === `clawtrate.${key}:gateway:${from}`,
      )
    )
      return name.replace(from, to);
    return name === `clawtrate.list.${homes[0]}` ||
      ["bot", "tasks", "seen", "folded"].some((key) => name === `clawtrate.${key}:${homes[0]}`)
      ? name.replace(...homes)
      : name;
  };
  try {
    const kept = storage();
    if (kept.getItem(MOVED) === move) return;
    for (const name of Array.from({ length: kept.length }, (_, at) => kept.key(at) ?? "")) {
      const value = kept.getItem(name);
      if (value === null) continue;
      const now = own(name);
      if (now === name) {
        // Preferences whose address is in the value instead of the key.
        if (name === "clawtrate.firstHome" && value === homes[0]) kept.setItem(name, homes[1]);
        if (name === "clawtrate.app" && value.startsWith(from + "\n"))
          kept.setItem(name, to + value.slice(from.length));
        if (name === "clawtrate.hiddenMac" && value.includes(from))
          kept.setItem(name, value.replaceAll(from, to));
        continue;
      }
      const moved =
        name === `clawtrate.list.${homes[0]}`
          ? value.replaceAll(...homes)
          : held(name, value, from, to);
      // Written in its new place first: a page that ends in between finds it in both, as it is there.
      if (kept.getItem(now) === null) kept.setItem(now, moved);
      if (kept.getItem(now) === moved) kept.removeItem(name);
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
