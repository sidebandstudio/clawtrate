// A new bot's chat opens on a stand-in at the bot's own key until the engine lists its main
// conversation under its own id (#3784): the stand-in's draft follows it there, its words, files and
// passages, and goes under a draft kept there already.
import { describe, expect, it, vi } from "vitest";
import { draftHome, followDraft } from "../src/Composer.tsx";
import { entryValue, readDraft, writeDraft } from "../src/kept-drafts.ts";
import { attachedAs, keepFiles, keptFilesOf } from "../src/kept-files.ts";
import { addQuote, bindQuotes, quotesAt } from "../src/quotes.ts";

let engines = 0;
/** An engine of this test's own, so no test sees another's drafts. */
function engine() {
  const id = `engine-${++engines}`;
  return { scope: `engine:${id}`, gatewayId: id };
}
const STAND_IN = "agent:sorrel:main";
const LISTED = "9b0c4f8e-2d61-4a57-9a31-5c0f3e7d2b10";
const FILE = attachedAs({
  id: "host-1",
  fileName: "beds.txt",
  mimeType: "text/plain",
  sizeBytes: 1,
});
const PASSAGE = { title: "Plan", text: "Left: tomatoes.", where: null, cut: false };

describe("#3784: a new bot's stand-in draft follows its main conversation", () => {
  it("moves the words, files and passages from the stand-in to the listed conversation", () => {
    const { scope, gatewayId } = engine();
    writeDraft(`${scope}|${STAND_IN}`, "Water the beds");
    keepFiles(scope, STAND_IN, [FILE]);
    expect(addQuote({ gatewayId, taskKey: STAND_IN }, PASSAGE)).toBe("added");

    expect(followDraft(scope, gatewayId, STAND_IN, LISTED)).toBe(true);
    expect(readDraft(`${scope}|${LISTED}`)).toBe("Water the beds");
    expect(keptFilesOf(scope, LISTED)).toEqual([FILE]);
    expect(quotesAt({ gatewayId, taskKey: LISTED }).map((each) => each.text)).toEqual([
      PASSAGE.text,
    ]);
    // Nothing is left at the stand-in to follow a second time.
    expect(readDraft(`${scope}|${STAND_IN}`)).toBe("");
    expect(keptFilesOf(scope, STAND_IN)).toEqual([]);
    expect(quotesAt({ gatewayId, taskKey: STAND_IN })).toEqual([]);
    expect(followDraft(scope, gatewayId, STAND_IN, LISTED)).toBe(false);
  });

  it("moves files alone, with no words", () => {
    const { scope, gatewayId } = engine();
    keepFiles(scope, STAND_IN, [FILE]);
    expect(followDraft(scope, gatewayId, STAND_IN, LISTED)).toBe(true);
    expect(keptFilesOf(scope, LISTED)).toEqual([FILE]);
    expect(readDraft(`${scope}|${LISTED}`)).toBe("");
  });

  it("keeps passages bound to the stand-in's session for the listed conversation's own", () => {
    const { scope, gatewayId } = engine();
    const standIn = { gatewayId, taskKey: STAND_IN, sessionId: "stand-in-session" };
    expect(addQuote(standIn, PASSAGE)).toBe("added");
    bindQuotes(standIn);
    expect(followDraft(scope, gatewayId, STAND_IN, LISTED)).toBe(true);
    const listed = { gatewayId, taskKey: LISTED, sessionId: "listed-session" };
    expect(quotesAt(listed)).toHaveLength(1);
  });

  it("goes under a draft the listed conversation already keeps, and nothing of either is lost", () => {
    const { scope, gatewayId } = engine();
    writeDraft(`${scope}|${STAND_IN}`, "Water the beds");
    writeDraft(`${scope}|${LISTED}`, "Pick the beans");
    const other = attachedAs({ ...FILE.info!, id: "host-2" });
    const [first, second] = [FILE, other];
    keepFiles(scope, STAND_IN, [first]);
    keepFiles(scope, LISTED, [second]);
    addQuote({ gatewayId, taskKey: STAND_IN }, PASSAGE);
    addQuote({ gatewayId, taskKey: LISTED }, { ...PASSAGE, text: "Right: beans." });
    expect(followDraft(scope, gatewayId, STAND_IN, LISTED)).toBe(false);
    expect(readDraft(`${scope}|${LISTED}`)).toBe("Pick the beans\n\nWater the beds");
    expect(keptFilesOf(scope, LISTED)).toEqual([second, first]);
    expect(quotesAt({ gatewayId, taskKey: LISTED }).map((each) => each.text)).toEqual([
      "Right: beans.",
      PASSAGE.text,
    ]);
    expect(readDraft(`${scope}|${STAND_IN}`)).toBe("");
    expect(keptFilesOf(scope, STAND_IN)).toEqual([]);
  });

  it("#5865: words kept at the stand-in follow also beside the mark of an earlier arrival", () => {
    const { scope, gatewayId } = engine();
    const kept = new Map([
      [`clawtrate.draft-arrived.${scope}|${STAND_IN}`, "1"],
      [`clawtrate.draft.${scope}|${STAND_IN}`, "Water the beds"],
    ]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    });
    try {
      expect(followDraft(scope, gatewayId, STAND_IN, LISTED)).toBe(true);
      expect(readDraft(`${scope}|${LISTED}`)).toBe("Water the beds");
      expect(kept.get(`clawtrate.draft-entry.${scope}|${LISTED}`)).toBe(
        entryValue("Water the beds", null),
      );
      expect(kept.has(`clawtrate.draft.${scope}|${STAND_IN}`)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("#6789: an empty stand-in's box stays as its conversation arrives with nothing kept there either", () => {
    const { scope, gatewayId } = engine();
    expect(followDraft(scope, gatewayId, STAND_IN, LISTED)).toBe(true);
    expect(readDraft(`${scope}|${LISTED}`)).toBe("");
    expect(keptFilesOf(scope, LISTED)).toEqual([]);
    // What that box is given from then on is the listed conversation's.
    expect(draftHome(`${scope}|${STAND_IN}`)).toBe(`${scope}|${LISTED}`);
  });

  it("#6789: an empty stand-in's box is drawn anew where the listed conversation keeps words or a file", () => {
    const words = engine();
    writeDraft(`${words.scope}|${LISTED}`, "Already here");
    expect(followDraft(words.scope, words.gatewayId, STAND_IN, LISTED)).toBe(false);
    expect(readDraft(`${words.scope}|${LISTED}`)).toBe("Already here");
    const file = engine();
    keepFiles(file.scope, LISTED, [FILE]);
    expect(followDraft(file.scope, file.gatewayId, STAND_IN, LISTED)).toBe(false);
    expect(keptFilesOf(file.scope, LISTED)).toEqual([FILE]);
  });

  it("moves nothing to the same key", () => {
    const { scope, gatewayId } = engine();
    writeDraft(`${scope}|${STAND_IN}`, "Water the beds");
    expect(followDraft(scope, gatewayId, STAND_IN, STAND_IN)).toBe(false);
    expect(readDraft(`${scope}|${STAND_IN}`)).toBe("Water the beds");
  });
});
