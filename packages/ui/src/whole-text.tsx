// A message whose words the conversation holds only the start of (#1257): history keeps a
// message's text to `MAX_TEXT_BLOCK_CHARS`, so a longer one is cut there (`textBlockCut`). Where
// one is drawn, it says so and offers the rest: "Show all" reads the item whole from the gateway
// its history came from (`readHistoryItem`), and Copy and the thread read it first too. What is
// read is kept here, outside the state, for the open conversation only, at most
// `MAX_WHOLE_ITEMS` items, and let go with the conversation.

import { GATEWAY_CUT_NOTE, OVERSIZED_PLACEHOLDER, type TranscriptItem } from "@clawtrate/core";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useBridge } from "./bridge.tsx";
import { Markdown } from "./Markdown.tsx";
import { cutOf, type CutRef } from "./message-words.ts";

// A message's cut mark lives in `message-words.ts`, beside the message a Copy takes.
export { cutOf, type CutRef };

/** The words beside a message shown only in part. */
export const CUT_WORDS = {
  notice: "Only the start of this message is shown.",
  showAll: "Show all",
  /** After it, the reason in Clawtrate's words: core's, or the gateway's own answer as said. */
  readFailed: "Couldn't read the rest:",
  copyFailed: "Couldn't copy:",
  gone: "The gateway no longer has this message.",
  /** A whole read the gateway cut too: past what any read gives, or a row it leaves out. */
  gatewayCut: "The gateway sends only the start of this message.",
  /** A read whose answer came after the conversation changed. */
  changed: "This conversation changed before the gateway answered. Try again.",
  live: "Only the start shows until the reply ends.",
} as const;

/** Items a conversation keeps read whole, or failed, at once; one more lets the oldest go. */
export const MAX_WHOLE_ITEMS = 8;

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
  subscribe(listener: () => void): () => void;
  version(): number;
};

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Only what a message's words need of an item read whole: its text blocks. */
const textsOnly = (item: TranscriptItem): TranscriptItem => ({
  ...item,
  blocks: item.blocks.filter((block) => block.kind === "text"),
});

/**
 * The open conversation's whole reads, for one opening of it (`source`: the task and the session its
 * history shows). Each read is the person's: asked when they press Show all, Copy or open a thread,
 * once, never again by itself. An answer that comes after the source changed, or after the
 * conversation was left, is dropped and rejects, so an old Copy writes nothing.
 */
export class WholeTextReads implements WholeReads {
  private entries = new Map<string, WholeRead>();
  private asking = new Map<string, Promise<TranscriptItem>>();
  private listeners = new Set<() => void>();
  private focusNext: string | null = null;
  private changes = 0;
  private closed = false;

  private readonly ask: (itemId: string) => Promise<TranscriptItem | null>;
  private source: string;
  readonly holdPlace: () => void;

  constructor(
    ask: (itemId: string) => Promise<TranscriptItem | null>,
    source: string,
    holdPlace: () => void = () => {},
  ) {
    this.ask = ask;
    this.source = source;
    this.holdPlace = holdPlace;
  }

  /** The opening now shown: reads of another one are let go. */
  setSource(source: string): void {
    if (source === this.source) return;
    this.source = source;
    this.entries = new Map();
    this.asking = new Map();
    this.changed();
  }

  /** The conversation was left: nothing read before is given. */
  close(): void {
    this.closed = true;
    this.entries = new Map();
    this.asking = new Map();
  }

  get(itemId: string): WholeRead | undefined {
    return this.entries.get(itemId);
  }

  read(itemId: string): Promise<TranscriptItem> {
    const held = this.entries.get(itemId);
    if (held?.status === "read") return Promise.resolve(held.item);
    const inFlight = this.asking.get(itemId);
    if (inFlight) return inFlight;
    const source = this.source;
    const asking = this.asking;
    const current = () => !this.closed && this.source === source;
    this.set(itemId, { status: "reading" });
    const promise = this.ask(itemId)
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
          if (!current()) throw new Error(CUT_WORDS.changed);
          this.set(itemId, { status: "read", item });
          return item;
        },
        (error: unknown) => {
          if (!current()) throw new Error(CUT_WORDS.changed);
          this.set(itemId, { status: "failed", reason: reasonOf(error) });
          throw error;
        },
      )
      .finally(() => asking.delete(itemId));
    asking.set(itemId, promise);
    return promise;
  }

  focusWhenRead(itemId: string): void {
    this.focusNext = itemId;
  }

  takeFocus(itemId: string): boolean {
    if (this.focusNext !== itemId) return false;
    this.focusNext = null;
    return true;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  version = (): number => this.changes;

  private set(itemId: string, read: WholeRead): void {
    this.entries.delete(itemId);
    this.entries.set(itemId, read);
    // The oldest read whole or failed goes first; one being read stays.
    let settled = [...this.entries.values()].filter((each) => each.status !== "reading").length;
    for (const [id, each] of this.entries) {
      if (settled <= MAX_WHOLE_ITEMS) break;
      if (each.status === "reading") continue;
      this.entries.delete(id);
      settled -= 1;
    }
    this.changed();
  }

  private changed(): void {
    this.changes += 1;
    for (const listener of this.listeners) listener();
  }
}

/** The open conversation's whole reads, for its task and the session its history shows. */
export function useWholeReads(
  taskKey: string,
  session: string | null | undefined,
  holdPlace: () => void,
): WholeReads {
  const bridge = useBridge();
  const source = `${taskKey}\u0000${session ?? ""}`;
  const [reads] = useState(
    () =>
      new WholeTextReads(
        (itemId) => bridge.invoke({ type: "readHistoryItem", key: taskKey, itemId }),
        source,
        holdPlace,
      ),
  );
  useEffect(() => reads.setSource(source), [reads, source]);
  useEffect(() => () => reads.close(), [reads]);
  return reads;
}

/** A text as shown, without the note the gateway put after a text it cut, when it is there. */
const withoutNote = (text: string, clipped: boolean | undefined) =>
  clipped && text.endsWith(GATEWAY_CUT_NOTE) ? text.slice(0, -GATEWAY_CUT_NOTE.length) : text;

/** Text blocks joined as a message shows them: the non-blank ones, a blank line between. */
const joined = (blocks: Array<{ text: string; clipped?: boolean | undefined }>) => ({
  text: blocks
    .map((block) => block.text)
    .filter((each) => each.trim())
    .join("\n\n"),
  clipped: blocks.some((block) => block.clipped === true),
});

/**
 * A message's words in an item read whole: for a person's message all its text; for a bot's
 * bubble the block at its place in its row (`part`), still beginning with the shown text (the
 * gateway's note left out of the comparison when the gateway marked the text cut). A row the
 * gateway left out shows only its placeholder, which the words read are not expected to begin
 * with: it is the row by its item and id, all of its text. `clipped` when the gateway cut what
 * the read gave too. Null when the item no longer holds it.
 */
export function wholeOf(
  whole: TranscriptItem,
  shown: {
    role: "user" | "assistant";
    text: string;
    messageId?: string | undefined;
    clipped?: boolean | undefined;
    part?: number | undefined;
  },
): { text: string; clipped: boolean } | null {
  const texts = whole.blocks.flatMap((block) => (block.kind === "text" ? [block] : []));
  const start = withoutNote(shown.text, shown.clipped);
  const leftOut = shown.clipped === true && shown.text === OVERSIZED_PLACEHOLDER;
  if (shown.role === "user") {
    const all = joined(texts);
    return leftOut || all.text.startsWith(start.trimEnd()) ? all : null;
  }
  // The row's text blocks, as `cutOf` counts `part`: those with its id, or with none when it has none.
  const row = texts.filter((block) => block.messageId === shown.messageId);
  if (leftOut) return row.length > 0 ? joined(row) : null;
  const found =
    shown.part === undefined
      ? row.find((block) => block.text.startsWith(start))
      : row[shown.part]?.text.startsWith(start)
        ? row[shown.part]
        : undefined;
  return found ? { text: found.text, clipped: found.clipped === true } : null;
}

/**
 * What Copy takes of a message: its text, or for one drawn in part its whole text, read first.
 * Rejects with the reason, in words, when it can't be read whole: nothing shortened is copied
 * instead.
 */
export async function wholeMessageText(
  message: {
    role: "user" | "assistant";
    text: string;
    cut?: CutRef | undefined;
  },
  reads: Pick<WholeReads, "read"> | null,
): Promise<string> {
  const cut = message.cut;
  if (!cut) return message.text;
  if (!reads) throw new Error(CUT_WORDS.gone);
  const whole = wholeOf(await reads.read(cut.itemId), {
    ...message,
    messageId: cut.messageId,
    clipped: cut.clipped,
    part: cut.part,
  });
  if (whole === null) throw new Error(CUT_WORDS.gone);
  if (whole.clipped) throw new Error(CUT_WORDS.gatewayCut);
  return whole.text;
}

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
): {
  text: string;
  state: WholeRead | undefined;
  whole: boolean;
  stillCut: boolean;
  reads: WholeReads | null;
} {
  const reads = useWholeReadsContext();
  const version = reads?.version ?? noVersion;
  useSyncExternalStore(reads?.subscribe ?? noSubscribe, version, version);
  const state = cut ? reads?.get(cut.itemId) : undefined;
  const read =
    state?.status === "read" && cut
      ? wholeOf(state.item, {
          role,
          text,
          messageId: cut.messageId,
          clipped: cut.clipped,
          part: cut.part,
        })
      : null;
  return {
    text: read?.text ?? text,
    state,
    whole: read !== null && !read.clipped,
    stillCut: read !== null && read.clipped,
    reads,
  };
}

const noSubscribe = () => () => {};
const noVersion = () => 0;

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
    state?.status === "failed"
      ? state.reason
      : shown.stillCut
        ? CUT_WORDS.gatewayCut
        : read
          ? CUT_WORDS.gone
          : null;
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
