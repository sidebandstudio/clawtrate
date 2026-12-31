// The one line of a gap in a chat being read back (#5979). It is read past before it comes in view,
// so it is seen only while that takes a moment, or when it failed.
import { createContext, useContext } from "react";

export const GAP_WORDS = {
  loading: "Loading messages…",
  failed: "Couldn't load these messages.",
  earlierFailed: "Couldn't load earlier messages.",
  load: "Load messages",
  loadEarlier: "Load earlier messages",
  again: "Try again",
} as const;

export const GapContext = createContext<{
  loading: boolean;
  failed: boolean;
  /** Null while nothing can be read, as with no connection. */
  load: (() => void) | null;
}>({ loading: false, failed: false, load: null });

/** The press that brings a page: most come by themselves as the reader scrolls. */
export function LoadMore({ words, onLoad }: { words: string; onLoad: (() => void) | null }) {
  return (
    <p className="event-line" data-side="center">
      <button
        type="button"
        className="button"
        data-size="sm"
        disabled={onLoad === null}
        onClick={() => onLoad?.()}
      >
        {words}
      </button>
    </p>
  );
}

/** A read that failed, and the press that tries it again. */
export function LoadFailed({ words, onAgain }: { words: string; onAgain: (() => void) | null }) {
  return (
    <p className="event-line" data-side="center" role="alert" data-testid="load-failed">
      {words}
      {onAgain && (
        <button type="button" className="button" data-size="sm" onClick={onAgain}>
          {GAP_WORDS.again}
        </button>
      )}
    </p>
  );
}

export function GapLine() {
  const { loading, failed, load } = useContext(GapContext);
  return (
    <div data-gap="" data-testid="gap">
      {loading ? (
        <p className="event-line" data-side="center" role="status">
          {GAP_WORDS.loading}
        </p>
      ) : failed ? (
        <LoadFailed words={GAP_WORDS.failed} onAgain={load} />
      ) : (
        <LoadMore words={GAP_WORDS.load} onLoad={load} />
      )}
    </div>
  );
}
