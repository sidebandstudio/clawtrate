import type { AppFrame, AppSession, AppToPage, PageRecord } from "@clawtrate/core";

interface Line {
  frame: AppFrame;
  /** What the page wrote on it and hasn't been answered. */
  waits: Set<number>;
  quiet: boolean;
}

/**
 * What a page opened as an app hears of its records. Put away, it hears only the answers to what it
 * had written, and writes nothing. Back again it gets the records as they are now, in one piece: a
 * form that stands only once they are loaded would lose its words to a "loading" in between.
 */
export function pageRecords(post: (message: AppToPage) => void) {
  let app: AppSession | null = null;
  let line: Line | null = null;
  let started = false;
  let had = false;
  const quiet = new Set<Line>();

  function rest() {
    if (!line) return;
    line.quiet = true;
    if (line.waits.size > 0) quiet.add(line);
    else line.frame.close();
    line = null;
  }

  function join() {
    if (!app || !started) return;
    const waits = new Set<number>();
    // Its session speaks at once, before it has given the frame.
    const now: Line = { frame: { receive() {}, close() {} }, waits, quiet: false };
    let records = had ? new Map<string, PageRecord>() : null;
    let connected: AppToPage | null = null;
    now.frame = app.open((message) => {
      if ("appReply" in message) {
        waits.delete(message.appReply.n);
        post(message);
        if (now.quiet && waits.size === 0 && quiet.delete(now)) now.frame.close();
      } else if (now.quiet) return;
      else if (!records) post(message);
      else if ("appConnected" in message) {
        // Told first, it would wake the page over the records from before.
        connected = message.appConnected ? message : null;
        if (!connected) post(message);
      } else {
        const { reset, changed, removed, loading } = message.appRecords;
        if (reset) records.clear();
        for (const record of changed) records.set(record.id, record);
        for (const id of removed) records.delete(id);
        if (loading) return;
        post({ appRecords: { reset: true, changed: [...records.values()], removed: [] } });
        records = null;
        if (connected) post(connected);
      }
    });
    line = now;
    had = true;
  }

  function close() {
    line?.frame.close();
    for (const { frame } of quiet) frame.close();
    quiet.clear();
    line = null;
    started = had = false;
  }

  return {
    /** The session it hears; null while the page is put away. */
    follow(next: AppSession | null) {
      if (next === app) return;
      rest();
      app = next;
      join();
    },
    /** The page starts, or starts again. */
    start() {
      close();
      started = true;
      join();
    },
    receive(said: { appWrite?: unknown; kept?: unknown }) {
      const n = (said.appWrite as { n?: unknown } | undefined)?.n as number;
      const asks = Number.isSafeInteger(n);
      if (line) {
        if (asks) line.waits.add(n);
        line.frame.receive(said);
      } else if (asks && started)
        post({ appReply: { n, error: "Open the chat to save this entry." } });
    },
    close,
  };
}
