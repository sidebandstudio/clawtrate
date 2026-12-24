// The bot a message chosen with "@" goes to instead of the task's own (#4324).
import { threadLinkMarkdown, withThreadLinks, type MenuRow } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { followDraft } from "../src/Composer.tsx";
import {
  givenBack,
  handToOf,
  linkPieces,
  readDraftHandTo,
  sentHere,
  writeDraftHandTo,
} from "../src/hand-to.ts";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";

const MARLOW: MenuRow = {
  kind: "bot",
  name: "Marlow",
  description: null,
  insert: "@Marlow",
  botId: "marlow",
};
const at = (text: string) => ({ trigger: "@" as const, query: "Mar", start: text.indexOf("@") });

describe("a message sent straight to another bot (#4324)", () => {
  it("#4324: only a bot chosen with nothing before it, where the engine offers it, takes the message", () => {
    expect(handToOf(MARLOW, at("@Mar"), "@Mar", true)).toEqual({
      botId: "marlow",
      name: "Marlow",
      insert: "@Marlow",
    });
    expect(handToOf(MARLOW, at("  @Mar"), "  @Mar", true)?.botId).toBe("marlow");
    expect(handToOf(MARLOW, at("Ask @Mar"), "Ask @Mar", true)).toBeNull();
    expect(handToOf(MARLOW, at("@Mar"), "@Mar", false)).toBeNull();
    const routine: MenuRow = { ...MARLOW, kind: "routine" };
    expect(handToOf(routine, at("@Mar"), "@Mar", true)).toBeNull();
    const { botId: _, ...named } = MARLOW;
    expect(handToOf(named, at("@Mar"), "@Mar", true)).toBeNull();
  });

  it("#4324: sent to the task's own bot instead, the other bot is named in front of the words", () => {
    const handTo = { botId: "marlow", name: "Marlow", insert: "@Marlow" };
    expect(sentHere(handTo, "the disk")).toEqual({ text: "@Marlow the disk", caret: 8 });
  });

  const TO_MARLOW = { botId: "marlow", name: "Marlow", insert: "@Marlow" };
  const TO_PIP = { botId: "pip", name: "Pip", insert: "@Pip" };

  it("#4324: a restart brings the bot back with the draft, and a draft kept with none has none", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    });
    try {
      writeDraftHandTo("restart|otto-task", TO_MARLOW);
      kept.set("clawtrate.draft.restart|old-task", "From before");
      kept.set("clawtrate.draft-hand-to.restart|odd-task", '{"botId":7}');
      vi.resetModules();
      const after = await import("../src/hand-to.ts");
      expect(after.readDraftHandTo("restart|otto-task")).toEqual(TO_MARLOW);
      expect(after.readDraftHandTo("restart|old-task")).toBeNull();
      expect(after.readDraftHandTo("restart|odd-task")).toBeNull();
      after.writeDraftHandTo("restart|otto-task", null);
      expect(kept.has("clawtrate.draft-hand-to.restart|otto-task")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("#4324: a new bot's stand-in draft takes its bot along to the listed conversation, and never lands under another's", () => {
    writeDraft("moves|stand-in", "the disk");
    writeDraftHandTo("moves|stand-in", TO_MARLOW);
    expect(followDraft("moves", null, "stand-in", "listed")).toBe(true);
    expect(readDraftHandTo("moves|listed")).toEqual(TO_MARLOW);
    expect(readDraftHandTo("moves|stand-in")).toBeNull();
    writeDraft("stays|stand-in", "for Otto");
    writeDraftHandTo("stays|listed", TO_MARLOW);
    expect(followDraft("stays", null, "stand-in", "listed")).toBe(true);
    expect(readDraft("stays|listed")).toBe("for Otto");
    expect(readDraftHandTo("stays|listed")).toBeNull();
    // Words for two bots in one draft go to neither by themselves: each names its bot.
    writeDraft("both|stand-in", "the disk");
    writeDraftHandTo("both|stand-in", TO_MARLOW);
    writeDraft("both|listed", "for Otto");
    followDraft("both", null, "stand-in", "listed");
    expect(readDraft("both|listed")).toMatch(/^for Otto\n\n.*Marlow.*the disk$/);
    expect(readDraftHandTo("both|listed")).toBeNull();
  });

  it("#4324: a refused send comes back as it was, or beside words typed since for another bot, each bot named and none sent straight", () => {
    const refused = { text: "the disk", handTo: TO_MARLOW };
    const nothing = { text: "", handTo: null };
    expect(givenBack(refused, nothing)).toEqual({
      refused: "the disk",
      typed: "",
      handTo: TO_MARLOW,
    });
    expect(givenBack(refused, { text: "and the fan", handTo: TO_MARLOW })).toEqual({
      refused: "the disk",
      typed: "and the fan",
      handTo: TO_MARLOW,
    });
    expect(givenBack(refused, { text: "thanks", handTo: null })).toEqual({
      refused: "@Marlow the disk",
      typed: "thanks",
      handTo: null,
    });
    expect(givenBack({ text: "thanks", handTo: null }, refused)).toEqual({
      refused: "thanks",
      typed: "@Marlow the disk",
      handTo: null,
    });
    expect(givenBack(refused, { text: "the fan", handTo: TO_PIP })).toEqual({
      refused: "@Marlow the disk",
      typed: "@Pip the fan",
      handTo: null,
    });
  });

  it("#4324: a message's linked tasks are told from its words, wherever they stand", () => {
    const link = { gateway: "0c8f6f0e-3b1d-4c55-9a53-6a2f1f3f7a10", key: "disk-task" };
    const written = threadLinkMarkdown(link, "Data disk")!;
    expect(
      linkPieces(withThreadLinks("Look here [not a link](x)", [{ link, title: "Data disk" }])),
    ).toEqual(["Look here ", "[not a link](x)", "\n\n", { link, title: "Data disk" }]);
    expect(linkPieces(written)).toEqual([{ link, title: "Data disk" }]);
    expect(linkPieces("the disk")).toEqual(["the disk"]);
  });
});
