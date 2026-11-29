// What a confirmed delete of a task takes from this phone, in one place (`forgetDeletedTask`): its
// draft and the words held from it (`drafts.ts`), and its question cards' answers so far
// (`question-drafts.ts`). The files chosen for its next message go here too once attachments land.
// Called only after the gateway confirmed the delete, and only while the task's key doesn't name
// another session since; `place` is where its draft was kept (`draftKey`, on the gateway it was
// deleted from).

import type { Drafts } from "./drafts.ts";
import type { QuestionDrafts } from "./question-drafts.ts";

export function forgetDeletedTask(
  kept: { drafts: Pick<Drafts, "drop">; questions: Pick<QuestionDrafts, "drop"> },
  place: string,
): void {
  kept.drafts.drop(place);
  kept.questions.drop(place);
}
