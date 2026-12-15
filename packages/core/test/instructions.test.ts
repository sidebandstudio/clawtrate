// A bot's instructions in its settings (F-040): AGENTS.md and SOUL.md, read with agents.files.get
// and saved one file at a time held to the hash each was read with. The answers are as development
// gateways gave them on OpenClaw 2026.10.6 and 2026.11.12: `{agentId, workspace, file: {name, path,
// missing, size, updatedAtMs, hash, content}}`, a held write of a changed file refused with
// 'agent file "AGENTS.md" changed since it was read', and a read-only connection refused with
// "missing scope: operator.admin".

import { describe, expect, it } from "vitest";
import { sha256Hex, utf8Bytes } from "../src/bytes.ts";
import { GUIDES_NOTICE, GUIDES_SECTION, withSection } from "../src/guides.ts";
import {
  instructionContent,
  instructionOf,
  instructionsTooLong,
  instructionTooLongError,
  MAX_INSTRUCTION_EDIT_BYTES,
  readInstructions,
  writeInstruction,
} from "../src/instructions.ts";

const hash = (text: string) => sha256Hex(utf8Bytes(text));
const refused = (message: string) => Object.assign(new Error(message), { certain: true });

function gateway(files: Record<string, string | null>) {
  const state = {
    files: { ...files },
    sets: [] as Array<Record<string, unknown>>,
    /** How the next set ends: written, refused for scope, or written with its answer lost. */
    next: "ok" as "ok" | "scope" | "lost" | "dropped",
    /** Runs before the next set compares: another writer, say. */
    meddle: null as null | (() => void),
    /** The connection is no longer the one the page's bot list was read on. */
    moved: false,
    gets: 0,
  };
  const request = async (method: string, raw: unknown) => {
    const params = raw as Record<string, unknown>;
    const name = String(params.name);
    if (method === "agents.files.get") {
      state.gets += 1;
      const content = state.files[name] ?? null;
      return {
        agentId: params.agentId,
        workspace: "/srv/claw/workspace-pip",
        file:
          content === null
            ? { name, path: `/srv/claw/workspace-pip/${name}`, missing: true }
            : {
                name,
                path: `/srv/claw/workspace-pip/${name}`,
                missing: false,
                size: content.length,
                updatedAtMs: 1_795_000_000_000,
                hash: hash(content),
                content,
              },
      };
    }
    if (method === "agents.files.set") {
      state.sets.push(params);
      state.meddle?.();
      state.meddle = null;
      if (state.next === "scope") throw refused("missing scope: operator.admin");
      if (state.next === "dropped") throw new Error("no answer");
      const now = state.files[name] ?? null;
      const held =
        params.expectedMissing === true
          ? now === null
          : now !== null && hash(now) === params.expectedHash;
      if (!held) throw refused(`agent file "${name}" changed since it was read`);
      state.files[name] = String(params.content);
      if (state.next === "lost") throw new Error("no answer");
      return { ok: true };
    }
    throw new Error(`unexpected ${method}`);
  };
  const options = {
    certainRefusal: (error: unknown) => (error as { certain?: boolean }).certain === true,
    now: () => 1_795_000_100_000,
    sameConnection: (sent: boolean) => {
      if (state.moved) throw new Error(sent ? "changed after it was sent" : "nothing was sent");
    },
  };
  return { state, request, options };
}

const RULES = "# Pip\n\nBe brief. Ask before deleting anything.\n";
/** The same text with Windows line breaks. */
const crlf = (text: string) => text.replaceAll("\n", "\r\n");
const BOM = "\uFEFF";

describe("F-040: a bot's instructions", () => {
  it("F-040: both files are read; Clawtrate's own section stays out of AGENTS.md's text", async () => {
    const gw = gateway({ "AGENTS.md": withSection(RULES), "SOUL.md": "Warm and plain.\n" });
    const [agents, soul] = await readInstructions(gw.request, "pip");
    expect(agents).toMatchObject({ name: "AGENTS.md", missing: false, text: RULES, lines: 3 });
    expect(agents!.guide.startsWith(GUIDES_SECTION)).toBe(true);
    expect(agents!.hash).toBe(hash(withSection(RULES)));
    expect(soul).toMatchObject({ name: "SOUL.md", text: "Warm and plain.\n", guide: "", lines: 1 });
  });

  it("F-040: a save sends Clawtrate's section as it was read, then the text, held to the hash, and reads it back", async () => {
    const gw = gateway({ "AGENTS.md": withSection(RULES), "SOUL.md": null });
    const [agents] = await readInstructions(gw.request, "pip");
    const text = `${RULES}Answer in English.\n`;
    const saved = await writeInstruction(
      gw.request,
      "pip",
      "AGENTS.md",
      instructionContent(agents!, text),
      agents!.hash,
      gw.options,
    );
    expect(gw.state.sets).toEqual([
      expect.objectContaining({ content: withSection(text), expectedHash: agents!.hash }),
    ]);
    expect(saved).toMatchObject({ outcome: "written", at: 1_795_000_100_000 });
    expect(saved.outcome === "written" && saved.file.text).toBe(text);
  });

  it("F-040: the connection is checked as the save leaves: changed since the page's read, nothing is sent", async () => {
    const gw = gateway({ "AGENTS.md": RULES, "SOUL.md": "Calm.\n" });
    const soul = (await readInstructions(gw.request, "pip"))[1]!;
    gw.state.moved = true;
    await expect(
      writeInstruction(gw.request, "pip", "SOUL.md", "Gentle.\n", soul.hash, gw.options),
    ).rejects.toThrow("nothing was sent");
    expect(gw.state.sets).toEqual([]);
    expect(gw.state.files["SOUL.md"]).toBe("Calm.\n");
  });

  it("F-040: a save's answer that comes after a change of connection isn't taken: nothing is read back or said written", async () => {
    const gw = gateway({ "AGENTS.md": RULES, "SOUL.md": "Calm.\n" });
    const soul = (await readInstructions(gw.request, "pip"))[1]!;
    const reads = gw.state.gets;
    gw.state.meddle = () => (gw.state.moved = true);
    await expect(
      writeInstruction(gw.request, "pip", "SOUL.md", "Gentle.\n", soul.hash, gw.options),
    ).rejects.toThrow("changed after it was sent");
    expect(gw.state.sets).toHaveLength(1);
    expect(gw.state.gets).toBe(reads);
  });

  it("F-040: a file that doesn't exist yet is saved held to its absence", async () => {
    const gw = gateway({ "AGENTS.md": RULES, "SOUL.md": null });
    const soul = (await readInstructions(gw.request, "pip"))[1]!;
    expect(soul).toMatchObject({ missing: true, hash: null, text: "" });
    const saved = await writeInstruction(gw.request, "pip", "SOUL.md", "Calm.\n", null, gw.options);
    expect(gw.state.sets[0]).toMatchObject({ expectedMissing: true });
    expect(gw.state.sets[0]).not.toHaveProperty("expectedHash");
    expect(saved.outcome).toBe("written");
  });

  it("F-040: a file changed elsewhere while it was edited is shown as the gateway has it, and not overwritten", async () => {
    const gw = gateway({ "AGENTS.md": RULES, "SOUL.md": "Warm.\n" });
    const soul = (await readInstructions(gw.request, "pip"))[1]!;
    gw.state.files["SOUL.md"] = "Brisk.\n";
    const saved = await writeInstruction(
      gw.request,
      "pip",
      "SOUL.md",
      "Gentle.\n",
      soul.hash,
      gw.options,
    );
    expect(saved).toMatchObject({ outcome: "changed", file: { text: "Brisk.\n" } });
    expect(gw.state.files["SOUL.md"]).toBe("Brisk.\n");
    // Saving over it is the person's own choice, held to the version now shown.
    const over = await writeInstruction(
      gw.request,
      "pip",
      "SOUL.md",
      "Gentle.\n",
      saved.outcome === "changed" ? saved.file.hash : null,
      gw.options,
    );
    expect(over.outcome).toBe("written");
    expect(gw.state.files["SOUL.md"]).toBe("Gentle.\n");
  });

  it("F-040: a lost answer is settled by reading the file: written when it holds the text sent, unknown when it is as before", async () => {
    const gw = gateway({ "AGENTS.md": RULES, "SOUL.md": "Warm.\n" });
    const soul = (await readInstructions(gw.request, "pip"))[1]!;
    gw.state.next = "lost";
    expect(
      (await writeInstruction(gw.request, "pip", "SOUL.md", "Gentle.\n", soul.hash, gw.options))
        .outcome,
    ).toBe("written");
    gw.state.next = "dropped";
    const again = (await readInstructions(gw.request, "pip"))[1]!;
    expect(
      await writeInstruction(gw.request, "pip", "SOUL.md", "Calm.\n", again.hash, gw.options),
    ).toEqual({ outcome: "unknown", error: "The gateway didn't confirm the save." });
  });

  it("F-040: a refusal for any other reason is said in the gateway's words, and nothing is written", async () => {
    const gw = gateway({ "AGENTS.md": RULES, "SOUL.md": "Warm.\n" });
    const soul = (await readInstructions(gw.request, "pip"))[1]!;
    gw.state.next = "scope";
    await expect(
      writeInstruction(gw.request, "pip", "SOUL.md", "Gentle.\n", soul.hash, gw.options),
    ).rejects.toThrow("missing scope: operator.admin");
    expect(gw.state.files["SOUL.md"]).toBe("Warm.\n");
  });

  it("F-040: a file past its bound is shown cut and not offered for editing; no save can send one", async () => {
    const big = "rule\n".repeat(MAX_INSTRUCTION_EDIT_BYTES / 4);
    const gw = gateway({ "AGENTS.md": big, "SOUL.md": null });
    const [agents] = await readInstructions(gw.request, "pip");
    expect(agents!.tooLong).toBe(true);
    expect(agents!.text.length).toBeLessThan(big.length);
    expect(agents!.lines).toBe(MAX_INSTRUCTION_EDIT_BYTES / 4);
    await expect(
      writeInstruction(gw.request, "pip", "AGENTS.md", big, agents!.hash, gw.options),
    ).rejects.toThrow("These instructions are too long to save. Shorten them by about a fifth.");
    expect(gw.state.sets).toEqual([]);
  });

  it("F-040: oversized instructions report a plain share to shorten by, with no byte count", () => {
    expect(instructionsTooLong(66_000, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them a little.",
    );
    expect(instructionsTooLong(80_000, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them by about a fifth.",
    );
    expect(instructionsTooLong(131_072, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them by about half.",
    );
    expect(instructionsTooLong(360_270, MAX_INSTRUCTION_EDIT_BYTES)).toBe(
      "These instructions are too long to save. Shorten them by about four fifths.",
    );
    for (const bytes of [66_000, 80_000, 131_072, 360_270, 900_000]) {
      const words = instructionsTooLong(bytes, MAX_INSTRUCTION_EDIT_BYTES);
      expect(words).not.toMatch(/\d/);
      expect(words).not.toMatch(/bytes|message/i);
    }
    expect(instructionTooLongError("Short.\n")).toBeNull();
    expect(instructionTooLongError("a".repeat(80_000))).toBe(
      "These instructions are too long to save. Shorten them by about a fifth.",
    );
    // Web bridge frame overhead counts JSON escaping and the command envelope.
    const almostFull = "a".repeat(MAX_INSTRUCTION_EDIT_BYTES - 50);
    expect(instructionTooLongError(almostFull)).toBeNull();
    expect(
      instructionTooLongError(almostFull, {
        botId: "otto",
        name: "AGENTS.md",
        expectedHash: null,
        stamp: { gatewayId: "engine-a", target: 1 },
        limit: MAX_INSTRUCTION_EDIT_BYTES,
      }),
    ).toBe("These instructions are too long to save. Shorten them a little.");
  });

  it("F-040: a section that isn't Clawtrate's intact one stays in the text, as the person's own", async () => {
    const moved = `${RULES}\n${GUIDES_SECTION}`;
    const gw = gateway({ "AGENTS.md": moved, "SOUL.md": null });
    const [agents] = await readInstructions(gw.request, "pip");
    expect(agents).toMatchObject({ guide: "", text: moved });
  });

  it("F-040: an AGENTS.md with Windows line breaks: Clawtrate's intact section stays out of the text, and a save sends its bytes as read", async () => {
    const gw = gateway({ "AGENTS.md": crlf(withSection(RULES)), "SOUL.md": null });
    const [agents] = await readInstructions(gw.request, "pip");
    expect(agents).toMatchObject({
      guide: `${crlf(GUIDES_SECTION)}\r\n`,
      text: crlf(RULES),
      lines: 3,
    });
    // A text field gives back "\n" line breaks: only the person's part changes.
    const text = "# Pip\n\nBe brief.\n";
    const saved = await writeInstruction(
      gw.request,
      "pip",
      "AGENTS.md",
      instructionContent(agents!, text),
      agents!.hash,
      gw.options,
    );
    expect(gw.state.files["AGENTS.md"]).toBe(`${crlf(GUIDES_SECTION)}\r\n${text}`);
    expect(saved.outcome === "written" && saved.file).toMatchObject({ guide: agents!.guide, text });
  });

  it("F-040: a marker line the person wrote below Clawtrate's section stays in their text, and the section stays out", async () => {
    const mine = `${RULES}\n<!-- clawtrate:guides end -->\nQuote it like that.\n`;
    for (const [file, guide, text] of [
      [`${GUIDES_SECTION}\n${mine}`, `${GUIDES_SECTION}\n`, mine],
      [crlf(`${GUIDES_SECTION}\n${mine}`), `${crlf(GUIDES_SECTION)}\r\n`, crlf(mine)],
      [`${BOM}${GUIDES_SECTION}\n${mine}`, `${BOM}${GUIDES_SECTION}\n`, mine],
      [
        `${BOM}${crlf(`${GUIDES_SECTION}\n${mine}`)}`,
        `${BOM}${crlf(GUIDES_SECTION)}\r\n`,
        crlf(mine),
      ],
    ] as const) {
      const gw = gateway({ "AGENTS.md": file, "SOUL.md": null });
      const [agents] = await readInstructions(gw.request, "pip");
      expect(agents).toMatchObject({ guide, text });
      expect(instructionContent(agents!, agents!.text)).toBe(file);
    }
  });

  it("F-040: an AGENTS.md that starts with a byte-order mark: Clawtrate's section stays out of the text, and a save keeps the mark and the section as read", async () => {
    for (const [file, guide, text] of [
      [withSection(`${BOM}# My rules\n`), `${BOM}${GUIDES_SECTION}\n`, "# My rules\n"],
      [
        crlf(withSection(`${BOM}# My rules\n`)),
        `${BOM}${crlf(GUIDES_SECTION)}\r\n`,
        "# My rules\r\n",
      ],
    ] as const) {
      const gw = gateway({ "AGENTS.md": file, "SOUL.md": null });
      const [agents] = await readInstructions(gw.request, "pip");
      expect(agents).toMatchObject({ guide, text, lines: 1 });
      const saved = await writeInstruction(
        gw.request,
        "pip",
        "AGENTS.md",
        instructionContent(agents!, "# My rules\n\nBe brief.\n"),
        agents!.hash,
        gw.options,
      );
      expect(gw.state.files["AGENTS.md"]).toBe(`${guide}# My rules\n\nBe brief.\n`);
      expect(saved.outcome === "written" && saved.file).toMatchObject({
        guide,
        text: "# My rules\n\nBe brief.\n",
      });
    }
  });

  it("F-040: what follows an end marker with no line break after it, from a lone CR on, stays the person's text, and an unchanged save sends the file as read", async () => {
    for (const [guide, rest, written, after] of [
      [
        GUIDES_SECTION.slice(0, -1),
        "\rKeep recordings.\n",
        "\nKeep recordings.\nAnd notes.\n",
        "Keep recordings.\nAnd notes.\n",
      ],
      [
        crlf(GUIDES_SECTION).slice(0, -2),
        "\rKeep recordings.\r\n",
        "\r\n\r\n\nKeep recordings.\nAnd notes.\n",
        "\nKeep recordings.\nAnd notes.\n",
      ],
    ] as const) {
      const gw = gateway({ "AGENTS.md": guide + rest, "SOUL.md": null });
      const [agents] = await readInstructions(gw.request, "pip");
      expect(agents).toMatchObject({ guide, text: rest, lines: 1 });
      expect(instructionContent(agents!, agents!.text)).toBe(guide + rest);
      // A text field gives the CR back as "\n"; the section keeps its own kind of line break.
      const saved = await writeInstruction(
        gw.request,
        "pip",
        "AGENTS.md",
        instructionContent(agents!, "\nKeep recordings.\nAnd notes.\n"),
        agents!.hash,
        gw.options,
      );
      expect(gw.state.files["AGENTS.md"]).toBe(guide + written);
      expect(saved.outcome === "written" && saved.file).toMatchObject({
        guide: guide + written.slice(0, -after.length),
        text: after,
      });
    }
  });

  it("F-040: a guide-only AGENTS.md that ends on its end marker: new text goes after a line break and a blank line, the section kept as read", async () => {
    for (const [guide, eol] of [
      [GUIDES_SECTION.slice(0, -1), "\n"],
      [crlf(GUIDES_SECTION).slice(0, -2), "\r\n"],
    ] as const) {
      const gw = gateway({ "AGENTS.md": guide, "SOUL.md": null });
      const [agents] = await readInstructions(gw.request, "pip");
      expect(agents).toMatchObject({ guide, text: "", lines: 0 });
      // Nothing typed, nothing added.
      expect(instructionContent(agents!, "")).toBe(guide);
      const saved = await writeInstruction(
        gw.request,
        "pip",
        "AGENTS.md",
        instructionContent(agents!, "Be brief.\n"),
        agents!.hash,
        gw.options,
      );
      expect(gw.state.files["AGENTS.md"]).toBe(`${guide}${eol}${eol}Be brief.\n`);
      expect(saved.outcome === "written" && saved.file).toMatchObject({
        guide: `${guide}${eol}${eol}`,
        text: "Be brief.\n",
      });
    }
  });

  it("F-040: with Windows line breaks or a byte-order mark too, a section that isn't Clawtrate's intact one at the top stays in the text, as read", async () => {
    const section = crlf(GUIDES_SECTION);
    const rules = crlf(RULES);
    const shapes = [
      // Edited inside its markers.
      `${section.replace("\r\n<!-- clawtrate:guides end -->", "\r\nMine.\r\n<!-- clawtrate:guides end -->")}\r\n${rules}`,
      // Line breaks of both kinds inside it.
      `${section.replace(`${GUIDES_NOTICE}\r\n`, `${GUIDES_NOTICE}\n`)}\r\n${rules}`,
      // Below the person's text, or after a blank line.
      `${rules}\r\n${section}`,
      `\r\n${section}\r\n${rules}`,
      // A first marker out of shape.
      `${section.replace(/sha256=[a-f0-9]{64}/, "sha256=0")}\r\n${rules}`,
    ];
    for (const file of [...shapes, ...shapes.map((shape) => BOM + shape)]) {
      const gw = gateway({ "AGENTS.md": file, "SOUL.md": null });
      const [agents] = await readInstructions(gw.request, "pip");
      expect(agents).toMatchObject({ guide: "", text: file });
      expect(instructionContent(agents!, agents!.text)).toBe(file);
    }
  });

  it("F-040: an answer for another bot or another file is refused", () => {
    const answer = { agentId: "otto", file: { name: "AGENTS.md", missing: true } };
    expect(() => instructionOf(answer, "pip", "AGENTS.md")).toThrow(
      "The gateway answered for another bot or file.",
    );
    expect(() =>
      instructionOf(
        { agentId: "pip", file: { name: "SOUL.md", missing: true } },
        "pip",
        "AGENTS.md",
      ),
    ).toThrow("The gateway answered for another bot or file.");
  });
});
