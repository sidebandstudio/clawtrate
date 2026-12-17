import { describe, expect, it } from "vitest";
import {
  CHAT_HEADER_FADE,
  chatReadingTop,
  compactChatHeader,
  JUMP_BOTTOM,
  JUMP_GAP,
  jumpShortfall,
} from "../src/presentation/chat-header-layout.ts";
import { fieldMaxHeight, yieldingFieldHeight } from "../src/presentation/composer.ts";
import {
  offsetFor,
  readingPlace,
  revealOffset,
  resized,
  rewrapped,
  type RowBox,
} from "../src/presentation/reading-place.ts";

it("F-668: the compact header leaves space for a question above the keyboard at AX5", () => {
  const regularHeader = 146;
  const keyboardViewport = 204;
  const compact = compactChatHeader(keyboardViewport, regularHeader);
  expect(compact).toBe(true);
  const band = chatReadingTop(compact, regularHeader);
  expect(band).toBe(0);
  const question = { y: 265, height: 82 };
  const at = { scrollY: 60, view: 146, content: 600, band, gap: 8 };
  const y = revealOffset(question, at);
  expect(question.y >= y + band).toBe(true);
  expect(question.y + question.height + at.gap).toBeLessThanOrEqual(y + at.view);
  expect(compactChatHeader(420, regularHeader)).toBe(false);
  expect(chatReadingTop(false, regularHeader)).toBe(regularHeader + CHAT_HEADER_FADE);
});

/**
 * An iPhone 17 Pro at AX5 with the keyboard up, as the Simulator measures it: the compact header
 * ends at 164, the keyboard starts at 545, and the answer bar and the composer's frame take 91 of
 * what is between. The field and the transcript share the rest.
 */
const AX5 = { fontScale: 3.12, window: 874, statusBar: 62, header: 164, keyboard: 545, other: 91 };
const FIELD_PADDING = 20;
/** Jump to latest at AX5: its text stops growing at twice the size, in one 44-point line. */
const JUMP = 44;

/** Lays the chat out until it settles: the field holds its draft up to its most height. */
function settle(draftLines: number, shortfallFrom: "jump" | "none") {
  const most = fieldMaxHeight(AX5.fontScale, AX5.window);
  const oneLine = fieldMaxHeight(AX5.fontScale, AX5.window, 1) + FIELD_PADDING;
  const draft = fieldMaxHeight(AX5.fontScale, AX5.window, 1) * draftLines + FIELD_PADDING;
  const space = AX5.keyboard - AX5.header - AX5.other;
  let field = 0;
  let view = 0;
  for (let pass = 0; pass < 8; pass++) {
    const shortfall =
      shortfallFrom === "jump" && field > 0 ? jumpShortfall(view, 0, JUMP) : undefined;
    field = Math.min(draft, yieldingFieldHeight(most, oneLine, field, shortfall));
    view = space - field;
  }
  const composerTop = AX5.header + view;
  const jump = { top: composerTop - JUMP_BOTTOM - JUMP, bottom: composerTop - JUMP_BOTTOM };
  return { field, view, composerTop, jump, oneLine };
}

describe("F-668: Jump to latest at AX5 with a three-line draft", () => {
  // Friday, Saturday and Sunday: Saturday wraps at this size, so four lines.
  it("went under the header and the status bar while the draft took its full height", () => {
    const { view, jump } = settle(4, "none");
    expect(view).toBeLessThan(30);
    expect(jump.top).toBeLessThan(AX5.header);
  });

  it("sits whole below the header and above the composer, the draft giving way", () => {
    const { field, jump, composerTop, oneLine } = settle(4, "jump");
    expect(jump.top).toBeGreaterThanOrEqual(AX5.header + JUMP_GAP);
    expect(jump.top).toBeGreaterThan(AX5.statusBar);
    expect(jump.bottom).toBeLessThanOrEqual(composerTop);
    // The field keeps at least a line, and gives back only what the button needs.
    expect(field).toBeGreaterThanOrEqual(oneLine);
    expect(field).toBeLessThan(fieldMaxHeight(AX5.fontScale, AX5.window));
    expect(jump.top - AX5.header - JUMP_GAP).toBeLessThan(1);
  });

  it("leaves a short draft its own height", () => {
    const { field } = settle(1, "jump");
    expect(field).toBe(fieldMaxHeight(AX5.fontScale, AX5.window, 1) + FIELD_PADDING);
  });

  it("lets the field grow back into room to spare, never past its most", () => {
    const most = fieldMaxHeight(AX5.fontScale, AX5.window);
    expect(yieldingFieldHeight(most, 60, 100, -40)).toBe(140);
    expect(yieldingFieldHeight(most, 60, 200, -400)).toBe(most);
    expect(yieldingFieldHeight(most, 60, 100, 90)).toBe(60);
    expect(yieldingFieldHeight(most, 60, 0, 90)).toBe(most);
    expect(yieldingFieldHeight(most, 60, 100, undefined)).toBe(most);
  });
});

/** A chat at phone width: the title, then three messages with gaps between them. */
const NARROW: RowBox[] = [
  { key: "task-line", y: 98, height: 24 },
  { key: "user:1", y: 130, height: 60 },
  { key: "bot:2", y: 210, height: 400 },
  { key: "user:3", y: 620, height: 60 },
];
/** The same chat beside the list or turned: wider, so each message takes fewer lines. */
const WIDE: RowBox[] = [
  { key: "task-line", y: 98, height: 24 },
  { key: "user:1", y: 130, height: 40 },
  { key: "bot:2", y: 190, height: 200 },
  { key: "user:3", y: 400, height: 40 },
];

describe("a chat's reading place", () => {
  it("is none at the very start, where the chat opens", () => {
    expect(readingPlace(NARROW, 0)).toBeNull();
    expect(readingPlace([], 120)).toBeNull();
  });

  it("is the row at the top of the view and how far into it the view starts", () => {
    expect(readingPlace(NARROW, 310)).toEqual({ key: "bot:2", into: 100, height: 400 });
  });

  it("is the row below when the view starts in the space between two rows", () => {
    expect(readingPlace(NARROW, 200)).toEqual({ key: "bot:2", into: -10, height: 400 });
  });

  it("comes back to the same share of its row after the rows rewrap", () => {
    const place = readingPlace(NARROW, 310)!;
    // A quarter of the way into the long message, before and after.
    expect(offsetFor(place, WIDE, 1000)).toBe(190 + 50);
  });

  it("comes back to the same distance above its row from the space between rows", () => {
    const place = readingPlace(NARROW, 200)!;
    expect(offsetFor(place, WIDE, 1000)).toBe(180);
  });

  it("stays within what the view can scroll", () => {
    const place = readingPlace(NARROW, 650)!;
    expect(offsetFor(place, WIDE, 300)).toBe(300);
    expect(offsetFor(place, WIDE, -20)).toBe(0);
  });

  it("is lost when its row is gone", () => {
    const place = readingPlace(NARROW, 310)!;
    expect(
      offsetFor(
        place,
        WIDE.filter((row) => row.key !== "bot:2"),
        1000,
      ),
    ).toBeNull();
  });
});

describe("F-555: a message rewraps under the reader", () => {
  const place = readingPlace(NARROW, 310)!;

  const phone = { view: 390, content: 390, place: null };

  it.each(["view", "content"] as const)(
    "#3273: waits for both layouts and the row when %s changes first",
    (first) => {
      const waiting = resized(phone, first, 600, place);
      expect(rewrapped(waiting, 600)).toBe(false);
      const both = resized(waiting, first === "view" ? "content" : "view", 600, null);
      expect(rewrapped(both, 390)).toBe(false);
      expect(rewrapped(both, 600)).toBe(true);
      expect(both.place).toBe(place);
    },
  );

  it("does not start at first layout, at the end or without a place", () => {
    expect(resized({ view: 0, content: 0, place: null }, "view", 600, place).place).toBeNull();
    expect(resized(phone, "view", 600, null).place).toBeNull();
  });

  it("#3273: ignores late content at the first width and keeps the original share through both changes", () => {
    const first = resized(phone, "view", 835, place);
    const clamped = readingPlace(NARROW, 140);
    const next = resized(first, "view", 475, clamped);
    const late = resized(next, "content", 835, clamped);
    expect(rewrapped(late, 835)).toBe(false);
    const ready = resized(late, "content", 475, clamped);
    expect(rewrapped(ready, 475)).toBe(true);
    expect(offsetFor(ready.place!, WIDE, 500)).toBe(240);
    expect(offsetFor(readingPlace(WIDE, 240)!, NARROW, 500)).toBe(310);
  });

  it("#3273: a drag between layouts cancels the return", () => {
    const first = resized(phone, "view", 600, place);
    expect(resized({ ...first, place: null }, "content", 600, place).place).toBeNull();
  });

  it("leaves later growth alone, then uses the new share on the next fold", () => {
    expect(resized(phone, "content", 390, place).place).toBeNull();
    const grown = readingPlace([{ key: "bot:2", y: 210, height: 600 }], 510);
    expect(offsetFor(resized(phone, "view", 475, grown).place!, WIDE, 500)).toBe(290);
  });

  it("F-668: keeps the first readable line below the floating header", () => {
    expect(offsetFor(place, WIDE, 500, 40)).toBe(200);
    expect(offsetFor(place, WIDE, 100, 40)).toBe(100);
    expect(offsetFor(place, WIDE, 500, 250)).toBe(0);
  });
});
