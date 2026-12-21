// A person's message from Clawtrate says so to the bot (#666): `chat.send` carries the fixed
// `workContext {page: "Clawtrate"}` on every route a message leaves by. When the gateway refuses
// the field, the same message goes once more without it, under the same key, and never again
// with it; any other refusal is the message's own, as before.
import { describe, expect, it } from "vitest";
import { GatewayProtocolRequestError } from "@openclaw/gateway-client/browser";
import { mapSessionRow } from "../src/mapping.ts";
import { plainPreview } from "../src/plain-preview.ts";
import { readMessageSearch } from "../src/search.ts";
import {
  CLAWTRATE_WORK_CONTEXT,
  goesUnmarked,
  isAbortWord,
  MARKER_AS_SEARCHED,
  markerRefusal,
  snippetWithoutMarker,
  titleWithoutMarker,
} from "../src/send-marker.ts";
import { chatSendParams } from "../src/send-size.ts";
import { mapArchivedRow } from "../src/task-actions.ts";
import { gatewayPreviewOf } from "../src/update-notice.ts";
import { KEY } from "./client-harness.ts";

/** The answers OpenClaw 2026.10.6 and 2026.11.10 give, word for word. */
const ORDINARY_ONLY = "Working context is only supported for ordinary chat messages.";
const UNVERIFIABLE =
  "The previous mention selections cannot be verified. Check the conversation history and use a new message ID to send again.";
const UNKNOWN_FIELD = "invalid chat.send params: at root: unexpected property 'workContext'";

describe("which answers blame the marker", () => {
  const shaped = (message: string, code = "INVALID_REQUEST") =>
    new GatewayProtocolRequestError({ code, message });
  it("names a message's own refusal, a gateway that doesn't take the field, and nothing else", () => {
    expect(markerRefusal(shaped(ORDINARY_ONLY))).toBe("message");
    expect(markerRefusal(shaped(UNVERIFIABLE))).toBe("message");
    expect(markerRefusal(shaped(UNKNOWN_FIELD))).toBe("gateway");
    expect(
      markerRefusal(
        shaped(
          "invalid chat.send params: at /workContext/page: must not have more than 64 characters",
        ),
      ),
    ).toBe("gateway");
    // Another field's problem, the message's own failures, another code, or no answer at all.
    expect(
      markerRefusal(shaped("invalid chat.send params: at root: unexpected property 'replyToId'")),
    ).toBeNull();
    expect(
      markerRefusal(
        shaped(
          "This message ID was already used for different input. Check the conversation history and use a new message ID to send again.",
        ),
      ),
    ).toBeNull();
    expect(markerRefusal(shaped("budget exhausted"))).toBeNull();
    expect(markerRefusal(shaped(ORDINARY_ONLY, "UNAVAILABLE"))).toBeNull();
    expect(markerRefusal(new Error(ORDINARY_ONLY))).toBeNull();
  });

  it("the marker is fixed and within the gateway's bound for a page (64 characters)", () => {
    expect(CLAWTRATE_WORK_CONTEXT).toEqual({ page: "Clawtrate" });
    expect(CLAWTRATE_WORK_CONTEXT.page.length).toBeLessThanOrEqual(64);
  });
});

/** The model's copy of a message from Clawtrate, as OpenClaw 2026.10.6 and 2026.11.10 store it. */
const MODEL_COPY_MARKER = MARKER_AS_SEARCHED.replace(": {", ":\n{");
const modelCopy = (words: string) => `${words}\n\n${MODEL_COPY_MARKER}`;
/** A person's words of exactly `length` characters, none of them Markdown. */
const wordsOf = (length: number) => {
  const words = "please check the backup of the photos folder tonight and tell me how it went, ";
  const text = words.repeat(Math.ceil(length / words.length) + 1).slice(0, length - 1);
  return `${text}x`;
};

/** What `plainPreview` shows of the row the gateway lists after a message from Clawtrate. */
const shownAfter = (words: string) => plainPreview(gatewayPreviewOf(modelCopy(words)));
/** A start of the marker that comes off with the gateway's "...": its first three words and more. */
const LONG_START = "Working context captured ";

describe("a task's preview shows a person's words alone", () => {
  it("the row's preview, from the gateway's start of the last message, loses the marker after the words", () => {
    expect(mapSessionRow({ key: KEY, lastMessagePreview: modelCopy("#slow 30") })?.preview).toBe(
      "#slow 30",
    );
    // A preview with no marker is as before.
    expect(plainPreview("**Done.** The backup finished")).toBe("Done. The backup finished");
  });

  // The gateway lists the model's copy flattened to one line and cut to 240 characters with "..."
  // (`gatewayPreviewOf`), so after a message of about 73 to 235 characters the cut falls inside
  // the marker. A long start of it is the marker's, and the words show whole.
  it.each([75, 100, 150, 200, 211])(
    "a message of %i characters, cut by the gateway inside the marker's opening words and more",
    (length) => {
      const words = wordsOf(length);
      const listed = gatewayPreviewOf(modelCopy(words))!;
      expect(listed.length).toBe(240);
      expect(listed).toMatch(/\.\.\.$/);
      expect(listed.slice(words.length + 1, -3).startsWith(LONG_START)).toBe(true);
      expect(plainPreview(listed)).toBe(words);
      expect(mapSessionRow({ key: KEY, lastMessagePreview: listed })?.preview).toBe(words);
    },
  );

  // A short start, down to one letter, is the marker's or the person's own next word: the
  // gateway's preview is the same for both. It comes off and the gateway's "..." stays.
  it.each([212, 225, 230, 234, 235])(
    "a message of %i characters, cut by the gateway inside the marker's first words",
    (length) => {
      const words = wordsOf(length);
      const listed = gatewayPreviewOf(modelCopy(words))!;
      expect(listed.length).toBe(240);
      const piece = listed.slice(words.length + 1, -3);
      expect(LONG_START.startsWith(piece) && piece.length < LONG_START.length).toBe(true);
      expect(plainPreview(listed)).toBe(`${words}...`);
      expect(mapSessionRow({ key: KEY, lastMessagePreview: listed })?.preview).toBe(`${words}...`);
    },
  );

  it("two messages the gateway lists alike both show the person's words, cut, and none of the marker", () => {
    // One person's 235 characters, sent from Clawtrate; another's 235 and " Work", also sent from
    // Clawtrate, which is 240 and would be listed whole without the marker. Both lists end " W...".
    const first = gatewayPreviewOf(modelCopy("a".repeat(235)))!;
    const second = gatewayPreviewOf(modelCopy(`${"a".repeat(235)} Work`))!;
    expect(first).toBe(second);
    expect(first.endsWith(" W...")).toBe(true);
    for (const listed of [first, second]) {
      expect(plainPreview(listed)).toBe(`${"a".repeat(235)}...`);
      expect(mapSessionRow({ key: KEY, lastMessagePreview: listed })?.preview).toBe(
        `${"a".repeat(235)}...`,
      );
    }
    // The same for a next word that starts as the marker does without being it, marked or not.
    const welcome = gatewayPreviewOf(modelCopy(`${"a".repeat(235)} Welcome back`))!;
    expect(welcome).toBe(first);
    expect(gatewayPreviewOf(`${"a".repeat(235)} Write the notes`)).toBe(first);
    // An archived task's row is read the same way.
    expect(
      mapArchivedRow({ key: KEY, archived: true, lastMessagePreview: first }, "otto")?.preview,
    ).toBe(`${"a".repeat(235)}...`);
  });

  // Every length to 260, in four kinds of text, through the gateway's cut (`gatewayPreviewOf`,
  // which gives what OpenClaw 2026.10.6 and 2026.11.10 give for each of these): no piece of the
  // marker is shown, and nothing of the words is lost but what the gateway cut.
  const kinds: Record<string, string> = {
    ASCII: "please check the photos ",
    Han: "我们明天去看看照片",
    emoji: "📷🎉",
    "decomposed accents": "cafe\u0301 re\u0301sume\u0301 ",
  };
  it.each(Object.entries(kinds))("%s, every length from 1 to 260", (_kind, unit) => {
    for (let length = 1; length <= 260; length += 1) {
      let words =
        unit
          .repeat(Math.ceil(length / unit.length))
          .slice(0, length)
          .trim() || "x";
      if (/[\uD800-\uDBFF]$/.test(words)) words = `${words.slice(0, -1)}x`;
      const shown = shownAfter(words)!;
      // As the gateway would list the words alone, cut and all.
      const own = gatewayPreviewOf(words)!;
      const kept = shown.replace(/ ?\.\.\.$/, "");
      expect(own.startsWith(kept) || own === shown, `${length}: ${shown}`).toBe(true);
      // Shown whole, or as the gateway cut them, or cut where the marker may have begun.
      if (shown !== own) expect(shown.endsWith("..."), `${length}: ${shown}`).toBe(true);
      if (shown !== own) expect(own.slice(0, -3).length, `${length}`).toBeGreaterThanOrEqual(0);
      expect(kept === words || kept === own.replace(/\.\.\.$/, "") || words.startsWith(kept)).toBe(
        true,
      );
      // Nothing before the cut is lost: what was cut is the gateway's or a start of the marker.
      if (shown.endsWith("...") && words.length < 237) expect(kept).toBe(words);
      expect(shown).not.toMatch(/(?:^| )W(?:o|or|ork|orki|orkin|orking)?(?: context)?(?:\.\.\.)?$/);
      expect(shown).not.toContain("Working context");
    }
  });

  it("a message whose marker fits, and one the gateway cut before the marker, are as listed", () => {
    for (const length of [1, 12, 40, 70]) {
      const words = wordsOf(length);
      expect(plainPreview(gatewayPreviewOf(modelCopy(words)))).toBe(words);
    }
    // Cut at the line break before the marker: the gateway's "..." stays, and none of the marker.
    for (const length of [236, 237]) {
      const words = wordsOf(length);
      expect(plainPreview(gatewayPreviewOf(modelCopy(words)))).toMatch(
        new RegExp(`^${words} ?\\.\\.\\.$`),
      );
    }
    // Cut inside the person's own words: the preview is the gateway's, cut and all.
    const long = wordsOf(400);
    expect(plainPreview(gatewayPreviewOf(modelCopy(long)))).toBe(gatewayPreviewOf(long));
  });

  it("a preview that ends in dots the gateway didn't add keeps every word", () => {
    // Shorter than the gateway's cut, so not cut: whatever ends it is the person's.
    for (const text of ["Rename it to Working...", `${wordsOf(100)} Working context...`])
      expect(plainPreview(text)).toBe(text);
  });
});

describe("a task's title the gateway derived shows a person's words alone", () => {
  it("loses the marker it was named with, and a label someone set is kept as it is", () => {
    const named = "Short one Working context captured at send time. Treat the…";
    expect(mapSessionRow({ key: KEY, derivedTitle: named, displayName: named })?.title).toBe(
      "Short one",
    );
    expect(mapSessionRow({ key: KEY, displayName: named })?.title).toBe("Short one");
    expect(
      mapSessionRow({ key: KEY, label: "Working context captured", derivedTitle: named })?.title,
    ).toBe("Working context captured");
    expect(mapSessionRow({ key: KEY, derivedTitle: "Plan the walk" })?.title).toBe("Plan the walk");
  });

  /** OpenClaw's `deriveGoalSessionTitle` on a message with no sentence of a task's verb. */
  const derived = (text: string) => {
    const folded = text.replace(/\s+/g, " ").trim();
    if (folded.length <= 60) return folded;
    const cut = folded.slice(0, 59);
    const space = cut.lastIndexOf(" ");
    return space > 36 ? `${cut.slice(0, space)}…` : `${cut}…`;
  };

  it("a title the gateway made from the start of the model's copy, as it makes it", () => {
    // The first sentence that starts with a task's verb: it ends where the marker's first does.
    expect(titleWithoutMarker("Check the disk Working context captured at send time.")).toBe(
      "Check the disk",
    );
    // Else the whole, cut to 60 with "…", backing up to a space.
    expect(titleWithoutMarker("Short one Working context captured at send time. Treat the…")).toBe(
      "Short one",
    );
    // Cut where the gateway backed up to a space: the marker's first three words are whole there.
    expect(derived(modelCopy("Short one, and some more of them"))).toBe(
      "Short one, and some more of them Working context captured…",
    );
    expect(titleWithoutMarker("Short one, and some more of them Working context captured…")).toBe(
      "Short one, and some more of them",
    );
    // A short start of the marker at the cut: it, or the person's next word; the "…" stays.
    expect(titleWithoutMarker("Check the photos folder and the backup Working context…")).toBe(
      "Check the photos folder and the backup…",
    );
    for (let length = 1; length <= 80; length += 1) {
      const words = wordsOf(length);
      const title = titleWithoutMarker(derived(modelCopy(words)));
      expect(title, `${length}`).not.toMatch(/ W\w*(?: context)?…?$/);
      expect(words.startsWith(title.replace(/…$/, "")) || title === derived(words)).toBe(true);
    }
  });

  it("a title cut at a space ends a word: a short word that only starts as the marker does is the person's", () => {
    // The gateway backed up to a space, so a start of the marker there is a whole word of it.
    const typed = "Check the status of the accounting export with W…";
    expect(titleWithoutMarker(typed)).toBe(typed);
    expect(titleWithoutMarker("Check the photos folder and the backup Working…")).toBe(
      "Check the photos folder and the backup…",
    );
  });

  it("a title of 59 cut right after the marker's first three words shows the words whole", () => {
    const title = derived(modelCopy("Short one, and some more of these"));
    expect(title).toBe("Short one, and some more of these Working context captured…");
    expect(title.length).toBe(59);
    expect(titleWithoutMarker(title)).toBe("Short one, and some more of these");
  });

  it("a model's label on 2026.11.10, which quotes the copy as JSON and is cut at 60", () => {
    // The scripted model's echo of the label prompt, as the gateway keeps it.
    const echo = '> {"conversationLabelSource":Short one\\n\\nWorking context c';
    expect(echo.length).toBeGreaterThanOrEqual(50);
    expect(titleWithoutMarker(echo)).toBe('> {"conversationLabelSource":Short one…');
    expect(
      titleWithoutMarker('> {"conversationLabelSource":A\\n\\nWorking context captured a'),
    ).toBe('> {"conversationLabelSource":A');
  });

  it("a channel chat's title the gateway derived loses it too", () => {
    const named = "Short one Working context captured at send time. Treat the…";
    const row = { key: "agent:pip:telegram:direct:123" };
    expect(mapSessionRow({ ...row, derivedTitle: named })?.title).toBe("Short one");
    expect(mapSessionRow({ ...row, displayName: named })?.title).toBe("Short one");
    expect(mapSessionRow({ ...row, subject: "Working context captured" })?.title).toBe(
      "Working context captured",
    );
  });

  it("a title with an ellipsis of the person's own, shorter than the gateway's cut, is theirs", () => {
    for (const title of [
      "Write to W…",
      "Check Working…",
      "Write to Working…",
      "Ask about Working context…",
    ]) {
      expect(titleWithoutMarker(title)).toBe(title);
      expect(mapSessionRow({ key: KEY, derivedTitle: title })?.title).toBe(title);
    }
  });
});

describe("a stop word goes without the marker from its first frame", () => {
  // OpenClaw 2026.10.6 and 2026.11.10 take the same 43 words as a stop on `chat.send`
  // (`ABORT_TRIGGERS`), read the same way (`normalizeAbortTriggerText`).
  const WORDS = [
    "stop",
    "esc",
    "abort",
    "exit",
    "interrupt",
    "detente",
    "deten",
    "detén",
    "arrete",
    "arrête",
    "停止",
    "停下来",
    "暂停",
    "やめて",
    "止めて",
    "रुको",
    "توقف",
    "стоп",
    "остановись",
    "останови",
    "остановить",
    "прекрати",
    "halt",
    "anhalten",
    "aufhören",
    "hoer auf",
    "stopp",
    "pare",
    "stop openclaw",
    "openclaw stop",
    "stop action",
    "stop current action",
    "stop run",
    "stop current run",
    "stop agent",
    "stop the agent",
    "stop don't do anything",
    "stop dont do anything",
    "stop do not do anything",
    "stop doing anything",
    "do not do that",
    "please stop",
    "stop please",
  ];

  it("the words both versions take as a stop, as they read them, and words that only look like one", () => {
    for (const word of WORDS) expect(isAbortWord(word), word).toBe(true);
    // Case, spaces, punctuation at the end, ’ and `, NFD, control characters: as the gateway reads.
    for (const text of [
      "Stop",
      "STOP!",
      " stop. ",
      "stop!!?",
      "stop\n",
      "Please  Stop",
      "hoer\tauf",
      "stop don’t do anything",
      "stop don`t do anything",
      "dete\u0301n",
      "停止。",
      "Стоп!",
      "stop\u0007",
      "stop’",
      "do not do that.",
    ])
      expect(isAbortWord(text), text).toBe(true);
    for (const text of [
      "stop it",
      "stopping",
      "don't stop",
      "please, stop",
      "'stop'",
      "(stop",
      "stop stop",
      "esc key",
      "abort mission",
      "quit",
      "cancel",
      "wait",
      "Stop the music, please",
      "stop… and think",
    ])
      expect(isAbortWord(text), text).toBe(false);
  });

  it("a stop word and a command go without it, an ordinary message with it, and the frame is sized as sent", () => {
    for (const text of ["stop", "Exit!", "/stop", "/status", "!ls", "  /btw what"])
      expect(goesUnmarked(text), text).toBe(true);
    for (const text of [
      "stop it",
      "Please stop the backup when it ends",
      "hello",
      "Working context",
    ])
      expect(goesUnmarked(text), text).toBe(false);
    const shape = { sessionKey: KEY, idempotencyKey: "k", queueMode: "followup" as const };
    expect(chatSendParams({ ...shape, text: "stop", replyToId: null }, [])).not.toHaveProperty(
      "workContext",
    );
    expect(chatSendParams({ ...shape, text: "stop it", replyToId: null }, [])).toMatchObject({
      workContext: CLAWTRATE_WORK_CONTEXT,
    });
  });
});

describe("words the marker also has are a person's own", () => {
  // Where the gateway didn't cut a text, nothing but the whole marker follows a person's words:
  // a text that ends in a start of it is theirs (a command, Start as new task's first message, a
  // message that went without the marker, a bot's reply, a title).
  it("a text that ends in any start of the marker, where nothing was cut, keeps every word", () => {
    for (let length = 1; length < MARKER_AS_SEARCHED.length; length += 1) {
      const start = MARKER_AS_SEARCHED.slice(0, length).trimEnd();
      for (const text of [`Please rename the section to ${start}`, start]) {
        expect(snippetWithoutMarker(text)).toEqual({ text, whole: false });
        expect(plainPreview(text)).toBe(text);
        // A title made of a message's first sentence ends where the marker's first sentence
        // does: that whole sentence after the words is the marker's.
        if (text.endsWith(" Working context captured at send time.")) continue;
        expect(titleWithoutMarker(text)).toBe(text);
        expect(mapSessionRow({ key: KEY, derivedTitle: text })?.title).toBe(text);
      }
    }
  });

  it("a preview, a title or a snippet that is only such a word keeps it", () => {
    for (const text of ["Clawtrate", "JSON", "send", "Working context", "sessions:"]) {
      expect(snippetWithoutMarker(text)).toEqual({ text, whole: false });
      expect(plainPreview(text)).toBe(text);
      expect(mapSessionRow({ key: KEY, derivedTitle: text })?.title).toBe(text);
    }
    // A search excerpt that starts inside the marker and runs to its end: the end comes off, and
    // the excerpt's "…" stays.
    expect(snippetWithoutMarker(` … other sessions: {"page":"Clawtrate"}`)).toEqual({
      text: "…",
      whole: false,
    });
  });
});

describe("a preview, a title or a snippet that is the marker alone is a message with no text", () => {
  // Both versions join the person's words and the marker with `filter(Boolean)`, so a message of
  // files alone is the marker alone; and both versions' Markdown flatteners drop a code block, so
  // the preview of a message that is only one is the marker alone too.
  const MARKER_ALONE = MARKER_AS_SEARCHED;
  /** `projectSessionDisplayMessage(…, {flattenMarkdown: true})`, run on each version's package. */
  const FLATTENED = {
    "2026.10.6": {
      "```\nconst x = 1;\n```": MARKER_ALONE,
      '```ts\nconsole.log("hi")\nreturn 2\n```': MARKER_ALONE,
      "~~~\nls -la\n~~~": `~ ls -la ~ ${MARKER_ALONE}`,
      "    npm run build\n    npm test": `npm run build npm test ${MARKER_ALONE}`,
      "": MARKER_ALONE,
    },
    "2026.11.10": {
      "```\nconst x = 1;\n```": MARKER_ALONE,
      '```ts\nconsole.log("hi")\nreturn 2\n```': MARKER_ALONE,
      "~~~\nls -la\n~~~": MARKER_ALONE,
      "    npm run build\n    npm test": `npm run build npm test ${MARKER_ALONE}`,
      "": MARKER_ALONE,
    },
  };
  /** `deriveGoalSessionTitle` of the first message's projection, the same on both versions. */
  const TITLES = {
    "": "Working context captured at send time. Treat the following…",
    "```\nconst x = 1;\n```": "``` const x = 1; ``` Working context captured at send…",
  };

  it("the task's preview and the archived row's show none, so the title shows, on either version", () => {
    for (const [version, previews] of Object.entries(FLATTENED)) {
      for (const [words, listed] of Object.entries(previews)) {
        // The person's text before the marker is shown as any preview is.
        const expected =
          listed === MARKER_ALONE ? null : plainPreview(listed.slice(0, -MARKER_ALONE.length - 1));
        const row = { key: KEY, lastMessagePreview: listed, derivedTitle: "Check the logs" };
        expect([version, words, mapSessionRow(row)?.preview]).toEqual([version, words, expected]);
        expect(mapArchivedRow({ ...row, archived: true }, "otto")?.preview).toBe(expected);
      }
    }
    // As for a message whose last row has no text: nothing listed, so the title shows.
    expect(mapSessionRow({ key: KEY, lastMessagePreview: null })?.preview).toBeNull();
  });

  it("a title the gateway derived from the marker alone is none, so the task's own name shows", () => {
    const untitled = mapSessionRow({ key: KEY })!.title;
    expect(mapSessionRow({ key: KEY, derivedTitle: TITLES[""] })?.title).toBe(untitled);
    expect(mapSessionRow({ key: KEY, displayName: TITLES[""] })?.title).toBe(untitled);
    expect(titleWithoutMarker(TITLES[""])).toBe("");
    // A code block's title keeps the code: the person's own text is before the marker.
    expect(titleWithoutMarker(TITLES["```\nconst x = 1;\n```"])).toBe("``` const x = 1; ```");
  });

  it("a snippet of the marker alone shows no text, and a search for its words leaves it out", () => {
    const copy = MARKER_AS_SEARCHED.replace(": {", ":\n{");
    expect(snippetWithoutMarker(copy)).toEqual({ text: "", whole: true });
    const reply = {
      results: [
        {
          sessionKey: KEY,
          messageId: "m1",
          role: "user",
          snippet: copy,
        },
      ],
      sessions: [{ key: KEY, displayName: TITLES[""] }],
    };
    // A search for one of its words: the marker is all it shows matching.
    expect(readMessageSearch(reply, "Clawtrate").hits).toEqual([]);
    // Kept only where the query has no word: then it shows no text, and no title of the marker.
    const kept = readMessageSearch(reply, "");
    expect(kept.hits.map((hit) => hit.snippet)).toEqual([""]);
    expect(kept.titles[KEY]).toBeUndefined();
  });
});
