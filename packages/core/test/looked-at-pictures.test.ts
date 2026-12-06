// Pictures a bot only looked at (F-678): OpenClaw's Codex plugin saves the pictures a Codex tool
// returns and the gateway puts them on the reply, each named after its file. The flag is read
// from that name alone, an allowlist of plain kinds; anything else is drawn as before.
import { describe, expect, it } from "vitest";
import { isLookedAtPicture, mapHistory } from "../src/mapping.ts";

const image = (n: number, alt: string | undefined) => ({
  type: "image",
  artifactId: `artifact_managed_image_5a0c1e2d-7b3f-4c8a-9d6e-0f1b2c3d4e${String(n).padStart(2, "0")}`,
  url: `/api/chat/media/outgoing/agent%3Aotto%3Amain/5a0c1e2d${n}/full`,
  ...(alt === undefined ? {} : { alt }),
  mimeType: "image/png",
  width: 256,
  height: 256,
  sizeBytes: 887,
});
const reply = (content: unknown[], seq = 2) => ({
  role: "assistant",
  content,
  timestamp: 1_000 * seq,
  model: "codex/gpt-6.2",
  __openclaw: { id: `row-${seq}`, seq, runId: "run-1" },
});
const pictures = (rows: unknown[]) =>
  mapHistory([
    {
      role: "user",
      content: "Look at the frames.",
      timestamp: 1_000,
      __openclaw: { id: "row-1", seq: 1 },
    },
    ...rows,
  ]).flatMap((item) => item.pictures ?? []);

describe("F-678: a picture the bot only looked at is flagged from the gateway's label alone", () => {
  it("F-678: each label kind: a Codex tool's picture is looked at; one Codex made is not", () => {
    const shown = pictures([
      reply([
        { type: "text", text: "The cut is between the second and third frame." },
        image(1, "codex-tool-output-image-1---0f3b2d4c.png"),
        image(2, "codex-image-generation-1---7d0e1a3c.png"),
      ]),
    ]);
    expect(shown.map((p) => [p.alt, p.lookedAt ?? false])).toEqual([
      ["codex-tool-output-image-1---0f3b2d4c.png", true],
      ["codex-image-generation-1---7d0e1a3c.png", false],
    ]);
    // A made picture carries no flag at all: drawn exactly as before.
    expect(shown[1]).not.toHaveProperty("lookedAt");
  });

  it("F-678: no label, and a label the app doesn't know, are drawn as before, in the reply's order", () => {
    const shown = pictures([
      reply([
        image(1, undefined),
        image(2, "codex-tool-output-image-2.png"),
        image(3, "image-1.png"),
        image(4, "my-codex-tool-output-image.png"),
        image(5, "Codex-Tool-Output-Image-5.png"),
        image(6, "tool-output-images/x.png"),
      ]),
    ]);
    expect(shown.map((p) => p.lookedAt ?? false)).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
    ]);
    expect(shown.map((p) => p.artifactId.slice(-2))).toEqual(["01", "02", "03", "04", "05", "06"]);
  });

  it("F-678: pictures a later row of the same run brings are flagged as the first row's are", () => {
    const shown = pictures([
      reply([{ type: "text", text: "Here is the title card." }], 2),
      reply(
        [image(1, "codex-image-generation-1.png"), image(2, "codex-tool-output-image-1.png")],
        3,
      ),
    ]);
    expect(shown.map((p) => p.lookedAt ?? false)).toEqual([false, true]);
  });

  it("F-678: the label is a prefix of the gateway's file name, and nothing else", () => {
    expect(isLookedAtPicture("codex-tool-output-image-1.png")).toBe(true);
    expect(isLookedAtPicture("codex-tool-output-image")).toBe(true);
    for (const not of [
      null,
      "",
      "codex-image-generation-1.png",
      " codex-tool-output-image-1.png",
      "image.png",
    ])
      expect(isLookedAtPicture(not)).toBe(false);
  });
});
