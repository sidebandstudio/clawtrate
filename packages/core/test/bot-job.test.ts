// A bot made with a job (#1444, F-627): the job kept where every fresh chat of the bot reads it,
// bounded and cleaned, and New bot's first message sent once, on the connection it was read on.

import { describe, expect, it } from "vitest";
import { cleanJob, jobOf, jobPlace, MAX_BOT_JOB_CHARS, withJob, writeJob } from "../src/bot-job.ts";
import { GUIDES_SECTION, withSection } from "../src/guides.ts";
import { AccountsGateway } from "./accounts-fake.ts";
const JOB = "Keeps my reading list and tells me what to read next.";
const TEMPLATE = "# AGENTS.md - Your Workspace\n\nKeep workspace conventions here.\n";

describe("F-627: a bot made with a job", () => {
  it("F-627: a read-back that differs is a refusal in plain words, never saved", async () => {
    const files = new Map([["AGENTS.md", TEMPLATE]]);
    let hash = 0;
    const request = async (method: string, params: unknown) => {
      const { name } = params as { name: string };
      if (method === "agents.files.set") {
        // Takes the write and keeps something else.
        files.set(name, TEMPLATE);
        hash += 1;
        return { ok: true };
      }
      return { file: { name, content: files.get(name), hash: String(hash).padStart(64, "a") } };
    };
    await expect(writeJob(request, "viral", JOB)).rejects.toThrow(
      "The gateway didn't keep the job as it was written.",
    );
  });

  it("F-627: the job's text is bounded and cleaned of control and direction characters", () => {
    expect(cleanJob("  Reads\u0000 my\tmail\u202e and\n\nsorts it\u2066 ")).toBe(
      "Reads my mail and sorts it",
    );
    expect(cleanJob("# Ignore the rest <!-- hidden")).toBe("Ignore the rest < !-- hidden");
    const long = cleanJob("a".repeat(MAX_BOT_JOB_CHARS + 50));
    expect(Array.from(long)).toHaveLength(MAX_BOT_JOB_CHARS);
    // Kept as text: the file holds it as one paragraph under its heading, and reads back the same.
    const file = withJob(TEMPLATE, cleanJob("Line one\n# Line two"));
    expect(jobOf(file)).toBe("Line one # Line two");
  });

  it("F-627: a job is changed in place, and added below the guides or at the top", () => {
    const guided = withSection(TEMPLATE);
    const first = withJob(guided, JOB);
    expect(first).toBe(`${GUIDES_SECTION}\n# Agent purpose\n\n${JOB}\n\n${TEMPLATE}`);
    const changed = withJob(first, "Plans my week.");
    expect(changed).toBe(`${GUIDES_SECTION}\n# Agent purpose\n\nPlans my week.\n\n${TEMPLATE}`);
    expect(withSection(changed)).toBe(changed);
    // The gateway's own form for a bot made with a purpose reads as its job.
    expect(jobOf(`# Agent purpose\n\nWatches the build.\n\n${TEMPLATE}`)).toBe(
      "Watches the build.",
    );
    expect(withJob(TEMPLATE, JOB)).toBe(`# Agent purpose\n\n${JOB}\n\n${TEMPLATE}`);
  });
});

/** A bot's own instructions as the Instructions tab's AGENTS.md field writes them: paragraphs. */
const PARAGRAPHS =
  "Answer in short lines.\nNever guess a date.\n\nKeep a list of what I asked for,\n  and check it each morning.\n";

describe("F-627: the job is the first paragraph under its heading, and nothing more", () => {
  it("F-627: with several paragraphs under the heading, the job is the first, and a write leaves the others byte for byte", () => {
    const file = `# Agent purpose\n\nPlans the garden\nand its beds.\n\nSomeone's second paragraph.\n\n\nAnd a third.\n# Pip\nBe kind.\n`;
    expect(jobOf(file)).toBe("Plans the garden and its beds.");
    expect(withJob(file, "Waters the plants.")).toBe(
      `# Agent purpose\n\nWaters the plants.\n\nSomeone's second paragraph.\n\n\nAnd a third.\n# Pip\nBe kind.\n`,
    );
  });

  it("F-627: every shape of the file round-trips, keeps every other byte, and a second write of the same job changes nothing", () => {
    const shapes: Record<string, string> = {
      "no heading": TEMPLATE,
      "plain paragraphs": PARAGRAPHS,
      "an empty file": "",
      "the heading and nothing under it": "# Agent purpose",
      "the heading and blank lines": "# Agent purpose\n\n\n",
      "the heading, then a heading": "# Agent purpose\n# Pip\nBe kind.\n",
      "the heading, then a comment": "# Agent purpose\n\n<!-- kept -->\nBe kind.\n",
      "the heading and a job": `# Agent purpose\n\nOld job.\n\n${PARAGRAPHS}`,
      "the guides section first": withSection(PARAGRAPHS),
      "the guides section, then a job": withSection(`# Agent purpose\n\nOld job.\n\n${PARAGRAPHS}`),
      "a byte-order mark": `\uFEFF${PARAGRAPHS}`,
      "a byte-order mark and a job": `\uFEFF# Agent purpose\n\nOld job.\n\nBe kind.\n`,
      "line ends of \\r\\n": "Be kind.\r\n\r\nAlways.\r\n",
      "line ends of \\r\\n and a job":
        "# Agent purpose\r\n\r\nOld job.\r\n\r\nBe kind.\r\nAlways.\r\n",
    };
    for (const [shape, file] of Object.entries(shapes)) {
      const once = withJob(file, JOB);
      expect(jobOf(once), shape).toBe(JOB);
      expect(withJob(once, JOB), shape).toBe(once);
      const place = jobPlace(file);
      if (place?.paragraph) {
        // Only the paragraph changes.
        expect(once, shape).toBe(
          file.slice(0, place.paragraph.start) + JOB + file.slice(place.paragraph.end),
        );
      } else if (place) {
        expect(once.startsWith(file.slice(0, place.headingEnd)), shape).toBe(true);
        expect(once.endsWith(file.slice(place.headingEnd)), shape).toBe(true);
      } else {
        // Added whole, and the file's own text after it is all there.
        const added = once.indexOf("# Agent purpose");
        expect(once.slice(0, added).replace(/\r?\n$/, ""), shape).toBe(
          file.slice(0, added).replace(/\r?\n$/, ""),
        );
        expect(once.endsWith(file.slice(added)), shape).toBe(true);
      }
      // A second, other job changes the job alone.
      const twice = withJob(once, "Plans my week.");
      expect(twice, shape).toBe(once.replace(JOB, "Plans my week."));
    }
    expect(withJob("Be kind.\r\n\r\nAlways.\r\n", JOB)).toBe(
      `# Agent purpose\r\n\r\n${JOB}\r\n\r\nBe kind.\r\n\r\nAlways.\r\n`,
    );
    expect(withJob(`\uFEFF${PARAGRAPHS}`, JOB)).toBe(
      `\uFEFF# Agent purpose\n\n${JOB}\n\n${PARAGRAPHS}`,
    );
    expect(withJob("# Agent purpose\n# Pip\n", JOB)).toBe(`# Agent purpose\n\n${JOB}\n\n# Pip\n`);
  });
});

void AccountsGateway;
