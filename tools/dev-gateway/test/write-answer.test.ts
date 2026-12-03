// The #attach scenarios' check of a write's answer: it wrote the content, or found it already
// there, as both pinned OpenClaw versions answer a write of identical content.
import { describe, expect, it } from "vitest";
import { writeAnswered } from "../src/scenario-check.ts";

const PATH = "reports/reviews-draft.pdf";
const CONTENT = "%PDF-1.4 a made-up draft";

describe("a write's answer in the #attach scenarios", () => {
  it("accepts a write of the content, and the same content found already there", () => {
    expect(
      writeAnswered(`Successfully wrote ${CONTENT.length} bytes to ${PATH}`, CONTENT, PATH),
    ).toBe(true);
    expect(
      writeAnswered(
        `No changes made to ${PATH}. The file already has identical content.`,
        CONTENT,
        PATH,
      ),
    ).toBe(true);
    expect(
      writeAnswered(
        `No changes made to /tmp/instance/workspaces/pip/${PATH}. The file already has identical content.`,
        CONTENT,
        PATH,
      ),
    ).toBe(true);
  });

  it("refuses another length, another file, and anything else", () => {
    expect(
      writeAnswered(`Successfully wrote ${CONTENT.length + 1} bytes to ${PATH}`, CONTENT, PATH),
    ).toBe(false);
    expect(
      writeAnswered(
        "No changes made to reports/other.pdf. The file already has identical content.",
        CONTENT,
        PATH,
      ),
    ).toBe(false);
    expect(
      writeAnswered(
        `No changes made to x${PATH}. The file already has identical content.`,
        CONTENT,
        PATH,
      ),
    ).toBe(false);
    expect(writeAnswered(`Couldn't write ${PATH}: permission denied`, CONTENT, PATH)).toBe(false);
    expect(writeAnswered("", CONTENT, PATH)).toBe(false);
  });
});
