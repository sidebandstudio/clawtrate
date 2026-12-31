import type { MessageEvent } from "@clawtrate/agents";
import type { Handoff, NewEvent, StateView, Turn } from "../types.ts";
import { type AgentRequest, MAX_TASK_FILE_BYTES, type Payload } from "../wire/frames.ts";
import { allowedNow, SEVERAL } from "./speaker.ts";

/**
 * handoffs.reply_back: 0 independent, 1 return the reply, 2 late reply, 3 hand off and keep it there,
 * 4 the reply was given to the call that waited for it, 5 return the reply of a call its program
 * gave up, while its run goes on. An earlier engine reads 4 and 5 as 0.
 */
export const LATE = 2;
export const TASK_ONLY = 3;
export const REPLY_GIVEN = 4;
export const GAVE_UP = 5;

/**
 * In SQL, whether what was said or pressed at `at` is from no person the engine knows (`person`),
 * since the team began. From before it, or with no time kept, it reads as the original owner's.
 */
export const unknownSince = (person: string, at: string): string =>
  `(${person} IS NULL AND ${at} >= (SELECT MIN(added_at) FROM people))`;

/** In SQL, whether a message is an answer that only chose from the question's options. */
export const PRESSED = `(answers_json IS NOT NULL AND EXISTS (SELECT 1 FROM requests
             WHERE requests.turn_id = json_extract(answers_json, '$.turnId')
               AND requests.id = json_extract(answers_json, '$.requestId')
               AND COALESCE(json_extract(requests.answer_json, '$.optionId'),
                 json_extract(requests.answer_json, '$.optionIds')) IS NOT NULL))`;

/**
 * In SQL, whether the task `task` names holds words that count as less than `manage` now: with a
 * team a Member's, and with none only those from Slack or Discord.
 */
export const memberWrote = (task: string): string => `(EXISTS (SELECT 1 FROM messages AS said
    WHERE said.task_id = ${task} AND ${allowedNow("said")} = 'operate' AND NOT ${PRESSED}
      AND (said.via IS NOT NULL OR said.person_id = '${SEVERAL}' OR EXISTS (SELECT 1 FROM people)))
  OR EXISTS (SELECT 1 FROM handoffs WHERE handoffs.source_task_id = ${task}
    AND handoffs.reply_back = ${REPLY_GIVEN} AND ${allowedNow("handoffs")} = 'operate'
    AND (handoffs.person_id = '${SEVERAL}' OR EXISTS (SELECT 1 FROM people))))`;

/**
 * What of a run's messages goes back as its answer, to a bot that asked or a task that handed it
 * on: all but its progress notes, in order (#4745). A run that said nothing else gives what it said.
 */
export function answerOf<T extends { progress?: true; text: string }>(messages: readonly T[]): T[] {
  const answer = messages.filter((message) => message.progress !== true);
  return answer.some((message) => message.text.trim() !== "") ? answer : [...messages];
}

/** Where a run's answer begins: the first message of it (`answerOf`) that says something. */
export const answerStart = <T extends { progress?: true; text: string }>(
  messages: readonly T[],
): T | undefined => answerOf(messages).find((message) => message.text.trim() !== "");

/**
 * Select whole blocks of the last answer without guessing from the words of a message, and tell
 * the turn's progress notes from it: words the program calls commentary, and words another action
 * of the turn followed.
 */
export class TaskAnswer {
  readonly #parts: string[] = [];
  readonly #final: string[] = [];
  #responseId: string | undefined;
  #requestId?: string | null;
  #choiceAt?: number;
  /** Whole words since the turn's last action. */
  #since: string[] = [];
  /** The words the last action made notes: its answer again if the turn ends with none after. */
  #before: string[] = [];
  /** The actions already reported: a later report of one is no new action. */
  readonly #actions = new Set<string>();
  /** The turn's last whole words, while nothing has come after them, and whether they are a note. */
  #last: { id: string; text: string; note: boolean } | undefined;

  /** True for words that are a progress note as soon as they are whole. */
  add(id: string, { phase, responseId, text }: MessageEvent): boolean {
    if (!text.trim()) return false;
    if (phase === "commentary") {
      this.#last = { id, text, note: true };
      return true;
    }
    if (phase === "partial_answer") {
      this.#parts.push(id);
      this.#last = undefined;
      return false;
    }
    // Claude Code can split a single reply into several text blocks. Programs that do
    // not group their replies give us just the last whole message.
    if (!responseId || responseId !== this.#responseId) this.#final.length = 0;
    this.#responseId = responseId;
    this.#final.push(id);
    this.#since.push(id);
    this.#last = { id, text, note: false };
    return false;
  }

  /**
   * The words the turn said last, while no action, other words or a person's words came after
   * them: whole words that repeat them are the same words again (#4745).
   */
  get said(): string | undefined {
    return this.#last?.text;
  }

  /**
   * The turn's last words were said again (`said`), and the repeat is left out: the words said
   * first stand for it, in its response and as the part of the answer it was. When the repeat was
   * no note, those words are the answer now. Their id when that takes away their mark.
   */
  repeated({ phase, responseId }: Pick<MessageEvent, "phase" | "responseId">): string[] {
    const last = this.#last;
    if (last === undefined || phase === "commentary") return [];
    const { note } = last;
    last.note = false;
    if (phase === "partial_answer") {
      // A part from now on, also when they were said unmarked before: a later whole answer keeps it.
      this.#final.splice(0, this.#final.length, ...this.#final.filter((id) => id !== last.id));
      this.#since = this.#since.filter((id) => id !== last.id);
      this.#parts.push(last.id);
      this.#last = undefined;
      return note ? [last.id] : [];
    }
    if (!responseId || responseId !== this.#responseId) this.#final.length = 0;
    this.#responseId = responseId;
    if (!this.#final.includes(last.id)) this.#final.push(last.id);
    if (!note) return [];
    this.#since.push(last.id);
    return [last.id];
  }

  /** A person's words came into the turn, or it goes on in another conversation. */
  heard(request?: Pick<AgentRequest, "id" | "kind">): void {
    this.#last = undefined;
    if (request?.kind === "approval") return;
    this.#requestId = this.#requestId === undefined && request ? request.id : null;
  }

  /** Only words after the program or tool took the choice can be its reply. */
  took(requestId: string): void {
    if (requestId !== this.#requestId) return;
    this.#last = undefined;
    this.#choiceAt = this.#since.length;
  }

  // A stored whole message alone can't distinguish partial_answer from a final reply.
  // Only one response, with no steer and one whole block after it, gives an exact link.
  get questionReply() {
    if (
      !this.#requestId ||
      this.#choiceAt === undefined ||
      !this.#last ||
      this.#last.note ||
      this.#since.length !== this.#choiceAt + 1 ||
      this.#parts.length ||
      this.#final.length !== 1
    )
      return;
    return { answeredRequest: this.#requestId, replyId: this.#last.id };
  }

  /** An action started: the words before it were on the way to the answer. Their ids. */
  act(itemId: string): string[] {
    if (this.#actions.has(itemId)) return [];
    this.#actions.add(itemId);
    this.#last = undefined;
    if (this.#since.length === 0) return [];
    if (this.#choiceAt !== undefined) this.#choiceAt = 0;
    this.#before = this.#since;
    this.#since = [];
    return this.#before;
  }

  /** The turn ended: the ids of words before its last action, when none came after it. */
  end(): string[] {
    return this.#since.length === 0 ? this.#before : [];
  }

  get ids(): string[] {
    return this.#final.length ? [...this.#parts, ...this.#final] : [];
  }
}

/**
 * The answer to a request handed to a task of the same bot. The first turn's successful
 * end and delivery are one write. The result is a reply, never a new prompt for the bot. `from`:
 * who its words are from (`carried` in `speaker.ts`).
 */
export function taskResult(
  state: StateView,
  handoff: Handoff,
  turn: Turn,
  newId: () => string,
  answerIds: unknown,
  /** Whoever spoke in the turn that made it (`carried`), as a reply that comes back is from. */
  from: { speaker?: Payload } = {},
): NewEvent[] {
  if (!handoff.replyBack || turn.stopRequested) return [];
  const source = state.task(handoff.sourceTaskId);
  const started = handoff.sourceTurnId === null ? undefined : state.turn(handoff.sourceTurnId);
  if (
    !source ||
    source.archivedAt !== null ||
    source.botId !== handoff.botId ||
    !started ||
    started.taskId !== source.id ||
    started.stopRequested ||
    started.status === "stopped"
  )
    return [];

  const answers = state
    .messages(turn.taskId)
    .filter((message) => message.turnId === turn.id && message.role === "bot");
  const events: NewEvent[] = [];
  let ordinal = state.lastOrdinal(source.id) + 1;
  const returned = new Map<string, string>();
  // Each returned page's first version among those returned, by their ids in the source task.
  const firsts = new Map<string, string>();
  // A document's formats returned together stay one document, under an id of the source task's own.
  const documents = new Map<string, string>();
  let room = MAX_TASK_FILE_BYTES - state.taskFileBytes(source.id);
  let left = false;
  for (const { file, text } of answers) {
    if (file === null) continue;
    if (file.size > room) {
      left = true;
      continue;
    }
    room -= file.size;
    const id = newId();
    const updates = file.updates && returned.get(file.updates);
    returned.set(file.id, id);
    const page =
      updates && file.type === "application/vnd.clawtrate.page"
        ? (firsts.get(updates) ?? updates)
        : undefined;
    if (page) firsts.set(id, page);
    const document = file.document && {
      id: documents.get(file.document.id) ?? newId(),
      name: file.document.name,
    };
    if (file.document && document) documents.set(file.document.id, document.id);
    events.push({
      kind: "file.sent",
      taskId: source.id,
      payload: {
        messageId: newId(),
        turnId: null,
        ordinal: ordinal++,
        text,
        file: {
          id,
          name: file.name,
          type: file.type,
          size: file.size,
          ...(updates && { updates }),
          ...(page && { page }),
          ...(document && { document }),
          ...(file.app && { app: file.app }),
        },
        fromTask: turn.taskId,
        copiedFromTask: turn.taskId,
        copies: [{ id, from: file.id }],
        ...from,
      },
    });
  }
  // Leave progress in the task. Retarget only links to its actual returned files, so they
  // still work if the person later removes that task.
  const words = answers.filter(
    (answer) => !answer.file && answer.status === "whole" && answer.text.trim() !== "",
  );
  const ids = Array.isArray(answerIds) ? new Set(answerIds) : undefined;
  const chosen = ids ? words.filter((answer) => ids.has(answer.id)) : words.slice(-1);
  const final = chosen.length > 0 ? chosen : answerOf(words);
  if (final.length > 0) {
    const prefix = `clawtrate://file/${encodeURIComponent(state.engineId)}/`;
    const here = prefix + encodeURIComponent(source.id) + "/";
    const there = prefix + encodeURIComponent(turn.taskId) + "/";
    const text = final
      .map((part) => part.text)
      .join("\n\n")
      .replace(/clawtrate:\/\/file\/[\w%-]+\/[\w%-]+\/([\w%-]+)/g, (link, id: string) =>
        link.startsWith(there) && returned.has(id) ? here + returned.get(id) : link,
      );
    events.push({
      kind: "message.sent",
      taskId: source.id,
      payload: {
        messageId: newId(),
        role: "bot",
        status: "whole",
        ordinal: ordinal++,
        text,
        fromTask: turn.taskId,
        ...from,
      },
    });
  }
  if (left)
    events.push({
      kind: "message.sent",
      taskId: source.id,
      payload: {
        messageId: newId(),
        role: "system",
        ordinal,
        text: "This chat has no room for all the files. Open the task to see them all.",
      },
    });
  return events;
}
