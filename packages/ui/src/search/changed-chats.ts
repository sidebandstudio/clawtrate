import type {
  ArchivedTask,
  Bot,
  ClawtrateBridge,
  HelloStamp,
  MessageSearch,
  Task,
  Transcript,
  TranscriptItem,
} from "@clawtrate/core";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { findNamed } from "./match.ts";
import { PAUSE_MS, withDeadline, SEARCH_PARTS, type MessagesState } from "./rules.ts";

// Live pieces belong to runs. Only a whole message lands in the transcript's items.
const whole = ({ role }: TranscriptItem) => role === "user" || role === "assistant";

/** Whether a chat has a message its older items lack. Any above the first of those is history. */
function gained({ items }: Transcript, before: Transcript) {
  const held = new Set(before.items.map((item) => item.id));
  const from = items.findIndex((item) => held.has(item.id));
  return items.slice(Math.max(0, from)).some((item) => whole(item) && !held.has(item.id));
}

export function useNewMessages(
  transcripts: Record<string, Transcript>,
  query: string,
  connection: string | number,
  refresh: () => Promise<void> | undefined,
) {
  const previous = useRef(transcripts);
  const since = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const current = useEffectEvent(() => transcripts);
  useEffect(() => {
    previous.current = current();
    since.current = Date.now();
    return () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [query, connection]);
  // Compare the latest snapshots once per batch, even if live text changes every frame.
  const check = useEffectEvent(() => {
    const before = previous.current;
    previous.current = transcripts;
    for (const [key, chat] of Object.entries(transcripts)) {
      const old = before[key];
      if (chat.status !== "ready" || chat.items === old?.items) continue;
      if (
        old?.status === "ready"
          ? gained(chat, old)
          : chat.items.some((item) => whole(item) && (item.timestamp ?? 0) > since.current)
      )
        return refresh();
    }
  });
  useEffect(() => {
    function schedule() {
      if (!query || timer.current !== undefined || previous.current === current()) return;
      const id = setTimeout(async () => {
        await check();
        if (timer.current !== id) return;
        timer.current = undefined;
        schedule();
      }, PAUSE_MS);
      timer.current = id;
    }
    schedule();
  }, [transcripts, query]);
}

type Check = { hint: string; retry?: () => void; previous?: ArchivedTask };
type Findings = Map<string, ArchivedTask | null | Check>;
type Cursor = { archivedAt: number; key: string };
type Current = { chat: Pick<Task, "botId" | "title">; pending: boolean };

/** Preserve the pages, cursor and order of every other result. A missing task
 * is actionable again only after the engine confirms that exact archived task. */
function checkedResults(raw: MessagesState, checked: Findings, query: string): MessagesState {
  if (raw.status !== "done" || checked.size === 0) return raw;
  const filter = (part: MessageSearch): MessageSearch => ({
    ...part,
    hits: part.hits.flatMap((hit) => {
      const finding = checked.get(hit.sessionKey);
      const chat = finding && "hint" in finding ? finding.previous : finding;
      if (finding && "hint" in finding && !chat && !hit.settled) return [];
      if (chat === undefined) return [hit];
      if (!chat || chat.botId !== hit.botId) return [];
      return [{ ...hit, settled: true as const }];
    }),
  });
  const settled = (raw.reply.settled ?? []).filter((chat) => {
    const item = checked.get(chat.key);
    return item === undefined || (item && "hint" in item && !item.previous);
  });
  for (const item of checked.values()) {
    const chat = item && "hint" in item ? item.previous : item;
    if (chat && findNamed(chat.title, query)) settled.push(chat);
  }
  return {
    ...raw,
    reply: { ...filter(raw.reply), settled },
    ...(raw.older && { older: { ...raw.older, replies: raw.older.replies.map(filter) } }),
    each: raw.each && {
      bots: raw.each.bots.map((bot) => ({
        ...bot,
        ...(bot.reply && { reply: filter(bot.reply) }),
        ...(bot.added && { added: filter(bot.added) }),
      })),
    },
  };
}

export function useChangedChats(
  raw: MessagesState,
  query: string,
  connectionKey: string,
  active: ReadonlyMap<string, Task>,
  bots: ReadonlyMap<string, Bot>,
  bridge: ClawtrateBridge,
  stamp: HelloStamp | null,
) {
  const previous = useRef({ query, connectionKey, active, bots });
  const watches = useRef(new Map<string, Current>());
  // A read started before the count fell can still deliver an older archived result.
  const changedArchives = useRef(new Set<string>());
  const [checked, setChecked] = useState<Findings>(new Map());
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { query, connectionKey, active, bots };
    const watched = watches.current;
    if (!stamp || !query || last.query !== query || last.connectionKey !== connectionKey) {
      changedArchives.current.clear();
      if (watched.size) {
        watched.clear();
        setChecked(new Map());
      }
      return;
    }
    const reset = new Set<string>();
    const check = (key: string, chat: Current["chat"]) => {
      watched.set(key, { chat, pending: false });
      reset.add(key);
    };
    const departed = new Map<string, number>();
    if (last.active !== active) {
      for (const key of watched.keys())
        if (active.has(key)) {
          watched.delete(key);
          reset.add(key);
        }
      for (const [key, task] of last.active)
        if (!active.has(key)) {
          check(key, task);
          departed.set(task.botId, (departed.get(task.botId) ?? 0) + 1);
        }
    }
    if (last.bots !== bots || departed.size) {
      const changed = new Set<string>();
      for (const [id, bot] of last.bots) {
        const now = bots.get(id);
        // A single update can settle one chat and delete another.
        const before = bot.archivedTasks ?? 0;
        if (!now || (before > 0 && before + (departed.get(id) ?? 0) > (now.archivedTasks ?? 0))) {
          changedArchives.current.add(id);
          changed.add(id);
        }
      }
      // A result matched only by title may have come from our own Settled check.
      for (const [key, item] of watched) if (changed.has(item.chat.botId)) check(key, item.chat);
    }
    const matches = new Set<string>();
    if (raw.status === "done") {
      // A delayed page can be the first time we see a result from a lost chat.
      const note = (key: string, botId: string, title: string) => {
        if (active.has(key)) return;
        matches.add(key);
        if (!watched.has(key) && (!bots.has(botId) || changedArchives.current.has(botId)))
          check(key, { botId, title });
      };
      const read = (page: MessageSearch) => {
        for (const hit of page.hits)
          note(hit.sessionKey, hit.botId, page.titles[hit.sessionKey] ?? "");
        for (const task of page.settled ?? []) note(task.key, task.botId, task.title);
      };
      read(raw.reply);
      raw.older?.replies.forEach(read);
      raw.each?.bots.forEach((bot) => {
        if (bot.reply) read(bot.reply);
      });
    }
    const byBot = new Map<string, Map<string, Current>>();
    for (const [key, item] of watched) {
      const { botId, title } = item.chat;
      if (item.pending || (!matches.has(key) && !findNamed(title, query))) continue;
      item.pending = true;
      reset.add(key);
      if (!bots.has(botId)) continue;
      let batch = byBot.get(botId);
      if (!batch) {
        batch = new Map();
        byBot.set(botId, batch);
      }
      batch.set(key, item);
    }
    if (reset.size) {
      const entries = [...reset].map((key) => [key, watched.get(key)] as const);
      setChecked((old) => {
        const next = new Map(old);
        for (const [key, item] of entries) {
          if (!item?.pending) next.delete(key);
          else if (!bots.has(item.chat.botId)) next.set(key, null);
          else {
            const prior = old.get(key);
            const previous = prior && "hint" in prior ? prior.previous : prior;
            next.set(key, { hint: "Checking…", ...(previous && { previous }) });
          }
        }
        return next;
      });
    }
    for (const [botId, batch] of byBot) {
      const current = () => [...batch].filter(([key, token]) => watched.get(key) === token);
      let after: Cursor | undefined;
      const examine = async () => {
        let failed = false;
        for (let page = 0; page < SEARCH_PARTS; page += 1) {
          if (!current().length) return;
          const reply = await withDeadline(
            bridge.invoke({ type: "listArchived", botId, stamp, ...(after && { after }) }),
          ).catch(() => null);
          if (!reply) {
            failed = true;
            break;
          }
          const found = new Map(
            reply.tasks.filter((task) => task.botId === botId).map((task) => [task.key, task]),
          );
          const finished: Findings = new Map();
          for (const [key] of current()) {
            const task = found.get(key);
            if (!task && reply.more) continue;
            finished.set(key, task && !task.cantChange ? task : null);
            batch.delete(key);
          }
          if (finished.size) setChecked((old) => new Map([...old, ...finished]));
          if (!current().length) return;
          const tail = reply.tasks.at(-1);
          if (!tail || tail.archivedAt === null || tail.key === after?.key) {
            failed = true;
            break;
          }
          after = { archivedAt: tail.archivedAt, key: tail.key };
        }
        // A failed or partial read says nothing about whether the chat still exists.
        const mark = (hint: string, retry?: () => void) => {
          const left = current();
          if (!left.length) return;
          setChecked((old) => {
            const next = new Map(old);
            for (const [key] of left) {
              const prior = old.get(key);
              if (prior && "hint" in prior)
                next.set(key, {
                  hint,
                  ...(retry && { retry }),
                  ...(prior.previous && { previous: prior.previous }),
                });
            }
            return next;
          });
        };
        let resumed = false;
        mark(failed ? "Try again" : "Keep checking", () => {
          if (resumed) return;
          resumed = true;
          mark("Checking…");
          void examine();
        });
      };
      void examine();
    }
  }, [active, bots, bridge, connectionKey, query, raw, stamp]);
  useLayoutEffect(
    () => () => {
      watches.current.clear();
      changedArchives.current.clear();
    },
    [],
  );
  return useMemo(() => {
    const messages = checkedResults(raw, checked, query);
    const checks = new Map<string, Check>();
    for (const [key, item] of checked) if (item && "hint" in item) checks.set(key, item);
    return { messages, checks };
  }, [raw, checked, query]);
}
