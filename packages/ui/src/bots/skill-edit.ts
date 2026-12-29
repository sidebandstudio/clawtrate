// A change being typed over a skill's text, on the skill's page in a bot's settings and in Settings ›
// Skills: both keep it in one place, by the bot and the skill's name, and say alike what became of
// the skill meanwhile. Nothing typed is ever let go because the skill isn't as it was.
import { anotherSkill, type DraftKind } from "./page-drafts.ts";

export type Typed = { description: string; text: string };
/** A skill's text as read, with what a save of it names: a version, or a bot's file's hash. */
export type Read = Typed & { revision: string; made?: string | undefined };
/** What a person typed over a skill's text, and that text as it was when they began. */
export type Edit = Typed & { base: Read };

export const pick = ({ description, text }: Typed): Typed => ({ description, text });
/** The same text; what is around it is the file's. */
export const sameWords = (a: Typed, b: Typed) =>
  a.description.trim() === b.description.trim() && a.text.trim() === b.text.trim();

/** A change being typed on a skill's page, kept as a new skill is; null while it is only read. */
export const EDIT_DRAFT: DraftKind<Edit | null> = {
  page: "skill-edit",
  blank: null,
  typed: (edit) =>
    edit !== null && (edit.text !== edit.base.text || edit.description !== edit.base.description),
  parse: ({ base, description, text }) => {
    const was = (typeof base === "object" && base !== null ? base : {}) as Record<string, unknown>;
    return [was.revision, was.description, was.text, description, text].every(
      (each) => typeof each === "string",
    )
      ? ({ base: was, description, text } as Edit)
      : null;
  },
};

/**
 * What the page shows of `kept` over the skill as it is `read` now. `since`: what the skill says,
 * where that is neither what the person began on nor what they typed. `another`: it isn't the skill
 * they began on, but one made since under its name.
 */
export function overRead(kept: Edit | null, read: Read | null) {
  // Over a text with nothing typed yet the fields have what it says now.
  const edit: Edit | null =
    kept && read && !EDIT_DRAFT.typed(kept) ? { base: read, ...pick(read) } : kept;
  const another = edit !== null && read !== null && anotherSkill(edit.base, read);
  const since =
    edit &&
    read &&
    read.revision !== edit.base.revision &&
    (another || !sameWords(read, edit.base)) &&
    !sameWords(read, edit)
      ? read
      : null;
  return { edit, since, another };
}
