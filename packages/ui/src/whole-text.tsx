// A message whose words the conversation holds only the start of (#1257): history keeps a
// message's text to `MAX_TEXT_BLOCK_CHARS`, so a longer one is cut there (`textBlockCut`). Where
// one is drawn, it says so and offers the rest: "Show all" reads the item whole from the gateway
// its history came from (`readHistoryItem`), and Copy and the thread read it first too. What is
// read is kept here, outside the state, for the open conversation only, at most
// `MAX_WHOLE_ITEMS` items, and let go with the conversation.

import { MAX_HISTORY_READ_CHARS, type TranscriptItem } from "@clawtrate/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useBridge } from "./bridge.tsx";
import { Markdown } from "./Markdown.tsx";

/** The words beside a message shown only in part. */
export const CUT_WORDS = {
  notice: "Only the start of this message is shown.",
  showAll: "Show all",
  /** After it, the reason in Clawtrate's words: core's, or the gateway's own answer as said. */
  readFailed: "Couldn't read the rest:",
  copyFailed: "Couldn't copy:",
  gone: "The gateway no longer has this message.",
  live: "Only the start shows until the reply ends.",
} as const;

/** Items read whole a conversation keeps at once; reading one more lets the oldest go. */
export const MAX_WHOLE_ITEMS = 8;

/** A message drawn in part: the history item it is in, and its bubble's row, if it has one. */
export type CutRef = { itemId: string; messageId?: string | undefined };

type WholeRead =
  | { status: "reading" }
  | { status: "read"; item: TranscriptItem }
  | { status: "failed"; reason: string };

export type WholeReads = {
  get(itemId: string): WholeRead | undefined;
  /** The item whole: the one already read, or read now. Rejects with the reason, in words. */
  read(itemId: string): Promise<TranscriptItem>;
  /** Called before a read text is drawn: the reader's place stays where it is. */
  holdPlace(): void;
  /** Show all was pressed on this item: its text takes focus once drawn whole, as the button goes. */
  focusWhenRead(itemId: string): void;
  /** Whether this item's text is to take focus now; asked once. */
  takeFocus(itemId: string): boolean;
};

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Only what a message's words need of an item read whole: its text blocks. */
const textsOnly = (item: TranscriptItem): TranscriptItem => ({
  ...item,
  blocks: item.blocks.filter((block) => block.kind === "text"),
});

/**
 * The open conversation's whole reads. Each is the person's: asked when they press Show all, Copy
 * or open a thread, once, never again by itself. A reply that comes after the conversation was
 * left is dropped.
 */
export function useWholeReads(taskKey: string, holdPlace: () => void): WholeReads {
  const bridge = useBridge();
  const [reads, setReads] = useState<ReadonlyMap<string, WholeRead>>(() => new Map());
  const asking = useRef(new Map<string, Promise<TranscriptItem>>());
  // Mounted with its conversation (`TranscriptView` is per task): what it read goes with it.
  const focusNext = useRef<string | null>(null);
  const set = useCallback((itemId: string, read: WholeRead) => {
    setReads((all) => {
      const next = new Map(all);
      next.delete(itemId);
      next.set(itemId, read);
      // The oldest read whole goes first; one being read stays.
      for (const [id, each] of next) {
        if ([...next.values()].filter((r) => r.status === "read").length <= MAX_WHOLE_ITEMS) break;
        if (each.status === "read") next.delete(id);
      }
      return next;
    });
  }, []);
  const read = useCallback(
    (itemId: string): Promise<TranscriptItem> => {
      const held = reads.get(itemId);
      if (held?.status === "read") return Promise.resolve(held.item);
      const inFlight = asking.current.get(itemId);
      if (inFlight) return inFlight;
      const key = taskKey;
      const mine = asking.current;
      set(itemId, { status: "reading" });
      const promise = bridge
        .invoke({ type: "readHistoryItem", key, itemId })
        .then(
          (item) => {
            if (!item) throw new Error(CUT_WORDS.gone);
            return textsOnly(item);
          },
          (error: unknown) => {
            throw new Error(reasonOf(error));
          },
        )
        .then(
          (item) => {
            set(itemId, { status: "read", item });
            return item;
          },
          (error: unknown) => {
            set(itemId, { status: "failed", reason: reasonOf(error) });
            throw error;
          },
        )
        .finally(() => mine.delete(itemId));
      mine.set(itemId, promise);
      return promise;
    },
    [bridge, reads, set, taskKey],
  );
  return useMemo(
    () => ({
      get: (itemId: string) => reads.get(itemId),
      read,
      holdPlace,
      focusWhenRead: (itemId: string) => {
        focusNext.current = itemId;
      },
      takeFocus: (itemId: string) => {
        if (focusNext.current !== itemId) return false;
        focusNext.current = null;
        return true;
      },
    }),
    [reads, read, holdPlace],
  );
}

/**
 * A message's whole words in an item read whole: for a person's message all its text; for a
 * bot's bubble the block of its row that the shown text begins. Null when the item no longer
 * holds it.
 */
export function wholeTextOf(
  whole: TranscriptItem,
  shown: { role: "user" | "assistant"; text: string; messageId?: string | undefined },
): string | null {
  const texts = whole.blocks.flatMap((block) => (block.kind === "text" ? [block] : []));
  if (shown.role === "user") {
    const text = texts
      .map((block) => block.text)
      .filter((each) => each.trim())
      .join("\n\n");
    return text.startsWith(shown.text.trimEnd()) ? text : null;
  }
  const found = texts.find(
    (block) =>
      (shown.messageId === undefined || block.messageId === shown.messageId) &&
      block.text.startsWith(shown.text),
  );
  return found?.text ?? null;
}

/**
 * What Copy takes of a message: its text, or for one drawn in part its whole text, read first.
 * Rejects with the reason, in words, when it can't be read: nothing shortened is copied instead.
 */
export async function wholeMessageText(
  message: { role: "user" | "assistant"; text: string; cut?: CutRef | undefined },
  reads: Pick<WholeReads, "read"> | null,
): Promise<string> {
  const cut = message.cut;
  if (!cut) return message.text;
  if (!reads) throw new Error(CUT_WORDS.gone);
  const whole = wholeTextOf(await reads.read(cut.itemId), { ...message, messageId: cut.messageId });
  if (whole === null) throw new Error(CUT_WORDS.gone);
  return whole;
}

/** Whether a text read whole is still only its start: the gateway sends at most 500,000. */
const stillCut = (text: string) => text.length >= MAX_HISTORY_READ_CHARS;

const WholeReadsContext = createContext<WholeReads | null>(null);

export function WholeReadsProvider({
  reads,
  children,
}: {
  reads: WholeReads;
  children: ReactNode;
}) {
  return <WholeReadsContext.Provider value={reads}>{children}</WholeReadsContext.Provider>;
}

export const useWholeReadsContext = () => useContext(WholeReadsContext);

/** What a message drawn in part shows now: its whole text once read, and whether it is still cut. */
function useShown(
  text: string,
  role: "user" | "assistant",
  cut: CutRef | undefined,
): { text: string; state: WholeRead | undefined; whole: boolean; reads: WholeReads | null } {
  const reads = useWholeReadsContext();
  const state = cut ? reads?.get(cut.itemId) : undefined;
  const read =
    state?.status === "read" && cut
      ? wholeTextOf(state.item, { role, text, messageId: cut.messageId })
      : null;
  return { text: read ?? text, state, whole: read !== null && !stillCut(read), reads };
}

/**
 * A message's words in its bubble: whole once read. A message drawn in part is in a block that
 * takes focus from its notice when Show all replaces it, so focus is never lost.
 */
export function CutMarkdown({
  text,
  cut,
  role = "assistant",
}: {
  text: string;
  cut: CutRef | undefined;
  role?: "user" | "assistant";
}) {
  const shown = useShown(text, role, cut);
  const box = useRef<HTMLDivElement>(null);
  const reads = shown.reads;
  const itemId = cut?.itemId;
  useEffect(() => {
    if (itemId && shown.whole && reads?.takeFocus(itemId))
      box.current?.focus({ preventScroll: true });
  }, [itemId, shown.whole, reads]);
  if (!cut) return <Markdown text={text} />;
  return (
    <div className="cut-text" tabIndex={-1} ref={box} data-testid="cut-text">
      <Markdown text={shown.text} />
    </div>
  );
}

/**
 * Under a message drawn in part: "Only the start of this message is shown." with Show all, and
 * why a read failed, if one did. Gone once the whole text shows.
 */
export function CutNotice({
  text,
  cut,
  role = "assistant",
}: {
  text: string;
  cut: CutRef | undefined;
  role?: "user" | "assistant";
}) {
  const shown = useShown(text, role, cut);
  const reads = shown.reads;
  if (!cut || !reads || shown.whole) return null;
  const { state } = shown;
  const reading = state?.status === "reading";
  const read = state?.status === "read";
  const reason =
    state?.status === "failed" ? state.reason : read && shown.text === text ? CUT_WORDS.gone : null;
  return (
    <p className="msg-caption cut-notice" data-testid="cut-notice">
      <span>{CUT_WORDS.notice}</span>
      {reason && (
        <span role="status" data-testid="cut-failed">
          {CUT_WORDS.readFailed} {reason}
        </span>
      )}
      {!read && (
        <button
          type="button"
          className="link-button"
          data-testid="show-all"
          disabled={reading}
          aria-busy={reading || undefined}
          onClick={() => {
            // The whole text is drawn below where the reader is: their place stays, and focus
            // goes to the message as the button goes.
            reads.holdPlace();
            reads.focusWhenRead(cut.itemId);
            void reads.read(cut.itemId).catch(() => {});
          }}
        >
          {CUT_WORDS.showAll}
        </button>
      )}
    </p>
  );
}

/** A live reply past what is kept of it while it is written. */
export function LiveCutNotice() {
  return (
    <p className="msg-caption cut-notice" data-testid="cut-notice">
      <span>{CUT_WORDS.live}</span>
    </p>
  );
}
