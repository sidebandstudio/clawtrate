// The Library's rows: the files sent today apart from the earlier ones, which rows show their
// picture, and where the instructions say a file changed. Every name is made up.
import { describe, expect, it } from "vitest";
import { sameDay, sentGroups } from "../src/work/SentInChat.tsx";
import { THUMB_EDGE, THUMB_MAX_BYTES, thumbSquare, wantsThumb } from "../src/work/Thumb.tsx";
import { placeOf } from "../src/bots/Instructions.tsx";
import type { SentRow } from "../src/work/sent-in-chat.ts";

const NOW = new Date(2026, 11, 15, 15, 0).getTime();
const HOUR = 60 * 60 * 1000;
const sent = (name: string, sentAt: number | null): SentRow => ({
  file: { artifactId: name, name, mimeType: null, sizeBytes: 10 },
  sentAt,
  opens: true,
});
const names = (rows: SentRow[]) => rows.map((row) => row.file.name);

describe("F-771: the files sent in chat, by day", () => {
  const rows = [
    sent("plan.md", NOW - HOUR),
    sent("map.pdf", NOW - 2 * HOUR),
    sent("old.md", NOW - 30 * HOUR),
    sent("older.md", null),
  ];

  it("keeps today's under Today and folds the rest, an unknown time among them", () => {
    const groups = sentGroups(rows, NOW, true);
    expect(groups.title).toBe("Today");
    expect(names(groups.shown)).toEqual(["plan.md", "map.pdf"]);
    expect(names(groups.earlier)).toEqual(["old.md", "older.md"]);
  });

  it("with nothing from today, shows every file under Recent files, none folded", () => {
    const groups = sentGroups(rows.slice(2), NOW, true);
    expect(groups.title).toBe("Recent files");
    expect(names(groups.shown)).toEqual(["old.md", "older.md"]);
    expect(groups.earlier).toEqual([]);
  });

  it("while a search, a kind or the name order is on, shows them all under Sent in chat", () => {
    const groups = sentGroups(rows, NOW, false);
    expect(groups.title).toBe("Sent in chat");
    expect(names(groups.shown)).toEqual(names(rows));
    expect(groups.earlier).toEqual([]);
  });

  it("reads a day by this computer's clock", () => {
    expect(sameDay(new Date(2026, 11, 15, 0, 1).getTime(), NOW)).toBe(true);
    expect(sameDay(new Date(2026, 11, 14, 23, 59).getTime(), NOW)).toBe(false);
    expect(sameDay(null, NOW)).toBe(false);
  });
});

describe("F-771: a row's picture", () => {
  it("is shown for a picture of a known size within the limit, and never for anything else", () => {
    expect(wantsThumb("chart.PNG", 2048)).toBe(true);
    expect(wantsThumb("photo.jpeg", THUMB_MAX_BYTES)).toBe(true);
    expect(wantsThumb("photo.jpeg", THUMB_MAX_BYTES + 1)).toBe(false);
    expect(wantsThumb("photo.jpeg", null)).toBe(false);
    expect(wantsThumb("photo.jpeg", 0)).toBe(false);
    expect(wantsThumb("drawing.svg", 2048)).toBe(false);
    expect(wantsThumb("notes.md", 2048)).toBe(false);
  });
});

describe("F-772: where the instructions say a file changed", () => {
  it("names the machine when it has a name", () => {
    expect(placeOf(true, "Studio Mac")).toEqual({
      where: "Studio Mac",
      Where: "Studio Mac",
      theirs: "Use Studio Mac's",
    });
  });

  it("on the engine with no name, says the bot's computer, never the gateway", () => {
    const place = placeOf(true, undefined);
    expect(place).toEqual({
      where: "the bot's computer",
      Where: "The bot's computer",
      theirs: "Use the computer's",
    });
    expect(JSON.stringify(place)).not.toMatch(/gateway/i);
  });

  it("on a gateway, keeps its word", () => {
    expect(placeOf(false, undefined)).toEqual({
      where: "the gateway",
      Where: "The gateway",
      theirs: "Use the gateway's",
    });
  });
});

describe("F-771: a picture row's small picture", () => {
  it("is the centred square of the picture, drawn no larger than the row needs", () => {
    expect(thumbSquare(4000, 3000)).toEqual({ x: 500, y: 0, crop: 3000, side: THUMB_EDGE });
    expect(thumbSquare(300, 1200)).toEqual({ x: 0, y: 450, crop: 300, side: THUMB_EDGE });
    // A picture smaller than the square is never drawn larger than it is.
    expect(thumbSquare(40, 20)).toEqual({ x: 10, y: 0, crop: 20, side: 20 });
    expect(THUMB_EDGE).toBe(96);
  });
});
