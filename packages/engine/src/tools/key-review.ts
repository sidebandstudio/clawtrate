// A file that looks like a key or a sign-in waits for the computer owner's yes before anyone else
// gets it: a team, whose people can open every task, an email recipient or the private chat a turn
// answers. It is asked about once its bytes are in hand, so a yes is for exactly what then goes.
import { FILE_NOT_SENT, noteBlockedFile } from "../chat/work.ts";
import { keyKindByName, keyKindOf, workTogether } from "../key-files/index.ts";
import { SERVICE_NAMES, workIn } from "../turns/speaker.ts";
import type { StateView } from "../types.ts";
import { ownersYes } from "./computer-changes.ts";
import { STOPPED, goesOn, refuse, runningTurn, type ToolContext } from "./tool.ts";

/** A card nobody answers closes after this long, so whoever asked for the file is told. */
export const KEY_REVIEW_MS = 5 * 60_000;

const READERS_CHANGED =
  "Who would get the file changed while the owner was deciding, so their yes doesn't cover it. " +
  "Nothing was sent. Ask again if it should still go.";

/** A file about to go: the names on the way to it, its own last, and its bytes once they matter. */
export interface KeyCheck {
  readonly parts: readonly string[];
  readonly bytes: () => Uint8Array;
}

/** Who besides the owner gets a file handed over in the turn; undefined for nobody. */
export function othersGet(state: StateView, turnId: string | undefined, email?: string) {
  const team = state.people().map(({ id }) => id);
  const work = workIn(state, turnId);
  return team.length === 0 && work === undefined && !email ? undefined : { team, work };
}

/** Whether one of a call's `paths` is named as a key is, and other people see the call. */
export const hidesPaths = (state: StateView, paths: readonly unknown[]): boolean =>
  paths.some(
    (path) => typeof path === "string" && keyKindByName(path.split(/[\\/]/)) !== undefined,
  ) && state.severalPeople();

/**
 * Returns once `files` may go to whoever gets them: at once when none looks like a key or only the
 * owner gets them, else on the owner's yes. Without one it refuses, and the task says so.
 */
export async function keysReviewed(
  context: ToolContext,
  files: readonly KeyCheck[],
  to?: { bot: string } | { email: string },
): Promise<void> {
  const { record, signal, taskId } = context;
  const address = to && "email" in to ? to.email : undefined;
  const others = () => record.view((state) => othersGet(state, context.turnId, address));
  if (others() === undefined) return;
  const found: { name: string; size: number }[] = [];
  const left = workTogether();
  let sure = true;
  for (const { parts, bytes: read } of files) {
    const bytes = read();
    const kind = await keyKindOf(parts, bytes, left, () => signal.aborted);
    if (kind === "stopped") return refuse(STOPPED);
    if (kind === undefined) continue;
    if (kind === "unreadable") sure = false;
    found.push({ name: parts.at(-1)!, size: bytes.byteLength });
  }
  if (signal.aborted || !goesOn(context)) return refuse(STOPPED);
  const asked = others();
  if (found.length === 0 || asked === undefined) return;
  const turnId = runningTurn(context);
  try {
    const { team, work } = asked;
    // A private chat takes a yes only from whoever linked it, who can't answer for the owner.
    if (work && !(work.holds && work.person === record.view((state) => state.ownerPerson())))
      return refuse(FILE_NOT_SENT);
    const one = found.length === 1;
    const [what, it] = one ? ["this file", "it"] : [`these ${found.length} files`, "them"];
    const everyone = "everyone on the team";
    const chat = work && `your private ${SERVICE_NAMES[work.service]} chat`;
    const readers = to
      ? "bot" in to
        ? to.bot
        : "the email recipients"
      : [...(team.length > 0 ? [everyone] : []), ...(chat ? [chat] : [])].join(" and ");
    const there =
      !to || !("bot" in to) || !team.length ? [] : [`Everyone on the team can open ${it} there.`];
    const looks = one ? "It looks like a key or sign-in." : "They look like keys or sign-ins.";
    const why = sure ? looks : `Clawtrate can't tell whether there is a key or sign-in in ${it}.`;
    // Its names are only in `files`, which `older-view.ts` keeps from everyone but the owner.
    const prompt = [`Send ${what} to ${readers}?`, ...there, why].join("\n");
    await ownersYes(
      context,
      { prompt, files: found, unanswered: true, ...(address && { address }) },
      AbortSignal.any([signal, AbortSignal.timeout(KEY_REVIEW_MS)]),
    );
    if (JSON.stringify(others()) !== JSON.stringify(asked)) refuse(READERS_CHANGED);
  } catch (error) {
    noteBlockedFile(record, taskId, turnId, context.now?.() ?? Date.now());
    throw error;
  }
}
