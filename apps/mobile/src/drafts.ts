// Unsent drafts (F-073): one per task on each gateway, by the gateway's own identity, kept while
// the app runs and, in core's store (the Keychain on iPhone), across launches. Until the gateway
// has named itself, a draft lives in memory for that connection only, and goes to the gateway
// once the connection names it; never by its address, which another gateway can answer at.
// While a connection says who its gateway is again (each reconnect), the draft shown is still
// that of the gateway it last confirmed in this launch (`place`): the same one back, nothing
// moves; another, its own draft shows, and the first keeps what was typed meanwhile.
// Words handed to core leave the draft and stay kept, in the same change, until the gateway
// accepts them, they are cancelled, or the task's history read from the gateway they were written
// for no longer has them waiting (`hold`): if iOS ends the app first, they come back to their
// field on the next launch in the order they were sent, never sent by themselves, marked as
// maybe sent already (`returned`). Files sent with them aren't kept (files live only while the
// app runs, `attached.ts`): the draft says so instead (`lostFiles`), also for a message that was
// files alone, until a message is sent from it or its field is emptied (also before the kept
// drafts were read); a send refused brings the line back. Use another gateway forgets them all,
// and a send still out then brings nothing back.
// A skill or command chosen from "/" is the draft's chip (`chip`), kept with its words under the
// same key, across launches too, and only for a gateway that has named itself. Words handed to
// core take the chip with them, as the text it sends in front (`sentText`); a send refused brings
// both back. What each send was pressed with (its words apart from its chip, the chip, and the
// message it replied to) is kept with it in memory only, while it is held, so Edit puts back
// exactly that (`pressed`).
// The kept drafts are one stored item, written again after each change, one write at a time, so
// a later draft is never overwritten by an earlier one.

import type { ClawtrateState, ConnectionState, KeyValueStore, MenuRow } from "@clawtrate/core";
import type { ReplyTarget } from "./presentation/message-actions.ts";

/** The stored item that holds every draft, oldest first. */
export const DRAFTS_KEY = "drafts";
/** Drafts kept at most: past this, the oldest gives way. */
export const MAX_DRAFTS = 50;

/** Words handed to core, kept until the gateway accepts what they became. */
export type Held = {
  /** They became this message of this task. */
  sent(task: string, id: string): void;
  /** Nothing went: they are no longer kept here, and the draft's line about lost files is back. */
  release(): void;
  /**
   * Nothing of them comes back to the draft: a task creation core keeps a record of has them and
   * says what became of them, or the draft was forgotten or dropped since.
   */
  tracked(): boolean;
};

/** What a Send was pressed with: the words apart from their chip, the chip, and the reply's quote. */
export type Pressed = { words: string; chip: MenuRow | null; quote: ReplyTarget | null };

export type Drafts = {
  /** The draft for a key (`draftKey`): "" when there is none, or until `ready`. */
  get(key: string): string;
  /** Keep a draft; an empty one is removed. */
  set(key: string, text: string): void;
  /** The skill or command chosen from "/" for a draft, sent in front of its words; or null. */
  chip(key: string): MenuRow | null;
  /** Choose a draft's chip, or take it away. A gateway not named yet keeps none. */
  setChip(key: string, chip: MenuRow | null): void;
  /**
   * Where a task's draft is on this connection: while the connection is saying who its gateway is
   * again, the draft of the gateway it last confirmed.
   */
  place(connection: Pick<ConnectionState, "gatewayId" | "target">, task: string): { key: string };
  /** The draft holds words sent before iOS ended the app, not known to have gone. */
  returned(key: string): boolean;
  /** Files were sent from this draft before iOS ended the app, not known to have gone, and not kept. */
  lostFiles(key: string): boolean;
  /**
   * Keep words being sent from this draft, its chip's text in front; `bot` for a new task's first
   * message, `files` the number of files sent with them. The words and the chip leave the draft.
   */
  hold(key: string, text: string, bot?: string, files?: number, pressed?: Pressed): Held;
  /** What the message `id`, still held here, was pressed with (`hold`); null when not known. */
  pressed(id: string): Pressed | null;
  /**
   * A deleted task's draft (`draftKey`) and the words held from it go: none is sent or brought back
   * on a later launch.
   */
  drop(key: string): Promise<void>;
  /**
   * Forget every draft and held word: the gateway is forgotten. Settles once the store keeps none
   * of them, and rejects when it couldn't delete them; called again, it tries again.
   */
  forget(): Promise<void>;
  /** Called after each change to what `get`, `returned` and `lostFiles` give. */
  subscribe(listener: () => void): () => void;
  /** Settles once the drafts kept from an earlier launch have been read. */
  ready: Promise<void>;
};

/** What the drafts follow of core's state: who the gateway is, and what became of a send. */
export type DraftsState = {
  get(): Pick<ClawtrateState, "connection" | "transcripts" | "creations">;
  subscribe(listener: () => void): () => void;
};

/** Keys of drafts kept in memory for one connection: before its gateway has named itself. */
const LOCAL = "#";

/**
 * A draft's key: the gateway by its identity and the task (or `new:<bot>` for a task not
 * created yet); before the gateway has named itself, the connection's target instead.
 */
export function draftKey(
  connection: Pick<ConnectionState, "gatewayId" | "target">,
  task: string,
): string {
  return `${connection.gatewayId ?? `${LOCAL}${connection.target}`}|${task}`;
}

/** The draft is a named gateway's: its gateway has said who it is. */
export const named = (key: string) => !key.startsWith(LOCAL);

const gatewayOf = (key: string) => key.slice(0, key.indexOf("|"));
const taskOf = (key: string) => key.slice(key.indexOf("|") + 1);
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const words = (value: unknown): value is string => typeof value === "string" && value !== "";

type Kept = {
  drafts: Array<[string, string]>;
  /** The draft's key, the words, and the number of files sent with them when there were any. */
  held: Array<[string, string, number]>;
  returned: string[];
  lost: string[];
  chips: Array<[string, MenuRow]>;
};
/** The kinds a chip is: "/" rows. A mention is words. */
const CHIP_KINDS: ReadonlySet<unknown> = new Set(["your-skill", "team-skill", "skill", "command"]);
/** A kept chip as `MenuRow` has it, or null. */
function chipOf(value: unknown): MenuRow | null {
  if (!record(value) || !CHIP_KINDS.has(value.kind) || !words(value.name)) return null;
  if (!words(value.insert) || !value.insert.startsWith("/")) return null;
  return {
    kind: value.kind as MenuRow["kind"],
    name: value.name,
    description: typeof value.description === "string" ? value.description : null,
    insert: value.insert,
  };
}
const fileCount = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;

function parse(value: string | null): Kept {
  try {
    const kept: unknown = value === null ? null : JSON.parse(value);
    if (!record(kept)) throw new Error("not drafts");
    return {
      drafts: Object.entries(record(kept.drafts) ? kept.drafts : {}).filter(
        (entry): entry is [string, string] => words(entry[1]),
      ),
      held: (Array.isArray(kept.held) ? kept.held : []).flatMap((each): Kept["held"] =>
        Array.isArray(each) &&
        words(each[0]) &&
        (words(each[1]) || (each[1] === "" && fileCount(each[2]) > 0))
          ? [[each[0], each[1], fileCount(each[2])]]
          : [],
      ),
      returned: (Array.isArray(kept.returned) ? kept.returned : []).filter(words),
      lost: (Array.isArray(kept.lost) ? kept.lost : []).filter(words),
      chips: Object.entries(record(kept.chips) ? kept.chips : {}).flatMap(
        ([key, value]): Kept["chips"] => {
          const chip = chipOf(value);
          return chip ? [[key, chip]] : [];
        },
      ),
    };
  } catch {
    return { drafts: [], held: [], returned: [], lost: [], chips: [] };
  }
}

type Holding = {
  key: string;
  text: string;
  /** A new task's bot, until the creation is known. */
  bot: string | null;
  /** The message, or the task creation, they became. */
  id: string | null;
  /** The task the message is in; null while it is a creation. */
  task: string | null;
  /** Core keeps a record of the creation. */
  recorded: boolean;
  /** Files sent with the words. */
  files: number;
  /** Forget or Drop ended the draft they came from: nothing of them comes back. */
  ended: boolean;
  /** What Send was pressed with; in memory only. */
  pressed: Pressed | null;
};

export function createDrafts(store: KeyValueStore, state?: DraftsState): Drafts {
  const drafts = new Map<string, string>();
  const local = new Map<string, string>();
  const returned = new Set<string>();
  /** Drafts whose files went with a message iOS ended the app on: their files weren't kept. */
  const lost = new Set<string>();
  /** Each named gateway's drafts' chips. */
  const chips = new Map<string, MenuRow>();
  /** Chips chosen or taken away before the kept drafts were read: these win over what was kept. */
  const earlyChips = new Set<string>();
  let held: Holding[] = [];
  const listeners = new Set<() => void>();
  // Written before the kept drafts were read: these win over what was kept, an empty one too.
  const early = new Map<string, string>();
  let read = false;
  let forgotten = false;
  // Drafts emptied, dropped or forgotten, counted: a refused send's line about lost files comes
  // back only if none was since it was held.
  let clears = 0;
  /** The gateway each task history shown was read from: the one named when it was first seen. */
  const loadedFrom = new WeakMap<object, string | null>();
  /** The gateway this launch last confirmed, and the connection target it was confirmed on. */
  let confirmed: { target: number; gatewayId: string } | null = null;
  let writing = false;
  let again = false;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  // Whoever waits for the next write to land: true once the store has it, false when it failed.
  let waiting: Array<(stored: boolean) => void> = [];
  /** Write what is kept now, once any write on its way has landed; whether the store took it. */
  const write = () =>
    new Promise<boolean>((settle) => {
      waiting.push(settle);
      if (!read || writing) again = true;
      else flush();
    });
  const flush = () => {
    again = false;
    writing = true;
    const settling = waiting;
    waiting = [];
    // Held words whose gateway hasn't named itself go once it has, under its name.
    const holding = held.filter((each) => !each.key.startsWith(LOCAL));
    const done =
      drafts.size > 0 || chips.size > 0 || holding.length > 0 || lost.size > 0
        ? store.set(
            DRAFTS_KEY,
            JSON.stringify({
              drafts: Object.fromEntries(drafts),
              ...(chips.size > 0 ? { chips: Object.fromEntries(chips) } : {}),
              // How many files went with them, never the files: those aren't kept.
              held: holding.map((each) =>
                each.files > 0 ? [each.key, each.text, each.files] : [each.key, each.text],
              ),
              returned: [...returned],
              ...(lost.size > 0 ? { lost: [...lost] } : {}),
            }),
          )
        : store.delete(DRAFTS_KEY);
    const landed = (stored: boolean) => {
      writing = false;
      for (const settle of settling) settle(stored);
      if (again) flush();
    };
    // A draft that can't be kept still lives while the app runs.
    void done.then(
      () => landed(true),
      () => landed(false),
    );
  };

  const put = (key: string, text: string) => {
    if (key.startsWith(LOCAL)) {
      local.delete(key);
      if (text !== "") local.set(key, text);
      return;
    }
    drafts.delete(key);
    if (text === "") {
      returned.delete(key);
      return;
    }
    drafts.set(key, text);
    while (drafts.size > MAX_DRAFTS) {
      const oldest = drafts.keys().next().value!;
      drafts.delete(oldest);
      returned.delete(oldest);
    }
  };

  const get = (key: string) => (key.startsWith(LOCAL) ? local : drafts).get(key) ?? "";
  /** A draft's chip, at most `MAX_DRAFTS` of them, the oldest giving way. */
  const putChip = (key: string, chip: MenuRow | null) => {
    if (!read) earlyChips.add(key);
    chips.delete(key);
    if (chip === null) return;
    const { kind, name, description, insert } = chip;
    chips.set(key, { kind, name, description, insert });
    while (chips.size > MAX_DRAFTS) chips.delete(chips.keys().next().value!);
  };
  /** At most `MAX_DRAFTS` of them, the oldest giving way. */
  const loseFiles = (key: string) => {
    lost.delete(key);
    lost.add(key);
    while (lost.size > MAX_DRAFTS) lost.delete(lost.values().next().value!);
  };
  /** A change made here, which wins over what an earlier launch kept. */
  const assign = (key: string, text: string) => {
    if (!read) early.set(key, text);
    put(key, text);
  };

  const ready = store
    .get(DRAFTS_KEY)
    .catch(() => null)
    .then((value) => {
      const kept = parse(forgotten ? null : value);
      for (const [key, text] of kept.drafts) put(key, text);
      for (const key of kept.returned) if (drafts.has(key)) returned.add(key);
      for (const key of kept.lost) loseFiles(key);
      for (const [key, chip] of kept.chips) if (!earlyChips.has(key)) chips.set(key, chip);
      earlyChips.clear();
      // A draft emptied before this read ends its line about lost files, as it does after.
      for (const [key, text] of early) {
        put(key, text);
        if (text === "") lost.delete(key);
      }
      // Sent before iOS ended the app and not known to have gone: back ahead of the draft, in
      // the order they were sent, and their files said to be gone.
      const back = new Map<string, string[]>();
      // Each one, the same words sent twice included: equal words aren't the same send.
      for (const [key, text, files] of kept.held) {
        if (files > 0) loseFiles(key);
        if (text !== "") back.set(key, [...(back.get(key) ?? []), text]);
      }
      for (const [key, texts] of back) {
        const now = get(key);
        put(key, [...texts, ...(now.trim() ? [now] : [])].join("\n"));
        returned.add(key);
      }
      early.clear();
      read = true;
      if (again || kept.held.length > 0) void write();
      notify();
    });

  /** Who the gateway is, and what became of each send. */
  const follow = () => {
    const { connection, transcripts, creations } = state!.get();
    for (const transcript of Object.values(transcripts))
      if (transcript && !loadedFrom.has(transcript.items))
        loadedFrom.set(transcript.items, connection.gatewayId);
    if (connection.gatewayId !== null)
      confirmed = { target: connection.target, gatewayId: connection.gatewayId };
    let changed = false;
    // Drafts of a connection that has since named its gateway go to that gateway; those of a
    // connection since replaced go with it.
    const mine = `${LOCAL}${connection.target}|`;
    for (const [key, text] of [...local]) {
      if (key.startsWith(mine) && connection.gatewayId === null) continue;
      local.delete(key);
      changed = true;
      if (!key.startsWith(mine)) continue;
      const named = draftKey(connection, taskOf(key));
      const now = get(named);
      assign(named, now.trim() ? `${now}\n${text}` : text);
    }
    for (const each of held) {
      if (!each.key.startsWith(mine) || connection.gatewayId === null) continue;
      each.key = draftKey(connection, taskOf(each.key));
      changed = true;
    }
    const before = held.length;
    let moved = false;
    held = held.filter((each) => {
      if (each.id === null && each.bot !== null) {
        // A new task's first message: the creation core made of it, by core's own match.
        each.id =
          creations.find(
            (c) => c.botId === each.bot && c.text === each.text.trim() && c.label === null,
          )?.id ?? null;
      }
      if (each.id === null) return true;
      const creation = creations.find((c) => c.id === each.id);
      each.recorded = !!creation;
      if (each.task === null) {
        if (creation && creation.status !== "created") return true;
        // Created: its first message, under the creation's id, is in the new task's outbox.
        each.task =
          creation?.key ??
          Object.keys(transcripts).find((key) =>
            transcripts[key]!.outbox.some((m) => m.id === each.id),
          ) ??
          null;
        if (each.task === null) return false;
        each.key = `${gatewayOf(each.key)}|${each.task}`;
        moved = true;
      }
      const transcript = transcripts[each.task];
      const message = transcript?.outbox.find((m) => m.id === each.id);
      if (message) return !["sent", "unconfirmed", "cancelled"].includes(message.status);
      // Gone from the outbox: history holds it, or it was taken away here, but only where that
      // task's history is loaded from the gateway the words were written for.
      return !(
        transcript?.status === "ready" && loadedFrom.get(transcript.items) === gatewayOf(each.key)
      );
    });
    if (changed || moved || held.length !== before) void write();
    if (changed) notify();
  };

  if (state) {
    state.subscribe(follow);
    follow();
  }

  return {
    get,
    set: (key, text) => {
      if (get(key) === text && read) return;
      // Emptied: the line about files that weren't kept goes with the words it was about.
      if (text === "") {
        lost.delete(key);
        clears += 1;
      }
      assign(key, text);
      if (!key.startsWith(LOCAL)) void write();
      notify();
    },
    chip: (key) => chips.get(key) ?? null,
    setChip: (key, chip) => {
      if (key.startsWith(LOCAL) || (chip === null && !chips.has(key))) return;
      putChip(key, chip);
      void write();
      notify();
    },
    place: (connection, task) => {
      const shown =
        connection.gatewayId ??
        (confirmed?.target === connection.target ? confirmed.gatewayId : null);
      return { key: draftKey({ gatewayId: shown, target: connection.target }, task) };
    },
    returned: (key) => returned.has(key),
    pressed: (id) => held.find((each) => each.id === id)?.pressed ?? null,
    lostFiles: (key) => lost.has(key),
    hold: (key, text, bot, files = 0, pressed) => {
      const each: Holding = {
        key,
        text,
        bot: bot ?? null,
        id: null,
        task: null,
        recorded: false,
        files,
        ended: false,
        pressed: pressed ?? null,
      };
      held.push(each);
      const lostAt = lost.delete(key) ? clears : null;
      // The draft goes in the same store change, its chip and how many files went too: no write
      // keeps the words twice, or the words without their files.
      assign(key, "");
      putChip(key, null);
      void write();
      notify();
      return {
        sent: (task, id) => {
          each.task = task;
          each.id = id;
        },
        release: () => {
          if (lostAt === clears && held.includes(each)) loseFiles(key);
          held = held.filter((other) => other !== each);
          void write();
        },
        tracked: () => (each.recorded && held.includes(each)) || each.ended,
      };
    },
    drop: (key) => {
      clears += 1;
      assign(key, "");
      putChip(key, null);
      lost.delete(key);
      held = held.filter((each) => {
        if (each.key === key) each.ended = true;
        return each.key !== key;
      });
      notify();
      return write().then((stored) => {
        if (!stored) throw new Error("The draft could not be removed from this iPhone.");
      });
    },
    forget: () => {
      forgotten = true;
      clears += 1;
      confirmed = null;
      drafts.clear();
      local.clear();
      returned.clear();
      lost.clear();
      early.clear();
      chips.clear();
      earlyChips.clear();
      for (const each of held) each.ended = true;
      held = [];
      notify();
      return write().then((stored) => {
        if (!stored) throw new Error("The drafts could not be deleted from this iPhone.");
      });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    ready,
  };
}
