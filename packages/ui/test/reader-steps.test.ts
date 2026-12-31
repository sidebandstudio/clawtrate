// Previous and Next in the reader of a handed-over file (F-633): the files the
// bot handed over in this task's conversation, in the order it shows them, the
// place in words, the ends that don't wrap, a list that changes under the open
// file, and a list of another task that is never used.

import type { ChatFile, ClawtrateBridge, Transcript, TranscriptItem } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ArtifactRequest } from "../src/work/ArtifactReader.tsx";
import { ArtifactView, readArtifact } from "../src/work/ArtifactReader.tsx";
import { shownLevels, type Level } from "../src/work/FilesTab.tsx";
import { ReaderSteps } from "../src/work/ReaderSteps.tsx";
import {
  handedFiles,
  currentRow,
  noteRow,
  placeOf,
  placeWords,
  steppedRequest,
} from "../src/work/reader-steps.ts";

const KEY = "agent:pip:reports";
const OTHER = "agent:pip:garden";
const SHOWN = { gatewayId: "gateway-a", target: 1, connectedAt: 1 };

const file = (name: string, messageId: string): ChatFile => ({
  artifactId: `artifact_managed_media_${name}`,
  name,
  mimeType: "text/plain",
  sizeBytes: 42,
  messageId,
});

const item = (id: string, at: number, files: ChatFile[]): TranscriptItem => ({
  id,
  role: "assistant",
  timestamp: at,
  blocks: [],
  model: null,
  files,
});

const transcript = (key: string, items: TranscriptItem[]) =>
  ({ sessionKey: key, items }) as unknown as Transcript;

// Seven files over four of the bot's messages, a person's message between two of them.
const A = [file("plan.md", "m1"), file("budget.csv", "m1")];
const B = [file("notes.txt", "m2")];
const C = [file("map.svg", "m3"), file("route.csv", "m3"), file("photos.zip", "m3")];
const D = [file("summary.pdf", "m4")];
const SEVEN = transcript(KEY, [
  item("t1", 1_000, A),
  { id: "u1", role: "user", timestamp: 1_500, blocks: [], model: null },
  item("t2", 2_000, B),
  item("t3", 3_000, C),
  item("t4", 4_000, D),
]);

const request = (f: ChatFile, extra: Partial<ArtifactRequest> = {}): ArtifactRequest => ({
  taskKey: KEY,
  file: f,
  sentAt: 1_000,
  shown: SHOWN,
  rowId: "bot-file-r1",
  openedOn: SHOWN,
  nonce: 3,
  ...extra,
});

const steps = (at: number, count: number, previous: boolean, next: boolean) =>
  renderToStaticMarkup(
    createElement(ReaderSteps, {
      place: {
        at,
        count,
        previous: previous ? { file: A[0]!, sentAt: 1 } : null,
        next: next ? { file: A[1]!, sentAt: 1 } : null,
      },
      onStep: () => {},
    }),
  );

/** Each step button's name, and whether it is off. */
const off = (html: string) =>
  Object.fromEntries(
    (html.match(/<button[^>]*>/g) ?? []).map((tag) => [
      /aria-label="([^"]+)"/.exec(tag)![1],
      tag.includes('aria-disabled="true"'),
    ]),
  );

describe("F-633: Previous and Next in the reader move through the task's files and say where you are", () => {
  it("#1501: both directions follow the formats on a chat card before the next file", () => {
    const document = { id: "report", name: "Report" };
    const pdf = { ...file("report.pdf", "a"), document };
    const notes = file("notes.md", "b");
    const word = { ...file("report.docx", "c"), document };
    const chat = transcript(KEY, [
      { ...item("a", 100, [pdf]), runId: "turn" },
      { ...item("b", 200, [notes]), runId: "turn" },
      { ...item("c", 300, [word]), runId: "turn" },
    ]);
    const middle = { file: word, sentAt: 300 };
    expect(placeOf(chat, request(pdf))?.next).toEqual(middle);
    expect(placeOf(chat, request(notes))?.previous).toEqual(middle);
    expect(placeOf(chat, request(word))).toEqual({
      at: 1,
      count: 3,
      previous: { file: pdf, sentAt: 100 },
      next: { file: notes, sentAt: 200 },
    });
  });

  it("#1501: you can leave a gone file and both directions skip it but keep a retryable file", async () => {
    const first = file("first.txt", "first");
    const gone = file("gone.txt", "gone");
    const retry = file("retry.txt", "retry");
    const chat = transcript(KEY, [item("turn", 100, [first, gone, retry])]);
    const bridge = {
      getState: () => ({ connection: SHOWN }),
      invoke: async ({ artifactId }: ChatFile) =>
        artifactId === gone.artifactId
          ? { status: "failed", message: "This file is gone.", gone: true }
          : { status: "failed", message: "Try again." },
    } as unknown as ClawtrateBridge;
    await readArtifact(bridge, request(retry));
    await readArtifact(bridge, request({ ...gone }));
    const failed = placeOf(chat, request(gone))!;
    expect(failed.previous?.file).toBe(first);
    expect(failed.next?.file).toBe(retry);
    const start = placeOf(chat, request(first))!;
    expect(placeWords(start)).toBe("File 1 of 2");
    expect(start.next?.file).toBe(retry);
    const end = placeOf(chat, request(retry))!;
    expect(placeWords(end)).toBe("File 2 of 2");
    expect(end.previous?.file).toBe(first);
  });

  it("#1411: a file whose late answer says it is gone is skipped, also once its preview closed", async () => {
    const [first, late] = [file("open.txt", "open"), file("late.txt", "late")];
    const chat = transcript(KEY, [item("turn", 100, [first, late])]);
    let current = true;
    const bridge = {
      getState: () => ({ connection: SHOWN }),
      invoke: async () => {
        current = false;
        return { status: "failed", message: "This file is gone.", gone: true };
      },
    } as unknown as ClawtrateBridge;
    expect(placeWords(placeOf(chat, request(first))!)).toBe("File 1 of 2");
    expect(await readArtifact(bridge, request(late), () => current)).toBeNull();
    expect(placeOf(chat, request(first))).toBeNull();
  });

  it("F-633: Next opens the file below in the list the conversation shows, and the place reads 2 of 7", () => {
    expect(handedFiles(SEVEN).map((each) => each.file.name)).toEqual([
      "plan.md",
      "budget.csv",
      "notes.txt",
      "map.svg",
      "route.csv",
      "photos.zip",
      "summary.pdf",
    ]);
    const first = placeOf(SEVEN, request(A[0]!))!;
    expect(placeWords(first)).toBe("File 1 of 7");
    expect(first.next?.file.name).toBe("budget.csv");
    // The file a move lands on, with its own message's time and its own row in the chat.
    noteRow(A[1]!, "bot-file-r2");
    const moved = steppedRequest(request(A[0]!), first.next!);
    expect(moved.file).toBe(A[1]);
    expect(moved.rowId).toBe("bot-file-r2");
    const second = placeOf(SEVEN, moved)!;
    expect(placeWords(second)).toBe("File 2 of 7");
    expect(second.previous?.file.name).toBe("plan.md");
    expect(second.next?.file.name).toBe("notes.txt");
    // Across a message: the time is that message's.
    const third = steppedRequest(moved, second.next!);
    expect(third.file.name).toBe("notes.txt");
    expect(third.sentAt).toBe(2_000);
    expect(placeWords(placeOf(SEVEN, third)!)).toBe("File 3 of 7");
    // The head shows the place between the two named buttons.
    const html = steps(1, 7, true, true);
    expect(html).toContain('aria-label="Previous file"');
    expect(html).toContain('aria-label="Next file"');
    expect(html).toContain(">File 2 of 7<");
    expect(html).not.toContain("aria-disabled");
  });

  it("F-633: Previous at the first file and Next at the last are off, and they do not wrap round", () => {
    const first = placeOf(SEVEN, request(A[0]!))!;
    expect(first.previous).toBeNull();
    const last = placeOf(SEVEN, request(D[0]!))!;
    expect(placeWords(last)).toBe("File 7 of 7");
    expect(last.next).toBeNull();
    expect(off(steps(0, 7, false, true))).toEqual({ "Previous file": true, "Next file": false });
    expect(off(steps(6, 7, true, false))).toEqual({ "Previous file": false, "Next file": true });
  });

  it("F-633: a list of one file shows no controls", () => {
    const one = transcript(KEY, [item("t1", 1_000, [A[0]!])]);
    expect(placeOf(one, request(A[0]!))).toBeNull();
    // With no place, the head is main's: no steps in it.
    const html = renderToStaticMarkup(
      createElement(ArtifactView, {
        file: A[0]!,
        bot: "Pip",
        sender: "Pip",
        sentAt: null,
        phase: { status: "loading" },
        view: "preview",
        onView: () => {},
        wide: false,
        backLabel: "Back to this task's files",
        actionNote: null,
        onBack: () => {},
        onWide: () => {},
        onDownload: () => {},
        onCopy: () => {},
        onRetry: () => {},
        onShowInChat: () => {},
        onCannotDraw: () => {},
      }),
    );
    expect(html).not.toContain("reader-steps");
    expect(html).not.toContain("Next file");
  });

  it("F-633: a file arriving while the reader is open changes the place, not the open file", () => {
    const open = request(B[0]!);
    expect(placeWords(placeOf(SEVEN, open)!)).toBe("File 3 of 7");
    // A new answer with a file arrives at the end.
    const later = transcript(KEY, [...SEVEN.items, item("t5", 5_000, [file("photo.png", "m5")])]);
    const place = placeOf(later, open)!;
    expect(placeWords(place)).toBe("File 3 of 8");
    expect(place.next?.file.name).toBe("map.svg");
    // Older history read in above it: the same file, further down the list.
    const older = transcript(KEY, [item("t0", 500, [file("old.txt", "m0")]), ...SEVEN.items]);
    expect(placeWords(placeOf(older, open)!)).toBe("File 4 of 8");
    // The list read again gives new objects for the same files: the open one is still found.
    const again = transcript(
      KEY,
      SEVEN.items.map((each) =>
        each.files ? { ...each, files: each.files.map((f) => ({ ...f })) } : each,
      ),
    );
    expect(placeWords(placeOf(again, open)!)).toBe("File 3 of 7");
  });

  it("F-633: the open file leaving the list removes the controls and keeps it open", () => {
    const open = request(B[0]!);
    const gone = transcript(
      KEY,
      SEVEN.items.filter((each) => each.id !== "t2"),
    );
    expect(placeOf(gone, open)).toBeNull();
    // The reader's level stands: the list is not what keeps a handed-over file open.
    const stack: Level[] = [{ kind: "task" }, { kind: "artifact", request: open, from: null }];
    expect(shownLevels(stack, open).at(-1)).toEqual({
      kind: "artifact",
      request: open,
      from: null,
    });
  });

  it("F-633: a move keeps the task, the gateway's stamps and the request number, so the moved file stands where the first stood", () => {
    const open = request(A[0]!, { nonce: 9 });
    const moved = steppedRequest(open, placeOf(SEVEN, open)!.next!);
    expect(moved.taskKey).toBe(KEY);
    expect(moved.shown).toBe(open.shown);
    expect(moved.openedOn).toBe(open.openedOn);
    expect(moved.nonce).toBe(9);
    // The pane holds the first request; the moved file's level stands under it.
    const stack: Level[] = [{ kind: "task" }, { kind: "artifact", request: moved, from: null }];
    expect(shownLevels(stack, open)).toHaveLength(2);
    // A file with no row noted has none: Show in chat says it isn't in the chat.
    const unnoted = steppedRequest(open, { file: file("elsewhere.txt", "m9"), sentAt: null });
    expect(unnoted.rowId).toBe("");
  });

  it("F-633: another task's file is never reached: a list of another task gives no place", () => {
    // The pane's transcript is another task's while the open file is this one's.
    const garden = transcript(OTHER, SEVEN.items);
    expect(placeOf(garden, request(A[0]!))).toBeNull();
    // A request of another task finds no place in this task's list, even with the same files.
    expect(placeOf(SEVEN, request(A[0]!, { taskKey: OTHER }))).toBeNull();
    // Nothing loaded yet: nothing to move to.
    expect(placeOf(undefined, request(A[0]!))).toBeNull();
    expect(handedFiles(undefined)).toEqual([]);
  });

  it("F-633: a move from a reader restored with its task stands, as the file kept open did", () => {
    // Back in the task, the pane holds no request: the kept-open file stands by itself (F-634).
    const kept = request(A[0]!, { nonce: 12 });
    const moved = steppedRequest(kept, placeOf(SEVEN, kept)!.next!);
    expect(moved).not.toBe(kept);
    const stack: Level[] = [{ kind: "task" }, { kind: "artifact", request: moved, from: null }];
    // The file a move landed on stands too, until it is the one kept open.
    expect(shownLevels(stack, null, kept)).toHaveLength(2);
    // Another request's file does not.
    const other = { ...moved, nonce: 13 };
    expect(
      shownLevels([{ kind: "task" }, { kind: "artifact", request: other, from: null }], null, kept),
    ).toEqual([{ kind: "task" }]);
  });
});

describe("Show in chat finds the row a file is drawn in now", () => {
  const sent: ChatFile = {
    artifactId: "artifact_report_pdf",
    name: "report.pdf",
    mimeType: "application/pdf",
    sizeBytes: 900,
    messageId: "m1",
  };

  it("after the file is drawn again in another row, as a format joining its document's card", () => {
    const page = new Set(["bot-file-alone"]);
    const inPage = (id: string) => page.has(id);
    noteRow(sent, "bot-file-alone", "task-a");
    expect(currentRow("task-a", sent, "bot-file-alone", inPage)).toBe("bot-file-alone");
    // The conversation draws it again, from a new copy of the same message's file, in a card.
    page.delete("bot-file-alone");
    page.add("bot-file-card");
    noteRow({ ...sent }, "bot-file-card", "task-a");
    expect(currentRow("task-a", sent, "bot-file-alone", inPage)).toBe("bot-file-card");
    // The card gone from the page: the row it was opened from, and the chat says so if that's gone.
    page.delete("bot-file-card");
    expect(currentRow("task-a", sent, "bot-file-alone", inPage)).toBe("bot-file-alone");
  });

  it("keeps the row it was opened from for another task's file, a file with no id, or one never drawn", () => {
    const inPage = () => true;
    noteRow(sent, "bot-file-card", "task-a");
    expect(currentRow("task-b", sent, "row-b", inPage)).toBe("row-b");
    expect(currentRow("task-a", { ...sent, artifactId: null }, "row-none", inPage)).toBe(
      "row-none",
    );
    expect(currentRow("task-a", { ...sent, messageId: "m9" }, "", inPage)).toBe("");
  });
});
