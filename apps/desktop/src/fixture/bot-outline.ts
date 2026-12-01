// The outline of a Markdown report a bot handed over (F-632), in the `artifact-outline` scene
// (`bot-files.ts`): a long report with headings at three levels, one that looks like a link, one
// that looks like markup and one longer than the outline shows; an index of more headings than
// the outline lists; a note with one heading, once under a name longer than the reader's head; and
// a script and a picture, which have no outline.
// Everything is made up here, in the gateway's own shapes, as the other scenes are.

import type { ChatFileRead } from "@clawtrate/core";
import { OPEN_TASK } from "./data.ts";

const SECOND = 1000;
const REPORT = "artifact_managed_media_4d5e6f7a-8b9c-4d0e-a1f2-3b4c5d6e7f80";
const INDEX = "artifact_managed_media_5e6f7a8b-9c0d-4e1f-b2a3-4c5d6e7f8091";
const NOTE = "artifact_managed_media_6f7a8b9c-0d1e-4f2a-83b4-5d6e7f8091a2";
const SCRIPT = "artifact_managed_media_7a8b9c0d-1e2f-4a3b-94c5-6e7f8091a2b3";
const PICTURE = "artifact_managed_media_8b9c0d1e-2f3a-4b4c-a5d6-7f8091a2b3c4";
const LONG = "artifact_managed_media_9c0d1e2f-3a4b-4c5d-b6e7-8091a2b3c4d5";

/** A file whose name is longer than a whole line of the reader's head. */
export const OUTLINE_LONG_NAME =
  "allotment-plan-for-next-spring-with-every-bed-measured-twice-and-the-shed-moved.md";

/** A paragraph of the report, long enough that its sections take more than a view. */
const paragraph = (topic: string) =>
  `The ${topic} took most of the weekend. We measured each bed twice, wrote the numbers on the shed door, and checked them again on Sunday morning before anything went into the ground. Next season we will start a week earlier and keep the same notebook.`;

/** The long heading: more characters than the outline shows of one. */
export const OUTLINE_LONG_HEADING =
  "What we would change next year if the spring is as wet as this one was, the shed is still where it stands now, and the hedge along the lane is finally cut back";

/** The long report: a title, sections and subsections, a link and markup in two headings. */
export const OUTLINE_REPORT = [
  "# Garden plan",
  "",
  "Four raised beds, a herb strip and a compost corner, planned over two weekends.",
  "",
  "## Beds",
  "",
  paragraph("layout of the beds"),
  "",
  paragraph("path between the beds"),
  "",
  "### North bed",
  "",
  paragraph("north bed"),
  "",
  "### South bed",
  "",
  paragraph("south bed"),
  "",
  "## Soil",
  "",
  paragraph("soil test"),
  "",
  paragraph("compost order"),
  "",
  "## [Seed list](https://seeds.example/list)",
  "",
  "- Beans, two rows",
  "- Lettuce, every three weeks",
  "- Carrots, in the south bed",
  "",
  paragraph("seed order"),
  "",
  "## Watering \\<b>schedule\\</b>",
  "",
  paragraph("watering"),
  "",
  "```python",
  'print("water", 2, "litres")',
  "```",
  "",
  "### Rain barrel",
  "",
  paragraph("rain barrel"),
  "",
  "## Costs",
  "",
  paragraph("costs"),
  "",
  `## ${OUTLINE_LONG_HEADING}`,
  "",
  paragraph("list of changes"),
  "",
  paragraph("last walk round"),
  "",
].join("\n");

/** How many headings the index has: more than the outline lists. */
export const OUTLINE_INDEX_HEADINGS = 250;

/** An index of plants, one heading each: more than the outline lists. */
export const OUTLINE_INDEX = Array.from(
  { length: OUTLINE_INDEX_HEADINGS },
  (_, at) => `## Plant ${at + 1}\n\nSown in bed ${(at % 4) + 1}.\n`,
).join("\n");

/** A note with one heading: it has no outline. */
export const OUTLINE_NOTE = "# Watering\n\nTwo litres a bed, every other evening.\n";

/** A script: code has no outline, whatever its comments say. */
export const OUTLINE_SCRIPT =
  "# Water each bed\n# Twice in a dry week\nBEDS = 4\nfor bed in range(BEDS):\n    print('water bed', bed + 1)\n";

/** A made-up picture of the beds, 48 by 32 pixels. */
const PICTURE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAIAAADbtmxLAAAARklEQVR42mOwqQjAinq25GFFtFbPMOqgUQeNOmjEOWigLMalftRBow4addDIc9BoST3qoFEHjTpotD00WnWMOmjUQSPcQQDbhRZ5rWTLkgAAAABJRU5ErkJggg==";

const outgoing = (artifactId: string) =>
  `/api/chat/media/outgoing/${encodeURIComponent(OPEN_TASK)}/${artifactId.slice(-36)}/full`;
const attachment = (artifactId: string, label: string, mimeType: string, sizeBytes: number) => ({
  type: "attachment",
  attachment: {
    artifactId,
    url: outgoing(artifactId),
    kind: "document",
    label,
    mimeType,
    sizeBytes,
  },
});

/** The outline scene's later answer: the report, the index, the note, a script and a picture. */
export function outlineRows(start: number) {
  return [
    {
      role: "user",
      content: "Write up the garden plan, with the plant index and the watering note.",
      timestamp: start + 120 * SECOND,
      __openclaw: { id: "row-7", seq: 7 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here they are, with the script and a sketch of the beds." },
        attachment(REPORT, "garden-plan.md", "text/markdown", OUTLINE_REPORT.length),
        attachment(INDEX, "plant-index.md", "text/markdown", OUTLINE_INDEX.length),
        attachment(NOTE, "watering-note.md", "text/markdown", OUTLINE_NOTE.length),
        attachment(SCRIPT, "water_beds.py", "text/x-python", OUTLINE_SCRIPT.length),
        attachment(PICTURE, "bed-sketch.png", "image/png", 127),
        attachment(LONG, OUTLINE_LONG_NAME, "text/markdown", OUTLINE_NOTE.length),
      ],
      timestamp: start + 122 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-8", seq: 8, runId: "run-files-3" },
    },
  ];
}

/** The outline scene's reads: each file's bytes as the host hands them over. */
export function outlineAnswer(artifactId: string): ChatFileRead | null {
  const content = (data: string, mimeType: string, bytes: number): ChatFileRead => ({
    status: "content",
    mimeType,
    bytes,
    transfer: { id: null, chunks: 1, data },
  });
  const text = (value: string, mimeType: string) => content(btoa(value), mimeType, value.length);
  switch (artifactId) {
    case REPORT:
      return text(OUTLINE_REPORT, "text/markdown");
    case INDEX:
      return text(OUTLINE_INDEX, "text/markdown");
    case NOTE:
      return text(OUTLINE_NOTE, "text/markdown");
    case SCRIPT:
      return text(OUTLINE_SCRIPT, "text/x-python");
    case PICTURE:
      return content(PICTURE_PNG, "image/png", 127);
    case LONG:
      return text(OUTLINE_NOTE, "text/markdown");
    default:
      return null;
  }
}
