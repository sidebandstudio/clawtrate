import { DRAFT_DISCARD_EMOJI, drawsDraftCard, splitDrafts } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { draftCount, draftParts, reactionBadges } from "../src/presentation/draft-card.ts";

vi.mock("@clawtrate/core", { spy: true });

const marked = "Draft post for X\n\nA note <!-- keep this -->\n\nEnd draft";
const trash = { emoji: DRAFT_DISCARD_EMOJI, mine: true, count: 1 };
const other = { emoji: "👍", mine: false, count: 2 };

describe("draft cards on iPhone", () => {
  it.each([
    { role: "assistant", text: marked, draws: true },
    { role: "user", text: marked, draws: false },
    { role: "assistant", text: marked, cut: "gateway", draws: false },
    { role: "assistant", text: marked, cut: "local", draws: false },
    { role: "assistant", text: "Plain text with spaces.  \n", draws: false },
    { role: "assistant", text: "Draft post for X\nUnfinished", draws: false },
  ])("uses the shared drawing decision and shows the right badges for %j", ({ draws, ...row }) => {
    const parts = draftParts(row);
    expect(drawsDraftCard).toHaveBeenLastCalledWith(row);
    expect(parts).toEqual(draws ? splitDrafts(row.text) : null);
    expect(reactionBadges([trash, other], parts !== null)).toEqual(
      draws ? [other] : [trash, other],
    );
    if (draws) expect(parts?.[0]).toMatchObject({ draft: { body: "A note <!-- keep this -->" } });
  });

  it("leaves out the count when the shared counter cannot count a bare domain", () => {
    const [part] = splitDrafts(
      marked.replace("A note <!-- keep this -->", "Find us at example.com"),
    );
    expect(part?.type).toBe("draft");
    if (part?.type === "draft") expect(draftCount(part.draft)).toBeNull();
  });

  it("uses the shared count words for a counted post", () => {
    const [part] = splitDrafts("Draft post for X\nHello\nEnd draft");
    expect(part?.type).toBe("draft");
    if (part?.type === "draft") expect(draftCount(part.draft)).toBe("5 of 280 characters");
  });
});
