// "Waiting for you" for a task whose `needs_` question outlived the gateway's wait
// (`late-questions.ts`). Once the gateway's question has ended, nothing the task list reads says a
// question is open, so the app keeps a hint with the person's preferences on the gateway
// (`users.prefs`, key `clawtrate.openQuestions`): one entry a task, `{ key, session, since }`, the
// task's key, its incarnation (the gateway's session id and its `lifecycleRevision`, which a
// reset changes while the id stays) and a time. Nothing the bot wrote is in it.
//
// It is believed only for the same session: a list row whose session id differs is not waiting,
// and the entry goes at the next write. The card is always drawn from the conversation's own
// record, and the same reconciliation adds and removes a task's entry whenever that record
// changes. It can be wrong in two ways: no device of the person's was connected when the question
// ended (the task shows waiting once it is opened here), or it was answered from another app (it
// shows waiting until it is opened here). A connection with no user profile keeps it on the device.

/** Entries a stored value can hold at most, whatever their size (the state's bound). */
export const MAX_OPEN_QUESTIONS = 64;

export type OpenQuestion = { key: string; session: string; since: number };
