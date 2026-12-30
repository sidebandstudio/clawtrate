// A change being typed over a skill's text, on the skill's page in a bot's settings and in Settings ›
// Skills: both keep it in one place, by the bot and the skill's name, and say alike what became of
// the skill meanwhile. Nothing typed is ever let go because the skill isn't as it was.
import { anotherSkill, type DraftKind } from "./page-drafts.ts";

export type Typed = { description: string; text: string };
/** A skill's text as read, with what a save of it names: a version, or a bot's file's hash. */
export type Read = Typed & { revision: string; made?: string | undefined };
/** What a person typed over a skill's text, and that text as it was when they began. */
export type Edit = Typed & {
  base: Read;
  /** Compare typing during Save even if back at the old words. Hold it to a confirmed version until refused. */
  stage?: "compare" | "afterSave" | "refusedUndo" | undefined;
};

export const pick = ({ description, text }: Typed): Typed => ({ description, text });
/** The same text; what is around it is the file's. */
export const sameWords = (a: Typed, b: Typed) =>
  a.description.trim() === b.description.trim() && a.text.trimEnd() === b.text.trimEnd();

/** A change being typed on a skill's page, kept as a new skill is; null while it is only read. */
export const EDIT_DRAFT: DraftKind<Edit | null> = {
  page: "skill-edit",
  blank: null,
  typed: (edit) =>
    edit !== null &&
    (edit.stage === "compare" ||
      edit.stage === "refusedUndo" ||
      edit.text !== edit.base.text ||
      edit.description !== edit.base.description),
  parse: ({ base, description, text, stage }) => {
    const was = (typeof base === "object" && base !== null ? base : {}) as Record<string, unknown>;
    return [was.revision, was.description, was.text, description, text].every(
      (each) => typeof each === "string",
    )
      ? ({
          base: was,
          description,
          text,
          ...((stage === "compare" || stage === "afterSave" || stage === "refusedUndo") && {
            stage,
          }),
        } as Edit)
      : null;
  },
};

/**
 * What the page shows of `kept` over the skill as it is `read` now. `since`: what the skill says,
 * where it isn't the one the person began on and says something else than they typed. A later version
 * counts even when it changed only a file beside the instructions, and so does another folder with
 * the same words. `another`: it is another skill, made since under its name. `settled`: it says what
 * they typed, by a press whose answer never came.
 */
export function overRead(kept: Edit | null, read: Read | null) {
  // Over a text with nothing typed yet the fields have what it says now.
  const edit: Edit | null =
    kept && read && !EDIT_DRAFT.typed(kept) ? { base: read, ...pick(read) } : kept;
  if (!edit || !read) return { edit, since: null, another: false, settled: false };
  const { base, stage } = edit;
  const moved = base.made !== undefined && read.made !== undefined && base.made !== read.made;
  const later = read.revision !== base.revision;
  const since = moved || (later && (stage === "refusedUndo" || !sameWords(read, edit)));
  const settled =
    !since && later && stage !== "afterSave" && EDIT_DRAFT.typed(edit) && sameWords(read, edit);
  return { edit, since: since ? read : null, another: anotherSkill(base, read), settled };
}
