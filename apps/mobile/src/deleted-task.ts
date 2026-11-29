// What a confirmed delete of a task takes from this phone, in one place (`forgetDeletedTask`): its
// draft and the words held from it (`drafts.ts`), its question cards' answers so far
// (`question-drafts.ts`), and the files chosen for its next message with their copies
// (`attached.ts`), where a pick or send for it that lands later keeps nothing.
// Called only after the gateway confirmed the delete, and only while the task's key doesn't name
// another session since; `place` is where its draft was kept (`draftKey`, on the gateway it was
// deleted from).

import type { Drafts } from "./drafts.ts";
import type { QuestionDrafts } from "./question-drafts.ts";

export function forgetDeletedTask(
  kept: {
    drafts: Pick<Drafts, "drop">;
    questions: Pick<QuestionDrafts, "drop">;
    /** `Attached.drop`, named by its shape: `attached.ts` reaches the pickers' native modules. */
    attached: { drop(draft: string): void };
  },
  place: string,
): void {
  kept.drafts.drop(place);
  kept.questions.drop(place);
  kept.attached.drop(place);
}
