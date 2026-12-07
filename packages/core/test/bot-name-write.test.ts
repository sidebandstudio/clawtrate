// A bot's name written into its own IDENTITY.md (#1646, F-026, F-038, F-552): only the Name's
// value changes, every other byte as the bot wrote it, read as both OpenClaw 2026.10.6 and
// 2026.11.10 read it (`identity-file.ts`, `parseIdentityMarkdown`: any line labelled Name, list
// marker and emphasis aside, the last with a value that isn't a placeholder).

import { describe, expect, it } from "vitest";
import {
  fileName,
  fileRead,
  withName,
  writeName,
  type NameWriteContext,
} from "../src/bot-name-write.ts";
import { sha256Hex, utf8Bytes } from "../src/bytes.ts";

const PICTURE = `data:image/png;base64,${"A".repeat(64)}`;
/** A file a bot wrote itself: CRLF, a byte-order mark, a bold Name, its own Theme, Emoji, Avatar. */
const AUTHORED = `\uFEFF# IDENTITY.md\r\n\r\n- **Name:** Vale\r\n- Theme: tidy\r\n- Emoji: 🦀\r\n- Avatar: ${PICTURE}\r\n\r\nI keep notes.`;

const named = (content: string, name: string) => {
  const next = withName(content, name);
  if ("refused" in next) throw new Error(next.refused);
  return next.content;
};

describe("#1646: only the Name's value changes", () => {
  it("F-038: a bot-written file keeps every byte outside the Name: the mark, CRLF, emphasis, Theme, Emoji, a data-URL Avatar and no newline at its end", () => {
    const next = named(AUTHORED, "Juniper");
    expect(next).toBe(AUTHORED.replace("- **Name:** Vale", "- **Name:** Juniper"));
    expect(fileName(next)).toBe("Juniper");
  });

  it("F-038: a plain label, an emphasised value, a placeholder and an empty bold label each keep the line's form", () => {
    expect(named("- Name: Vale\n", "Juniper")).toBe("- Name: Juniper\n");
    expect(named("Name: Vale\n", "Juniper")).toBe("Name: Juniper\n");
    expect(named("- Name: **Vale**  \n", "Juniper")).toBe("- Name: **Juniper**  \n");
    expect(named("- Name: _(pick something you like)_\n", "Juniper")).toBe("- Name: _Juniper_\n");
    // The template's own form: an empty bold label, its placeholder on the next line.
    expect(named("- **Name:**\n  _(pick something you like)_\n", "Juniper")).toBe(
      "- **Name:** Juniper\n  _(pick something you like)_\n",
    );
  });

  it("F-038: an independent avatar path and other lines are never touched", () => {
    const file = "- **Name:** Vale\n- **Avatar:** avatars/me.png\n- Vibe: warm\n";
    expect(named(file, "Juniper")).toBe(
      "- **Name:** Juniper\n- **Avatar:** avatars/me.png\n- Vibe: warm\n",
    );
  });

  it("F-038: with no Name line, one is added where the gateway adds one, the rest kept", () => {
    expect(named("- Theme: tidy\r\n- Emoji: 🦀\r\nNotes", "Juniper")).toBe(
      "- Theme: tidy\r\n- Emoji: 🦀\r\n- **Name:** Juniper\r\nNotes",
    );
    expect(named("# Me\n\nNotes\n", "Juniper")).toBe("# Me\n\n- **Name:** Juniper\nNotes\n");
    expect(named("\uFEFFNotes", "Juniper")).toBe("\uFEFF- **Name:** Juniper\nNotes");
    expect(named("- Emoji: 🦀", "Juniper")).toBe("- Emoji: 🦀\n- **Name:** Juniper");
    // A missing or empty file: the one line.
    expect(named("", "Juniper")).toBe("- **Name:** Juniper\n");
  });

  it("F-038: a file that names a Name twice is refused, not rewritten", () => {
    expect(withName("- Name: Vale\n- **Name:** Pip\n", "Juniper")).toEqual({
      refused: "duplicate",
    });
    expect(withName("- Name: (not set yet)\nName: Vale\n", "Juniper")).toEqual({
      refused: "duplicate",
    });
  });

  it("F-038: a name the gateway wouldn't read back from the file is refused", () => {
    expect(withName("- Name: Vale\n", "not set yet")).toEqual({ refused: "unrepresentable" });
    expect(withName("- Name: Vale\n", "Pick something you like")).toEqual({
      refused: "unrepresentable",
    });
  });
});

describe("#1646: the file as the gateway answered it", () => {
  const answer = (content: string, hash = sha256Hex(utf8Bytes(content))) => ({
    workspace: "/w/pip",
    file: { missing: false, content, hash },
  });

  it("F-038: a read whose text hashes back to the gateway's hash is kept whole, its mark included", () => {
    expect(fileRead(answer(AUTHORED))).toEqual({
      kind: "file",
      content: AUTHORED,
      hash: sha256Hex(utf8Bytes(AUTHORED)),
      workspace: "/w/pip",
    });
  });

  it("F-038: a malformed read (text decoded with replacement characters, a missing or odd hash) is unreadable", () => {
    // OpenClaw's local read decodes invalid UTF-8 as U+FFFD: the hash is of the bytes on disk.
    const onDisk = sha256Hex(new Uint8Array([0x2d, 0x20, 0xff]));
    expect(fileRead(answer("- �", onDisk))).toEqual({ kind: "unreadable" });
    expect(fileRead({ file: { content: "- Name: Vale\n" } })).toEqual({ kind: "unreadable" });
    expect(fileRead({ file: { content: "- Name: Vale\n", hash: "zz" } })).toEqual({
      kind: "unreadable",
    });
  });

  it("F-038: only the gateway's explicit missing answer is a missing file", () => {
    expect(fileRead({ workspace: "/w/pip", file: { missing: true } })).toEqual({
      kind: "missing",
      workspace: "/w/pip",
    });
    expect(fileRead({})).toEqual({ kind: "unreadable" });
  });
});

describe("an entry that isn't a map is no entry", () => {
  for (const [kind, value] of [
    ["a list", ["kept", { identity: { name: "Otto" } }]],
    ["a string", "inherit"],
  ] as const)
    it(`refuses a rename of a bot whose entry is ${kind}, and sends no config.patch`, async () => {
      const sent: string[] = [];
      const ctx: NameWriteContext = {
        request: async (method) => {
          sent.push(method);
          if (method === "config.get")
            return { hash: "h1", config: { agents: { entries: { otto: value } } } };
          throw new Error(`unexpected ${method}`);
        },
        mayWrite: () => true,
        certainRefusal: () => true,
        expectedWorkspace: () => false,
        takeRead: () => () => {},
        filed: async () => {},
      };
      expect(await writeName(ctx, "otto", "Ottoline", () => false, false)).toEqual({
        kind: "refused",
        reason: "no-entry",
      });
      expect(sent).toEqual(["config.get"]);
    });
});
