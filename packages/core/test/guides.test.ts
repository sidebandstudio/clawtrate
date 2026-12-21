// Clawtrate's guides as a marked section in a bot's AGENTS.md (#532, #544, #628, #795): render,
// find and keep current; each bot's state; Clawtrate's own pass, with nothing asked and no
// switch; and the client's guards.
import { describe, expect, it } from "vitest";
import { sha256Hex, utf8Bytes } from "../src/bytes.ts";
import { VOICE_GUIDE, WHERE_GUIDE } from "../src/guide-text.ts";
import {
  findSection,
  GUIDES_NOTICE,
  GUIDES_SECTION,
  GUIDES_TEXT,
  GUIDES_VERSION,
  guideReading,
  SECTION_FIRST_LINES,
  SECTION_LAST_LINES,
  withSection,
} from "../src/guides.ts";
import { THREAD_LINK_PREFIX } from "../src/thread-link.ts";
import { PUBLISHED_SECTIONS } from "./guides-published.ts";

const hash = (text: string) => sha256Hex(utf8Bytes(text));
/** What the section adds to each prompt, with the blank line after it. */
const GUIDES_SIZE = GUIDES_SECTION.length + 1;
const BOT_FILE = "# AGENTS.md\n\nYou help with the house.\n- Be brief.\n";
const END_LINE = "<!-- clawtrate:guides end -->\n";

/** A section of another version, as a build of Clawtrate writes it: its marker's hash matches. */
function sectionOf(version: number, text: string) {
  const inner = `${GUIDES_NOTICE}\n${text}`;
  return `<!-- clawtrate:guides begin v${version} sha256=${hash(inner)} -->\n${inner}${END_LINE}`;
}
const olderSection = (text = "## An older guide\n") => sectionOf(0, text);
/** A section a later build writes, on another of the person's devices. */
const newerSection = (text = "## A newer guide\n") => sectionOf(GUIDES_VERSION + 1, text);
/** This version's section with a person's or a bot's edit inside its markers. */
const edited = (file = BOT_FILE) => withSection(file).replace("Be warm", "Be cold");

describe("the section", () => {
  it("is the two guides between Clawtrate's markers, says changes inside it are replaced, and is bounded", () => {
    const lines = GUIDES_SECTION.split("\n");
    expect(lines[0]).toMatch(/^<!-- clawtrate:guides begin v10 sha256=[a-f0-9]{64} -->$/);
    expect(lines[1]).toBe(GUIDES_NOTICE);
    expect(GUIDES_NOTICE).toBe(
      "<!-- Added by Clawtrate, which keeps it current. Changes inside this section are replaced, so edit outside it. -->",
    );
    // Nothing to turn off any more, so the section names no setting.
    expect(GUIDES_SECTION).not.toContain("Turn it off");
    expect(GUIDES_SECTION.endsWith(END_LINE)).toBe(true);
    expect(GUIDES_TEXT).toBe(`${VOICE_GUIDE}\n\n${WHERE_GUIDE}`);
    expect(GUIDES_SECTION.split(VOICE_GUIDE)).toHaveLength(2);
    expect(GUIDES_SECTION.split(WHERE_GUIDE)).toHaveLength(2);
    // It is in every run's prompt: bounded.
    expect(GUIDES_SIZE).toBe(6_647);
    // Version 5's paragraph on making a bot took it past 4,100 (#1444), version 6's on drafts
    // past 4,900, version 7's on a linked task past 5,000, version 8's on asking past 5,600,
    // version 9's on pictures past 6,200, and version 10's on a bot's name past 6,600.
    expect(GUIDES_SIZE).toBeLessThanOrEqual(6_700);
  });

  it("is added at the top, and every other byte of the file stays as it was", () => {
    for (const before of [
      BOT_FILE,
      "",
      "\n",
      "\nstarts blank",
      "no newline at end",
      "a\r\nb\r\n",
    ]) {
      const added = withSection(before);
      expect(added).toBe(`${GUIDES_SECTION}\n${before}`);
      expect(findSection(added)).toMatchObject({ kind: "ours", current: true, start: 0 });
      // Adding again changes nothing.
      expect(withSection(added)).toBe(added);
    }
    // A byte-order mark stays first: the section goes right after it.
    for (const before of ["\uFEFF# Otto\n", "\uFEFF"]) {
      const added = withSection(before);
      expect(added).toBe(`\uFEFF${GUIDES_SECTION}\n${before.slice(1)}`);
      expect(findSection(added)).toMatchObject({ kind: "ours", current: true, start: 1 });
    }
  });

  it("writes over an older version, or an edit inside its markers, and nothing outside them", () => {
    const below = "\nThe person's own rules.\n- Keep these.\n";
    for (const span of [olderSection(), edited("").slice(0, -1)]) {
      const file = `${span}${below}`;
      expect(withSection(file)).toBe(`${GUIDES_SECTION}${below}`);
      expect(withSection(`\uFEFF${file}`)).toBe(`\uFEFF${GUIDES_SECTION}${below}`);
    }
    expect(findSection(edited())).toMatchObject({ kind: "changed", replaceable: true, start: 0 });
  });

  it("never writes an older version over a newer one, intact or edited", () => {
    // A later build on another device wrote it: this build leaves it, so the two never take turns.
    for (const file of [
      newerSection() + BOT_FILE,
      newerSection().replace("A newer guide", "An edited guide") + BOT_FILE,
    ]) {
      expect(withSection(file)).toBe(file);
      expect(withSection(`\uFEFF${file}`)).toBe(`\uFEFF${file}`);
    }
    expect(findSection(newerSection())).toMatchObject({ kind: "ours", current: true });
    expect(findSection(newerSection().replace("newer", "edited"))).toMatchObject({
      kind: "changed",
      newer: true,
    });
  });

  it("writes nothing to a file whose markers are out of shape, or whose section isn't at the top", () => {
    const shapes = {
      "the end marker deleted": edited().replace(END_LINE, ""),
      "the begin marker deleted": edited().slice(edited().indexOf("\n") + 1),
      "a quoted end marker below": `${edited()}\nTo turn it off:\n\n\`\`\`\n${END_LINE}\`\`\`\n`,
      "a marker in a code block only": `# Mine\n\n\`\`\`\n${END_LINE}\`\`\`\nMore.\n`,
      "an edited pair lower down": `# Mine\n\n${edited()}`,
      "two sections": `${GUIDES_SECTION}\n${GUIDES_SECTION}`,
      "loose markers":
        "<!-- clawtrate:guides begin v1 -->\nhi\n<!-- clawtrate:guides end -->\nrest\n",
      // The bot deleted its end marker, and the person quotes one in a code block lower down:
      // two markers again, the begin at the top.
      "the end marker deleted, and one quoted below": `${edited().replace(END_LINE, "")}# Mine\nmy rules\nTo remove it, delete down to\n\`\`\`\n${END_LINE}\`\`\`\nmy closing rules\n`,
      // Longer than Clawtrate's own text could make it: the span may hold the person's text.
      "a section longer than its bound": withSection(BOT_FILE).replace(
        "Be warm",
        `Be warm${"!".repeat(20_000)}`,
      ),
      // Intact, but moved by a bot or quoted by a person.
      "a section below other text": `# Mine\nmy rules\n\n${GUIDES_SECTION}\nMore.\n`,
      "a quoted section": `# Mine\n\n\`\`\`\n${GUIDES_SECTION}\`\`\`\nMore.\n`,
      "a quoted older section": `# Mine\n\n\`\`\`\n${olderSection()}\`\`\`\nMore.\n`,
    };
    for (const [name, file] of Object.entries(shapes)) {
      expect(findSection(file), name).toMatchObject({ kind: "changed", replaceable: false });
      expect(withSection(file), name).toBe(file);
    }
    // A marker inside other text is not one: only whole lines count.
    expect(findSection("See `<!-- clawtrate:guides begin` in the docs.\n").kind).toBe("none");
  });

  it("writes nothing when it can't tell where its section ends, the person's text below included", () => {
    const rules = "# My own rules\n- Never book anything on Fridays.\n- Ask before spending.\n";
    // The real end marker deleted; the person keeps a literal one further down, in an HTML block.
    const noEnd = edited().replace(END_LINE, "");
    const cases = {
      "a later end marker in a <pre> block": `${noEnd}\n${rules}\n<pre>\n${END_LINE}</pre>\n`,
      "a later end marker on a line of its own": `${noEnd}\n${rules}\n${END_LINE}\nMore of mine.\n`,
      "a quoted end marker, which isn't a marker line": `${noEnd}\n${rules}\n> ${END_LINE}`,
      "a start marker with no end": `${noEnd}\n${rules}`,
      "its first line edited": edited().replace(GUIDES_NOTICE, "<!-- mine now -->") + rules,
      "its last line edited":
        edited().replace("anyone else never does.", "anyone else does.") + rules,
    };
    for (const [name, file] of Object.entries(cases)) {
      expect(findSection(file), name).toMatchObject({ kind: "changed", replaceable: false });
      expect(withSection(file), name).toBe(file);
      expect(file.endsWith(rules) || file.includes(rules), name).toBe(true);
    }
    // Edited in its middle, with its own first and last lines: Clawtrate's, and written over.
    expect(findSection(edited() + rules)).toMatchObject({ kind: "changed", replaceable: true });
    expect(withSection(edited() + rules)).toBe(`${GUIDES_SECTION}\n${BOT_FILE}${rules}`);
  });

  it("knows the first and last line of every section a build has written", () => {
    for (const section of [GUIDES_SECTION, ...PUBLISHED_SECTIONS.map((each) => each.section)]) {
      const inner = section.split("\n").slice(1, -2);
      expect(SECTION_FIRST_LINES).toContain(inner[0]);
      expect(SECTION_LAST_LINES).toContain(inner.at(-1));
    }
  });
});

describe("F-772: the section as a person reads it", () => {
  it("is the guides alone: no markers, no notice, nothing after the end marker", () => {
    const reading = guideReading(`${GUIDES_SECTION}\nThe person's own rules.\n`)!;
    expect(reading).toBe(GUIDES_TEXT.trim());
    expect(reading).not.toContain("<!--");
    expect(reading.startsWith("## How you talk to your person")).toBe(true);
    expect(reading).not.toContain("The person's own rules.");
  });

  it("reads an older section's notice, Windows line breaks and a byte-order mark the same way", () => {
    const older = GUIDES_SECTION.replace(GUIDES_NOTICE, SECTION_FIRST_LINES[1]!);
    expect(guideReading(older)).toBe(GUIDES_TEXT.trim());
    expect(guideReading(`\uFEFF${GUIDES_SECTION.replaceAll("\n", "\r\n")}`)).toBe(
      GUIDES_TEXT.trim(),
    );
  });

  it("gives nothing for a text out of shape, so it is shown as it is", () => {
    const begin = GUIDES_SECTION.split("\n")[0]!;
    expect(
      guideReading("<!-- clawtrate:guides -->\nKeep keys out.\n<!-- /clawtrate:guides -->\n"),
    ).toBeNull();
    expect(guideReading(`${begin}\nNo end marker.\n`)).toBeNull();
    expect(guideReading(`Above it.\n${GUIDES_SECTION}`)).toBeNull();
    expect(guideReading("")).toBeNull();
  });
});

// Every section a released build wrote (guides-published.ts) reads as Clawtrate's own and older,
// so it is brought up to date by itself under the same rules as any write.
describe("the sections earlier builds wrote", () => {
  it("each is pinned, of a lower version, and reads as Clawtrate's own, unedited and older", () => {
    expect(PUBLISHED_SECTIONS.map((each) => each.version)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const { version, pin, section } of PUBLISHED_SECTIONS) {
      expect(section.split("\n")[0]).toMatch(
        new RegExp(`^<!-- clawtrate:guides begin v${version} sha256=${pin}[a-f0-9]{48} -->$`),
      );
      expect(version).toBeLessThan(GUIDES_VERSION);
      expect(findSection(section + BOT_FILE)).toMatchObject({ kind: "ours", current: false });
    }
  });

  it("version 4 adds only one sentence: a start refused for its model is started again on an allowed one", () => {
    const v3 = PUBLISHED_SECTIONS.find((each) => each.version === 3)!.section;
    const sentence =
      " If it's refused because its model isn't allowed, start it again with `model` set to an allowed one.";
    expect(WHERE_GUIDE).toContain(
      `so don't send a link.${sentence} If you only think a task would help, ask first and wait for a yes.`,
    );
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    const v4 = PUBLISHED_SECTIONS.find((each) => each.version === 4)!.section;
    expect(inner(v4).replace(sentence, "")).toBe(inner(v3));
  });

  it("F-628: version 5 adds only the paragraph on making a bot", () => {
    const v4 = PUBLISHED_SECTIONS.find((each) => each.version === 4)!.section;
    const paragraph =
      "**Making a bot.** When your person asks you for a new bot, ask what to call it, then what it's for, each with its own question (`ask_user`). Then write `NEW-BOT.md` at the top of your folder with exactly two lines, `Name: ` and the name, then `Job: ` and what it's for in their words, and nothing else. Clawtrate makes the bot and says so here. Don't make a bot any other way.\n\n";
    expect(WHERE_GUIDE).toContain(paragraph);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    const v5 = PUBLISHED_SECTIONS.find((each) => each.version === 5)!.section;
    expect(inner(v5).replace(paragraph, "")).toBe(inner(v4));
  });

  it("version 6 adds only the paragraph on marking a draft, before the last line", () => {
    const v5 = PUBLISHED_SECTIONS.find((each) => each.version === 5)!.section;
    const paragraph =
      "**Drafts.** When you draft something for your person to send elsewhere, put one draft in a reply, as a block: a line `Draft post for <place>` (or `reply`, `email`, `message`; the place is optional), then for a reply `In reply to <name> (@handle)` and the text it answers as `> ` lines, for an email `To: ` and `Subject: ` lines, for a message a `To: ` line, then the exact text and a line `End draft`, with blank lines between. Keep your own words outside the block.\n\n";
    const v6 = PUBLISHED_SECTIONS.find((each) => each.version === 6)!.section;
    expect(v6).toContain(`${paragraph}Only a message your person sent`);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    expect(inner(v6).replace(paragraph, "")).toBe(inner(v5));
  });

  it("version 7 adds only the paragraph on a task the person links, which reads its escapes", () => {
    const v6 = PUBLISHED_SECTIONS.find((each) => each.version === 6)!.section;
    const paragraph =
      "**Linked tasks.** In a `clawtrate://thread/<gateway>/<key>` link, `<key>` with its `%XX` escapes decoded (`%20` is a space) is a session key: read it with `sessions_history`. If that's refused or the session is gone, say so.\n\n";
    expect(WHERE_GUIDE).toContain(paragraph);
    // The link it names is the one Clawtrate writes.
    expect(paragraph).toContain(THREAD_LINK_PREFIX);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    const v7 = PUBLISHED_SECTIONS.find((each) => each.version === 7)!.section;
    expect(inner(v7).replace(paragraph, "")).toBe(inner(v6));
  });

  it("version 8 adds only the paragraph on asking: the hour, the two kinds, two answers", () => {
    const v7 = PUBLISHED_SECTIONS.find((each) => each.version === 7)!.section;
    const paragraph =
      "**Asking your person.** Every `ask_user` call sets `timeoutSeconds: 3600` and offers two or more answers. Start an `id` with `needs_` if you can't go on without the answer (goes out, costs, deletes, can't be undone, no safe default): with no answer, whatever the tool says, do nothing more on it, say you're waiting and stop; don't re-ask. Otherwise use `default_`, first option being what you'll do; with no answer, do it and say so. A later message starting `About your question` is their answer; a skip means do nothing that needed it.\n\n";
    expect(WHERE_GUIDE).toContain(`${paragraph}Only a message your person sent`);
    expect(paragraph.trim().length).toBeLessThanOrEqual(540);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    const v8 = PUBLISHED_SECTIONS.find((each) => each.version === 8)!.section;
    expect(inner(v8).replace(paragraph, "")).toBe(inner(v7));
  });

  it("version 9 adds only the paragraph on pictures, beside Drafts: make one as a PNG, and send it with a bare MEDIA: line", () => {
    const v8 = PUBLISHED_SECTIONS.find((each) => each.version === 8)!.section;
    const paragraph =
      "**Pictures.** When your person asks for a picture, an image, a diagram or a chart, make one and send it. Don't answer with text instead. For anything with exact words or numbers, like a table, a timeline or a map of how things connect, draw it with code as a PNG so every word comes out right. Use image generation only for pictures that need no exact words. To send a picture you drew, save it in your folder and make the last line of your reply MEDIA: followed by its path, such as MEDIA:./table.png, with nothing else on that line and no formatting around it. If you can't make one, say why in one line.\n\n";
    const v9 = PUBLISHED_SECTIONS.find((each) => each.version === 9)!.section;
    expect(v9).toContain(
      `End draft\`, with blank lines between. Keep your own words outside the block.\n\n${paragraph}**Asking your person.**`,
    );
    // OpenClaw reads the line only when it is bare: no backtick, bold or quote around it, so a bot
    // copying the guide can't wrap it (the desk's ruling).
    expect(paragraph).toContain(" MEDIA:./table.png, ");
    expect(paragraph).not.toMatch(/[`*"]MEDIA:|MEDIA:[^ ,]*[`*"]/);
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    expect(inner(v9).replace(paragraph, "")).toBe(inner(v8));
  });

  it("F-552: version 10 adds only the paragraph on a bot's name, beside making a bot", () => {
    const v9 = PUBLISHED_SECTIONS.find((each) => each.version === 9)!.section;
    const paragraph =
      "**Your name.** When your person gives you a new name, change only the `- Name:` line of your `IDENTITY.md`. Clawtrate renames you after your turn and shows your person an Undo; there is nothing for them to confirm. If your name doesn't change, say so in one line. Don't change the gateway's settings for it, and don't search the computer for why.\n\n";
    expect(WHERE_GUIDE).toContain(
      `Don't make a bot any other way.\n\n${paragraph}**Linked tasks.**`,
    );
    const inner = (section: string) => section.split("\n").slice(1).join("\n");
    expect(inner(GUIDES_SECTION).replace(paragraph, "")).toBe(inner(v9));
  });
});
