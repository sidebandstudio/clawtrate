// The words of messages for the engine a computer had before, once another one answers there
// (#5762): their chats are gone with it, so no box shows them any more. The notice that says so
// offers them for copying, one message at a time, also after a restart, until the person copies them
// or dismisses it. They are never sent from here.
import type { ClawtrateState } from "@clawtrate/core";
import { useEffect, useReducer, useState, type ReactNode } from "react";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { copyText } from "./clipboard.ts";
import { readDraftChips } from "./draft-chips.ts";
import { keptWhy, onWhy, whyKeys } from "./draft-why.ts";
import { hereOf } from "./format.ts";
import { dropDrafts, keptDraft, ofEngine, storage } from "./kept-drafts.ts";
import { onKeptSends, sendsOf } from "./kept-sends.ts";
import { quotesKeptWith } from "./quotes.ts";
import { RailNoticeLine } from "./RailActions.tsx";
import { MACHINES_WORDS } from "./setup/machine-words.ts";
import { ownWords } from "./WaitingSends.tsx";

/** An engine that another one took the place of, and the computer it was on. */
type Gone = { was: string; name: string };
/** One message's words, by its key among the drafts. */
type Words = { key: string; text: string };

/** What is kept of the messages for the engine `was`; `going`: one of them has no end here yet. */
function wordsFor(was: string): { words: Words[]; going: boolean } {
  const its = ofEngine(was);
  const { sends, going } = sendsOf(its);
  // One that came back is a draft by now, with why.
  const back = whyKeys().filter((key) => its(key) && keptWhy(key));
  const words = [
    ...back.map((key) => ({
      key,
      text: ownWords({
        ...{ text: keptDraft(key), chips: [...readDraftChips(key)], quotes: quotesKeptWith(key) },
      }),
    })),
    ...sends.map(({ key, send }) => ({ key, text: ownWords(send) })),
  ];
  return { words: words.filter(({ text }) => text !== ""), going };
}

const START = "clawtrate.old-engine.";
/** Those with words still to copy, as this app kept them. */
function goneBefore(): Gone[] {
  try {
    const store = storage();
    const names = Array.from({ length: store.length }, (_, at) => store.key(at) ?? "");
    return names
      .filter((name) => name.startsWith(START))
      .flatMap((at) => {
        const was = at.slice(START.length);
        const name = store.getItem(at);
        if (name !== null && wordsFor(was).words.length > 0) return [{ was, name }];
        store.removeItem(at);
        return [];
      });
  } catch {
    // Storage may be unavailable: then none is kept there.
    return [];
  }
}

/** Whether this app still knows that engine: its chats are there, and take their words back. */
const known = ({ connection, botHomes }: ClawtrateState, engineId: string) =>
  connection.gatewayId === engineId || botHomes?.some(({ gatewayId }) => gatewayId === engineId);

/**
 * The notice, for where it stands in the shell. `says`: it says of `newEngine` too, or may in a
 * moment, so nothing else does. `announce`: says it once, as it comes.
 */
export function useOldEngineWords(announce: (text: string) => void): {
  notice: ReactNode;
  says: boolean;
} {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { newEngine } = state;
  const [gone, setGone] = useState(goneBefore);
  const was =
    newEngine?.was !== undefined && !known(state, newEngine.was) ? newEngine.was : undefined;
  const now = was === undefined ? null : wordsFor(was);
  const has = now !== null && !now.going && now.words.length > 0;
  const [, look] = useReducer((times: number) => times + 1, 0);
  const watches = was !== undefined || gone.length > 0;
  useEffect(() => {
    if (!watches) return;
    const ends = [onKeptSends(look), onWhy(look)];
    const heard = ({ key }: { key: string | null }) => {
      if (key === null || key.startsWith("clawtrate.draft-why.")) look();
    };
    globalThis.addEventListener?.("storage", heard);
    return () => {
      globalThis.removeEventListener?.("storage", heard);
      ends.forEach((end) => end());
    };
  }, [watches]);
  useEffect(() => {
    if (!has || newEngine === undefined || was === undefined) return;
    try {
      storage().setItem(START + was, newEngine.name);
    } catch {
      // Storage may be full or unavailable; it is still said in this window.
    }
    setGone((all) => [...all.filter((each) => each.was !== was), { was, name: newEngine.name }]);
    void bridge.send({ type: "dismissNewEngine", id: newEngine.id });
    // Once each, by its id: a name read again says nothing new.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [has, newEngine?.id]);

  const shown = gone
    .filter((each) => !known(state, each.was))
    .flatMap((each) => wordsFor(each.was).words.map((words) => ({ ...each, ...words })))[0];
  const line = shown && MACHINES_WORDS.newEngine(hereOf(state.connection), shown.name);
  const saying = shown?.was;
  useEffect(() => {
    if (saying !== undefined) announce(`${line} ${MACHINES_WORDS.notHere}`);
    // Once for each engine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saying]);
  const says = has || now?.going === true;
  if (shown === undefined) return { notice: null, says };
  const end = () => {
    dropDrafts((key) => key === shown.key);
    look();
  };
  const notice = (
    <RailNoticeLine
      notice={{
        text: "",
        shown: (
          <>
            {line}
            <span className="old-words-line">{MACHINES_WORDS.notHere}</span>
            <span className="old-words" dir="auto">
              {shown.text}
            </span>
          </>
        ),
        tone: "info",
        stays: true,
        action: {
          label: "Copy",
          keeps: true,
          onSelect: async () => {
            const copied = (await copyText(shown.text)) === "copied";
            announce(copied ? "Copied message" : "Couldn't copy.");
            if (copied) end();
          },
        },
      }}
      dismiss={end}
    />
  );
  return { notice, says };
}
