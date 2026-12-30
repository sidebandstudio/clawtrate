// Has the answers to questions marked secret say "Answered" in the live record, before it is migrated
// and before a new rollback copy is made. The SQL never relies on what a later migration adds.
//
// It only blanks. No row is made or goes, so nothing that counts on one can break. What still waited
// to go to a bot is closed once the engine is open, by its own commands (`answers.close`).
//
// Nothing could be put back if it went wrong, so it names each row it changes before it changes any,
// and looks before it commits: no other row changed, and in those only what it named. Otherwise it
// undoes all of it and throws, and the record is as it was.
import { closeSync, openSync, readSync, statfsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { cleanText } from "@clawtrate/agents";
import { sendAgainPrefix } from "@clawtrate/core";
import { EARLIER_ANSWERS_MIGRATION, readMeta } from "./schema.ts";
import { TITLE_MAX_CHARS, titleFrom, UNTITLED } from "./tasks/title.ts";
import { REPLY_PREVIEW_CHARS } from "./wire/frames.ts";

/** What a message says in place of its words. */
export const ANSWERED = "Answered";
/**
 * What the question keeps in place of an answer that was being handed over: a start may need one
 * there to read.
 */
const BLANK = JSON.stringify({ text: ANSWERED });

type Row = Record<string, unknown>;
type Value = string | number | null;
interface Edit {
  table: string;
  row: number;
  /** What each named column becomes. */
  to: Record<string, Value>;
}

/** Where a test changes something else, or ends the process. */
export const removalSeam: {
  /** Between the changes and the look at them. */
  beforeLook?: ((db: DatabaseSync) => void) | undefined;
  /** As each step is done, by its name. */
  after?: ((step: string) => void) | undefined;
  /** Whether the file is said to hold the words still, whatever it does. */
  found?: boolean | undefined;
  /** The bytes said to be free on the volume that holds a folder. */
  free?: ((folder: string) => number) | undefined;
} = {};

/** Told that the file could not be written anew, and whether that had begun and broke off. */
type NotAnew = (begun: boolean) => void;

/**
 * In the record's `meta` from the removal to the end of `clearEarlierAnswers`: what follows it is
 * still to be done. A process that ends in between forgets the words, so the next one can't look for
 * them, and writes the file anew.
 */
const UNFINISHED = "earlier-answers-unfinished";
/**
 * The last event at the time of the changes. An app that has read a chat up to there is given it
 * whole, so it shows the same (`follow`).
 */
export const REMOVED_THROUGH = "earlier-answers-removed-through";
/** Until `answers.close` is done: the messages whose words went (`Said`). */
export const TO_CLOSE = "earlier-answers-to-close";

/** The removal changed something it had not named. Nothing of it was kept. */
export class RemovalError extends Error {}

/** What the log is told where the file could not be written anew. */
export const NOT_ANEW_LINE =
  "Could not write the record anew. Will try again at the engine's next start.";

/** What each table needs to have for an answer with the mark to be in it. */
const NEEDS: Record<string, readonly string[]> = {
  requests: ["turn_id", "id", "task_id", "kind", "prompt", "answer_json", "action_json"],
  messages: [
    ...["id", "task_id", "role", "text"],
    ...["answers_json", "command_id", "reply_json", "links_json", "line_json", "ordinal"],
  ],
  events: ["sequence", "task_id", "kind", "payload_json"],
  effects: ["task_id", "kind", "status", "payload_json"],
  tasks: ["id", "title", "title_source", "title_person"],
  items: ["turn_id", "id", "input_json", "engine_tool", "engine_title"],
};

const keyOf = (turnId: unknown, requestId: unknown): string => JSON.stringify([turnId, requestId]);
const parsed = (json: unknown): Row => JSON.parse(String(json)) as Row;

/** A message that says such an answer, and its question; null once nothing says which that is. */
export type Said = [messageId: string, question: [turnId: string, requestId: string] | null];

/** What is to change in a record, and the messages whose words go. */
interface Plan {
  edits: Edit[];
  messages: Said[];
  /** Each typed answer, for the look at the file: in memory alone, and never said anywhere. */
  typed: string[];
}

/**
 * The changes that take the words out of `db`'s rows; none when it has no such answer. A record is
 * looked through until it is past the migration of this. From then on the engine keeps no such
 * answer, so what only looks like one is the person's own.
 */
export function planned(db: DatabaseSync): Plan {
  const plan: Plan = { edits: [], messages: [], typed: [] };
  for (const [table, columns] of Object.entries(NEEDS)) {
    const has = new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map(({ name }) => name),
    );
    if (columns.some((column) => !has.has(column))) return plan;
  }
  if (Number(readMeta(db, "schema_version")) >= EARLIER_ANSWERS_MIGRATION) return plan;
  const all = (sql: string) => db.prepare(sql).all() as Row[];
  const secret = new Map(
    all(
      `SELECT rowid AS row, * FROM requests
       WHERE kind = 'question' AND json_extract(action_json, '$.secret') = 1`,
    ).map((request) => [keyOf(request.turn_id, request.id), request]),
  );
  if (secret.size === 0) return plan;
  const has = (request: Row): boolean =>
    request.answer_json != null && ![BLANK, "null"].includes(String(request.answer_json));
  const edit = (table: string, row: unknown, to: Edit["to"]) =>
    void plan.edits.push({ table, row: Number(row), to });

  const said = saidIn(db, secret);
  const chats = JSON.stringify([...said.chats]);
  // Another chat has at most the name of one of these, which begins as such an answer does.
  const inChats = (column: string) =>
    `(task_id IN (SELECT value FROM json_each(?)) OR instr(${column}, 'Answer to \\"') > 0)`;
  const textOf = db.prepare("SELECT rowid AS row FROM messages WHERE id = ?");
  for (const [id, text] of said.texts) {
    if (text === ANSWERED) continue;
    plan.messages.push([id, said.questions.get(id) ?? null]);
    edit("messages", textOf.get(id)!.row, { text: ANSWERED });
    const begun = said.begins(text);
    if (begun !== undefined) plan.typed.push(text.slice(begun.length));
  }
  // A reply keeps the first words of what it replies to, and a link the name of its chat. Changed
  // after its own words, if it has both.
  for (const { row, task_id, reply_json, links_json } of db
    .prepare(
      `SELECT rowid AS row, task_id, reply_json, links_json FROM messages
       WHERE (reply_json IS NOT NULL OR links_json IS NOT NULL) AND ${inChats("links_json")}`,
    )
    .iterate(chats)) {
    const to: Edit["to"] = {};
    const reply = reply_json == null ? undefined : replied(parsed(reply_json), task_id, said);
    if (reply !== undefined) to.reply_json = JSON.stringify(reply);
    const links = links_json == null ? undefined : linked(JSON.parse(String(links_json)), said);
    if (links !== undefined) to.links_json = JSON.stringify(links);
    if (Object.keys(to).length === 0) continue;
    const own = plan.edits.find((each) => each.table === "messages" && each.row === Number(row));
    if (own === undefined) edit("messages", row, to);
    else Object.assign(own.to, to);
  }
  // A task started from a reply says the name its chat had then.
  for (const { row, line_json } of db
    .prepare(
      `SELECT rowid AS row, line_json FROM messages
       WHERE json_extract(line_json, '$.kind') = 'branched-from'
         AND task_id IN (SELECT value FROM json_each(?))`,
    )
    .all(chats)) {
    const from = startedFrom(parsed(line_json), said);
    if (from) edit("messages", row, { line_json: JSON.stringify(from.line), text: from.text });
  }
  // Such a chat has no name again: its next message gives it one.
  for (const { row, id, title } of db
    .prepare(
      `SELECT rowid AS row, id, title FROM tasks
       WHERE title_source = 'first-message' AND id IN (SELECT value FROM json_each(?))`,
    )
    .all(chats))
    if (said.names(title, id))
      edit("tasks", row, { title: "", title_source: null, title_person: null });
  for (const { row, turn_id, id, engine_title } of all(
    `SELECT rowid AS row, turn_id, id, engine_title FROM items
     WHERE engine_tool = 'read_task' AND instr(engine_title, 'Answer to "') = 1`,
  ))
    if (said.names(engine_title, said.readIn(turn_id, id)))
      edit("items", row, { engine_title: UNTITLED });

  // Those on their way to their program are marked so, without the words: the start then says what
  // became of each (`privateLeft`).
  const going = new Map<string, boolean>();
  for (const effect of all(
    `SELECT rowid AS row, * FROM effects WHERE status IN ('pending', 'running')`,
  )) {
    const payload = parsed(effect.payload_json);
    const key = keyOf(payload.turnId, payload.requestId);
    if (effect.kind === "request.respond" && secret.has(key))
      going.set(key, going.get(key) === true || effect.status === "running");
    const blank = blanked(effect, payload, secret, said);
    if (blank !== undefined) edit("effects", effect.row, { payload_json: JSON.stringify(blank) });
  }
  for (const [key, request] of secret) {
    const marked = (delivery: string) =>
      JSON.stringify({ ...parsed(request.action_json), delivery });
    if (!has(request)) {
      // It was being handed over, and nothing waits to do that any more: what became of it can't be
      // told here.
      const { delivery } = parsed(request.action_json);
      if (request.answer_json === BLANK && delivery === "sending" && !going.has(key))
        edit("requests", request.row, { action_json: marked("unsure") });
      continue;
    }
    const { text } = parsed(request.answer_json);
    if (typeof text === "string") plan.typed.push(text);
    edit("requests", request.row, {
      answer_json: going.get(key) === true ? BLANK : null,
      ...(going.has(key) && { action_json: marked("sending") }),
    });
  }
  for (const event of db
    .prepare(
      `SELECT sequence AS row, task_id, kind, payload_json FROM events
       WHERE ${inChats("payload_json")}`,
    )
    .iterate(chats)) {
    const payload = parsed(event.payload_json);
    const blank = blanked(event, payload, secret, said);
    if (blank === undefined) continue;
    edit("events", event.row, { payload_json: JSON.stringify(blank) });
    // One taken back since is in no row but these.
    const text = blank.answer === null && (payload.answer as Row | null)?.text;
    if (typeof text === "string") plan.typed.push(text);
  }
  return plan;
}

/** How an answer's words begin once it has a run of its own (`answerBody`): its question first. */
const beginningOf = (request: Row): string => `Answer to "${String(request.prompt)}": `;

/** The messages that say such an answer (`saidIn`), and what tells the words of one elsewhere. */
interface SaidIn {
  /** Each one's words, by its id. */
  texts: Map<string, string>;
  questions: Map<string, Said[1]>;
  /** The chats with a secret question, and the tasks started from a reply of one. */
  chats: ReadonlySet<string>;
  /** How `text` begins, if as such an answer in any chat. */
  begins(text: string): string | undefined;
  /**
   * Whether `text`, which `taskId` keeps of its message `id`, is such an answer. `of`: how that
   * place keeps words, where it isn't whole as they are.
   */
  says(id: unknown, text: string, taskId: unknown, of?: (text: string) => string): boolean;
  /**
   * Whether the chat `taskId`, or any where that isn't known, got the name `name` from such an
   * answer: the first message of a chat without a name gives it one.
   */
  names(name: unknown, taskId?: unknown): boolean;
  /** The chat a call of `read_task` read; undefined where that isn't kept. */
  readIn(turnId: unknown, itemId: unknown): string | undefined;
}

/** Whose words a message has, as far as is known: `secret`, and the question they answer. */
interface Source {
  secret: boolean;
  question: [turnId: string, requestId: string] | null;
}

/**
 * What a task started from a reply of `task_id` has of it, in order (`branchMessages`): without
 * lines, progress, what an unfinished run said, and what came from elsewhere. `rowid`: the line in
 * that task, so nothing said since. The bot's words before a chat began anew (`import/anew.ts`)
 * aren't given on either.
 */
const GIVEN_ON = `
  SELECT id, role, text, quotes_json, answers_json FROM messages
  WHERE task_id = ?1 AND rowid < ?2 AND source IS NULL AND from_task IS NULL
    AND ((role = 'person' AND handed_at IS NOT NULL AND from_bot IS NULL
          AND handed_to_json IS NULL AND check_in_id IS NULL
          AND id NOT IN (SELECT message_id FROM turns WHERE task_id = ?1 AND status = 'queued'))
      OR (role = 'bot' AND status = 'whole' AND COALESCE(progress, 0) = 0
          AND ordinal > COALESCE((SELECT json_extract(value, '$."' || ?1 || '"') FROM meta
            WHERE key = 'begun_anew'), -1)
          AND (turn_id IS NULL OR EXISTS (SELECT 1 FROM turns
               WHERE turns.id = messages.turn_id AND turns.status = 'finished'))))
  ORDER BY ordinal`;

/** Whether `copy` is `said` as a task started from its chat has it. */
const copyOf = (copy: Row, said: Row): boolean =>
  copy.role === said.role &&
  (copy.text === said.text ||
    // One that quotes a reply left out has the quote before its own words (`withQuotes`).
    (said.quotes_json != null &&
      String(copy.text).startsWith("> Quoting ") &&
      String(copy.text).endsWith(String(said.text))));

/** What a receipt of `task.branch` names at least where the copy left out earlier messages. */
const CUT = 200;

/**
 * The messages, by their ids, that a task started from a reply of a chat deleted since has of such
 * answers of a chat before that one. `asked`: the chats with a secret question; `texts` and
 * `answers`: the messages there that say such an answer, and their words. Each is told by itself,
 * and all of this is needed:
 *
 * - the receipt of the deleted chat, which outlives it: that one was itself started from a reply. It
 *   names the task, then what was copied, a file by an id of its own, and the line. A message
 *   further on than all of that was written there after;
 * - the very words of an answer that its chat links to the question, or that names it;
 * - the same message after it as in that chat, and before it. A reply is chosen after the answer and
 *   all between is copied, so a true copy always has the one after. It begins with the answer only
 *   where that chat does, or where earlier messages were left out.
 */
function copiedBy(
  db: DatabaseSync,
  { line, task_id, chat, ordinal, earlier }: Row,
  asked: readonly string[],
  texts: ReadonlyMap<string, string>,
  answers: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlySet<string> {
  const found = new Set<string>();
  const here = db
    .prepare(
      "SELECT id, role, text FROM messages WHERE task_id = ? AND ordinal < ? ORDER BY ordinal",
    )
    .all(String(task_id), Number(ordinal)) as Row[];
  const ofItsBot = db.prepare(
    "SELECT 1 FROM tasks WHERE id = ? AND bot_id = (SELECT bot_id FROM tasks WHERE id = ?)",
  );
  const chats = asked.filter(
    (from) =>
      here.some(({ text }) => answers.get(from)?.has(String(text))) &&
      ofItsBot.get(from, String(task_id)) !== undefined,
  );
  if (chats.length === 0) return found;
  const receipt = db
    .prepare(
      `SELECT json_array_length(made_json) AS made FROM receipts
       WHERE kind = 'task.branch' AND status = 'accepted' AND json_extract(made_json, '$[0]') = ?`,
    )
    .get(String(chat));
  if (receipt === undefined) return found;
  const cut = Number(receipt.made) >= CUT || earlier === 1;
  const copy = here.slice(0, Number(receipt.made) - 2);
  const given = db.prepare(GIVEN_ON);
  for (const from of chats) {
    const said = given.all(from, Number(line)) as Row[];
    const beside = (at: number, place: number): boolean => {
      const [one, other] = [copy[at], said[place]];
      return one !== undefined && other !== undefined && copyOf(one, other);
    };
    for (const [at, { id, role, text }] of copy.entries())
      if (
        role === "person" &&
        said.some(
          (each, place) =>
            each.role === "person" &&
            each.text === text &&
            texts.has(String(each.id)) &&
            (each.answers_json != null || String(text).startsWith('Answer to "')) &&
            beside(at + 1, place + 1) &&
            (at === 0 ? place === 0 || cut : beside(at - 1, place - 1)),
        )
      )
        found.add(String(id));
  }
  return found;
}

/**
 * An id that a message sent again has (`sendAgainId`): its count is at the end, or it is no random
 * UUID, which a message's own is (`newSendId`).
 */
const SENT_AGAIN = /^message-send:(?:[0-9a-f]{24}0000000[1-4]|(?!.{12}4.{3}[89ab])[0-9a-f]{32})$/;

/**
 * The messages that say such an answer: the person's own, and each one sent again from it, by Try
 * again or at a limit's reset, however often. What says so, the surest first:
 *
 * - its link: the question it answers, or, sent again, its command's id, made of the first's id
 *   (`sendAgainId`), which is known for a day after that one is deleted;
 * - the exact words of an answer before it, its question with them. Where an ordinary one says the
 *   same, it is ordinary;
 * - how it begins, and only under an id that a message sent again has (`SENT_AGAIN`). An answer
 *   names its question once it has a run of its own (`answerBody`), and only such a one is ever sent
 *   again. This is all there is of one whose first message is gone.
 *
 * Any other message stays as it is, also one that begins so: a person or a bot can write that too.
 *
 * The bare words of an answer that the asking run took are no message's sign: an ordinary one can
 * say as much. Only in a task started from a reply (`branchTask`) they are: its copies don't say what
 * they answered, so there an ordinary message with the very words goes too. Where the chat it names
 * is gone, only what is beside it tells one (`copiedBy`).
 */
function saidIn(db: DatabaseSync, secret: ReadonlyMap<string, Row>): SaidIn {
  const texts = new Map<string, string>();
  const questions: SaidIn["questions"] = new Map();
  const begins = new Map<string, Set<string>>();
  for (const request of secret.values()) {
    const taskId = String(request.task_id);
    begins.set(taskId, (begins.get(taskId) ?? new Set<string>()).add(beginningOf(request)));
  }
  const asked = [...begins.keys()];
  /** Every task started from a reply, in order: its line, and whether the chat it names is gone. */
  const started = db
    .prepare(
      `SELECT rowid AS line, task_id, json_extract(line_json, '$.taskId') AS chat, ordinal,
         json_extract(line_json, '$.earlier') AS earlier,
         json_extract(line_json, '$.taskId') NOT IN (SELECT id FROM tasks) AS gone FROM messages
       WHERE json_extract(line_json, '$.kind') = 'branched-from' ORDER BY rowid`,
    )
    .all();
  /** Those of a reply of such a chat, or of one of these, by the chat. */
  const copies = new Map<string, string>();
  for (const { task_id, chat, gone } of started) {
    const taskId = String(task_id);
    const those = begins.get(String(chat));
    if (gone || those === undefined) continue;
    copies.set(taskId, String(chat));
    begins.set(taskId, new Set([...(begins.get(taskId) ?? []), ...those]));
  }
  const beginsIn = (text: string, taskId: string) =>
    [...(begins.get(taskId) ?? [])].find((each) => text.startsWith(each));
  const chats = JSON.stringify([...begins.keys()]);

  const sourceOf = ({ turnId, requestId }: Row): Source => {
    const question: Source["question"] = [String(turnId), String(requestId)];
    return { secret: secret.has(keyOf(...question)), question };
  };
  /** By what the ids begin with that its message goes again under. */
  const again = new Map<string, Source>();
  /** Of each message whose sending is kept still, by its id, also of one deleted since. */
  const sent = new Map<string, Source>();
  /** The words of such answers in each chat, whole. */
  const answers = new Map<string, Set<string>>();
  const answered = (taskId: string, text: string) => {
    if (text !== ANSWERED) answers.set(taskId, (answers.get(taskId) ?? new Set()).add(text));
  };
  for (const { task_id, payload_json } of db
    .prepare(
      `SELECT task_id, payload_json FROM events
       WHERE task_id IN (SELECT value FROM json_each(?)) AND kind = 'message.sent'
         AND json_extract(payload_json, '$.answers') IS NOT NULL`,
    )
    .iterate(chats)) {
    const { messageId, answers: to, text } = parsed(payload_json);
    const source = sourceOf(to as Row);
    if (source.secret && typeof text === "string") answered(String(task_id), text);
    sent.set(String(messageId), source);
    again.set(sendAgainPrefix(String(messageId)), source);
  }
  /** What the messages of each chat say that begin so, in order. */
  const bodies = new Map<string, (Source & { text: string })[]>();
  for (const { id, task_id, text, answers_json, command_id } of db
    .prepare(
      `SELECT id, task_id, text, answers_json, command_id FROM messages
       WHERE task_id IN (SELECT value FROM json_each(?)) AND (answers_json IS NOT NULL
         OR (role = 'person' AND instr(text, 'Answer to "') = 1)) ORDER BY rowid`,
    )
    .iterate(chats)) {
    const [messageId, taskId, words] = [String(id), String(task_id), String(text)];
    const begun = beginsIn(words, taskId);
    const said = bodies.get(taskId) ?? [...(bodies.get(copies.get(taskId) ?? "") ?? [])];
    bodies.set(taskId, said);
    let source =
      answers_json == null
        ? again.get(String(command_id).slice(0, sendAgainPrefix("").length))
        : sourceOf(parsed(answers_json));
    if (source === undefined) {
      if (begun === undefined) continue;
      const same = said.filter((each) => each.text === words);
      const guessed = same.length === 0 && SENT_AGAIN.test(String(command_id));
      const like = guessed && said.findLast((each) => each.secret && each.text.startsWith(begun));
      // Kept as ordinary, so what sends it again and what repeats its words stay with it.
      source = same.findLast((each) => !each.secret) ??
        same.at(-1) ?? { secret: guessed, question: like ? like.question : null };
    }
    again.set(sendAgainPrefix(messageId), source);
    if (begun !== undefined) said.push({ ...source, text: words });
    if (!source.secret) continue;
    texts.set(messageId, words);
    questions.set(messageId, source.question);
    answered(taskId, words);
  }
  const copied = db.prepare(
    "SELECT id, text FROM messages WHERE task_id = ? AND role = 'person' AND ordinal < ?",
  );
  for (const each of started) {
    const taskId = String(each.task_id);
    const there = answers.get(String(each.chat));
    const those = each.gone ? copiedBy(db, each, asked, texts, answers) : undefined;
    if (!(those ?? there)?.size) continue;
    for (const { id, text } of copied.all(taskId, Number(each.ordinal))) {
      const [messageId, words] = [String(id), String(text)];
      if (texts.has(messageId) || !(those ? those.has(messageId) : there?.has(words))) continue;
      texts.set(messageId, words);
      questions.set(messageId, null);
      answered(taskId, words);
    }
  }

  /**
   * Whether `text`, kept elsewhere as `of` keeps words, is such an answer of the chat `taskId`: only
   * where a message there says so and no ordinary one does.
   */
  const isSaid = (text: string, taskId: string, of: (text: string) => string): boolean => {
    const same = (bodies.get(taskId) ?? []).filter((each) => of(each.text) === text);
    return same.length > 0 && same.every((each) => each.secret);
  };
  const there = db.prepare("SELECT 1 FROM messages WHERE id = ?");
  const read = db.prepare(
    `SELECT CASE WHEN json_valid(input_json) THEN json_extract(input_json, '$.task_id') END AS chat
     FROM items WHERE turn_id = ? AND id = ?`,
  );
  return {
    texts,
    questions,
    chats: new Set([...begins.keys(), ...answers.keys()]),
    begins: (text) =>
      [...begins.values()].flatMap((of) => [...of]).find((each) => text.startsWith(each)),
    says(id, text, taskId, of = (each) => each) {
      const messageId = String(id);
      if (texts.has(messageId)) return true;
      if (there.get(messageId) !== undefined) return false;
      return sent.get(messageId)?.secret ?? isSaid(text, String(taskId), of);
    },
    names: (name, taskId) =>
      (taskId === undefined ? [...begins.keys()] : [String(taskId)]).some(
        (chat) =>
          isSaid(String(name), chat, titleFrom) ||
          isSaid(String(name), chat, (each) => cleanText(titleFrom(each), TITLE_MAX_CHARS)),
      ),
    readIn(turnId, itemId) {
      const chat = read.get(String(turnId), String(itemId))?.chat;
      return typeof chat === "string" ? chat : undefined;
    },
  };
}

/** The line of a task started from a reply, and its words, without such a name; undefined without one. */
function startedFrom(line: Row, said: SaidIn): { line: Row; text: string } | undefined {
  return line.kind === "branched-from" && said.names(line.title, line.taskId)
    ? { line: { ...line, title: UNTITLED }, text: `Started from “${UNTITLED}”` }
    : undefined;
}

/** `links`, without such a name; undefined where none has it. */
function linked(links: Row[], said: SaidIn): Row[] | undefined {
  const has = (link: Row) => said.names(link.name, link.taskId);
  return links.some(has)
    ? links.map((link) => (has(link) ? { ...link, name: UNTITLED } : link))
    : undefined;
}

/** As a reply keeps the words of what it replies to (`repliedTo`). */
const inReply = (text: string): string => cleanText(text.trim(), REPLY_PREVIEW_CHARS);

/** `reply`, without such words; undefined where it has none. */
const replied = (reply: Row, taskId: unknown, said: SaidIn): Row | undefined =>
  reply.text !== ANSWERED && said.says(reply.messageId, String(reply.text), taskId, inReply)
    ? { ...reply, text: ANSWERED }
    : undefined;

/** What says a message of a person's, or gives it to a run: a bot's own words are none of them. */
const SAYS: ReadonlySet<unknown> = new Set(["message.sent", "turn.queued", "turn.steer"]);

/** The `payload` of an event or an effect, without such words; undefined where it has none. */
function blanked(
  { kind, task_id }: Row,
  payload: Row,
  secret: ReadonlyMap<string, Row>,
  said: SaidIn,
): Row | undefined {
  const to: Row = {};
  if (payload.answer != null && secret.has(keyOf(payload.turnId, payload.requestId)))
    to.answer = null;
  // The message's own words, and those a later run of it is given.
  for (const key of ["text", "forwardedAnswer"]) {
    const words = payload[key];
    if (typeof words !== "string" || words === "" || words === ANSWERED) continue;
    const { messageId, taskId } = payload;
    if (
      said.texts.has(String(messageId)) ||
      (SAYS.has(kind) && said.says(messageId, words, task_id ?? taskId))
    )
      to[key] = ANSWERED;
  }
  // A message's own reply, and the one the bot's words follow, in each piece of them.
  for (const key of ["replyTo", "thread"]) {
    const reply = payload[key] && replied(payload[key] as Row, task_id, said);
    if (reply) to[key] = reply;
  }
  const { title, source, engineTitle, links, link, line } = payload;
  if (line) Object.assign(to, startedFrom(line as Row, said));
  if (kind === "task.titled" && source === "first-message" && said.names(title, task_id))
    Object.assign(to, { title: "", source: null });
  if (payload.engineTool === "read_task" && typeof engineTitle === "string")
    if (said.names(engineTitle, said.readIn(payload.turnId, payload.itemId)))
      to.engineTitle = UNTITLED;
  const unnamed = Array.isArray(links) ? linked(links as Row[], said) : undefined;
  if (unnamed) to.links = unnamed;
  const one = link ? linked([link as Row], said) : undefined;
  if (one) to.link = one[0];
  return Object.keys(to).length === 0 ? undefined : { ...payload, ...to };
}

/**
 * Removes the words from the rows, all of them or none, and gives what it changed. A record without
 * such an answer isn't written to.
 */
export function removeEarlierAnswers(db: DatabaseSync): Pick<Plan, "edits" | "typed"> {
  db.exec("BEGIN IMMEDIATE");
  try {
    const { edits, messages, typed } = planned(db);
    if (edits.length > 0) {
      apply(db, edits);
      const keep = db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
      keep.run(UNFINISHED, "1");
      // With those of an earlier start that was held, or ended, before it closed them.
      const before = db.prepare("SELECT value FROM meta WHERE key = ?").get(TO_CLOSE)?.value;
      const all = new Map(messages);
      for (const [id, question] of before ? (JSON.parse(String(before)) as Said[]) : [])
        all.set(id, question ?? all.get(id) ?? null);
      const last = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'events'").get()?.seq;
      keep.run(REMOVED_THROUGH, String(last ?? 0));
      keep.run(TO_CLOSE, JSON.stringify([...all]));
    }
    removalSeam.after?.("changed");
    db.exec("COMMIT");
    return { edits, typed };
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

function apply(db: DatabaseSync, edits: readonly Edit[]): void {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map(({ name }) => String(name));
  const counts = () =>
    new Map(
      tables.map((name) => [
        name,
        Number(db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get()!.n),
      ]),
    );
  const changes = () => Number(db.prepare("SELECT total_changes() AS n").get()!.n);
  const rowOf = ({ table, row }: Edit) =>
    db.prepare(`SELECT * FROM "${table}" WHERE rowid = ?`).get(row) as Row | undefined;

  const [had, before, rows] = [counts(), changes(), edits.map(rowOf)];
  for (const { table, row, to } of edits) {
    db.prepare(
      `UPDATE "${table}" SET ${Object.keys(to)
        .map((column) => `"${column}" = ?`)
        .join(", ")} WHERE rowid = ?`,
    ).run(...Object.values(to), row);
  }
  removalSeam.beforeLook?.(db);

  if (changes() - before !== edits.length) throw new RemovalError("Another row changed.");
  const has = counts();
  for (const name of tables)
    if (has.get(name) !== had.get(name)) throw new RemovalError(`${name} has other rows.`);
  for (const [at, edit] of edits.entries()) {
    const [was, is] = [rows[at], rowOf(edit)];
    if (was === undefined || is === undefined)
      throw new RemovalError(`A row of ${edit.table} isn't there.`);
    const meant = { ...was, ...edit.to };
    if (Object.keys(is).some((column) => is[column] !== meant[column]))
      throw new RemovalError(`A row of ${edit.table} changed otherwise.`);
  }
}

/** Whether an earlier look removed some and its file is still to be seen to. */
export const isUnfinished = (db: DatabaseSync): boolean =>
  db.prepare("SELECT 1 FROM meta WHERE key = ?").get(UNFINISHED) !== undefined;

/**
 * Blanks private answers in the record and checkpoints the write-ahead file. Even with
 * `secure_delete`, check the file for words long enough to identify and rewrite it if needed.
 * An ordinary message can say the same and stays, so finding a match afterwards is no failure.
 *
 * Once the rows are changed, `notAnew` is told of what fails in the file, which stays unfinished.
 * Without it, that is thrown.
 */
export function clearEarlierAnswers(db: DatabaseSync, path: string, notAnew?: NotAnew): number {
  // An earlier start removed some and ended before the file was seen to, or could not: nobody
  // knows those words any more, whatever is removed now.
  const left = isUnfinished(db);
  const { edits, typed } = removeEarlierAnswers(db);
  removalSeam.after?.("removed");
  if (edits.length > 0 || left) clearFile(db, path, left ? undefined : typed, notAnew);
  return edits.length;
}

/** Writes the file anew where an earlier start could not. A failure is told and ends nothing. */
export function finishEarlierAnswers(db: DatabaseSync, path: string, notAnew: NotAnew): void {
  if (isUnfinished(db)) clearFile(db, path, undefined, notAnew);
}

/** Sees to the file once the rows are changed: `typed`, what to look for, or not known any more. */
function clearFile(
  db: DatabaseSync,
  path: string,
  typed: readonly string[] | undefined,
  notAnew?: NotAnew,
): void {
  let begun = false;
  try {
    foldIn(db);
    removalSeam.after?.("folded");
    if (typed === undefined || fileHas(path, typed)) {
      needsRoom(db, path);
      begun = true;
      db.exec("VACUUM");
      removalSeam.after?.("written anew");
    }
    db.prepare("DELETE FROM meta WHERE key = ?").run(UNFINISHED);
    foldIn(db);
    removalSeam.after?.("cleared");
  } catch (error) {
    if (notAnew === undefined) throw error;
    try {
      // What was written before it failed takes room the safety copy needs.
      foldIn(db);
    } catch {
      // What needs the record next says so.
    }
    notAnew(begun);
  }
}

/**
 * Throws where the disk can't take a `VACUUM` of the record at `path`: it is built whole in a file in
 * the system's temporary folder, then written whole to the write-ahead file beside the record.
 */
function needsRoom(db: DatabaseSync, path: string): void {
  const number = (name: string) => Number(Object.values(db.prepare(`PRAGMA ${name}`).get()!)[0]);
  const [pages, size] = [number("page_count"), number("page_size")];
  const built = pages * size;
  // Each page there has a header of 24 bytes, and the file one of 32.
  const logged = pages * (size + 24) + 32;
  const [beside, temporary] = [dirname(path), tmpdir()];
  const free = removalSeam.free ?? freeOn;
  const needs: [string, number][] =
    statSync(beside).dev === statSync(temporary).dev
      ? [[beside, built + logged]]
      : [
          [beside, logged],
          [temporary, built],
        ];
  for (const [folder, needed] of needs) {
    const there = free(folder);
    if (there < needed) throw new Error("There is no room to write the record anew.");
  }
}
const freeOn = (folder: string): number => {
  const { bavail, bsize } = statfsSync(folder);
  return bavail * bsize;
};

/** Folds the write-ahead file into the record and cuts it, so what was overwritten isn't in it. */
export function foldIn(db: DatabaseSync): void {
  const { busy } = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as { busy: number };
  if (busy !== 0) throw new Error("The write-ahead file could not be folded in.");
}

/** Shorter words can be anywhere. */
const LOOKED_FOR_MIN = 12;
/** Of longer ones, as much of the start and of the end: a page break or a new row can be between. */
const PIECE = 16;
const READ_AT_ONCE = 1024 * 1024;
/**
 * SQLite keeps these bytes of a file for its locks and never writes them. Windows refuses to read
 * bytes another handle has locked, so they are gone around.
 */
const LOCK_AT = 0x40000000;
const LOCK_BYTES = 512;
const FEW = 40;

/** Whether the file at `path` has the start or the end of one of `words` in it. */
export function fileHas(path: string, words: readonly string[]): boolean {
  if (removalSeam.found !== undefined) return removalSeam.found;
  // Each as one byte a character, so a piece of the file is compared as text.
  const pieces = new Set<string>();
  for (const word of words) {
    // As a row has it, and as JSON has it.
    for (const said of [word, JSON.stringify(word).slice(1, -1)]) {
      const bytes = Buffer.from(said);
      if (bytes.length < LOOKED_FOR_MIN) continue;
      pieces.add(bytes.toString("latin1", 0, Math.min(PIECE, bytes.length)));
      pieces.add(bytes.toString("latin1", Math.max(0, bytes.length - PIECE)));
    }
  }
  if (pieces.size === 0) return false;
  const few = pieces.size <= FEW ? [...pieces].map((each) => Buffer.from(each, "latin1")) : null;
  // Of many, by their first four bytes first: the file is gone through once, however many there are.
  const starts = new Set([...pieces].map((each) => Buffer.from(each, "latin1").readInt32LE(0)));
  const lengths = [...new Set([...pieces].map((each) => each.length))];
  const fd = openSync(path, "r");
  try {
    const block = Buffer.alloc(PIECE + READ_AT_ONCE);
    // The end of the last part stays in front of the next, for a piece over both.
    for (let kept = 0, at = 0; ;) {
      if (at === LOCK_AT) at += LOCK_BYTES;
      const until = at < LOCK_AT ? Math.min(READ_AT_ONCE, LOCK_AT - at) : READ_AT_ONCE;
      const read = readSync(fd, block, kept, until, at);
      if (read === 0) return false;
      at += read;
      const end = kept + read;
      const part = block.subarray(0, end);
      // The system's own search is far faster, a piece at a time.
      if (few !== null) {
        if (few.some((piece) => part.includes(piece))) return true;
      } else
        for (let i = 0; i + 4 <= end; i += 1)
          if (
            starts.has(part.readInt32LE(i)) &&
            lengths.some((length) => pieces.has(part.toString("latin1", i, i + length)))
          )
            return true;
      kept = Math.min(PIECE, end);
      block.copyWithin(0, end - kept, end);
    }
  } finally {
    // Elsewhere, closing any descriptor of a record lets go of the locks this process holds on it
    // (`openHomeRecord`), so it stays open until the process ends: once for a record, ever.
    if (process.platform === "win32") closeSync(fd);
  }
}
