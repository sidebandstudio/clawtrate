// The compare scene (#1370, F-638): a bot hands over its trail notes three times under one name
// (the second with the start moved and a river crossing added, the third the same as the second),
// a packing list, and a camp log too long to compare line by line, for "Compare with…" in the
// reader. Made up here; nothing in it is anyone's.

import type { ChatFileRead } from "@clawtrate/core";

const SECOND = 1000;

const NOTES_FIRST = "artifact_managed_media_a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const NOTES_SECOND = "artifact_managed_media_b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";
const NOTES_THIRD = "artifact_managed_media_c3d4e5f6-a7b8-4c9d-8e1f-2a3b4c5d6e7f";
const PACKING = "artifact_managed_media_d4e5f6a7-b8c9-4d0e-9f2a-3b4c5d6e7f80";
const CAMP_LOG = "artifact_managed_media_e5f6a7b8-c9d0-4e1f-a3b4-c5d6e7f80912";

/** The name the notes are handed over under, each time. */
export const COMPARE_NOTES = "trail-notes.md";

const CLIMB = [
  "The path leaves the car park by the gate and follows the stream for the first kilometre.",
  "Cross the footbridge and keep left where the path forks at the old wall.",
  "From the wall the climb is steady: about forty minutes to the first saddle.",
  "Blazes are painted at eye height on the uphill side of the path.",
  "At the saddle, take a bearing before the cloud comes in.",
  "The ridge itself is broad and grassy, with cairns every hundred metres.",
  "Keep to the cairns: the slopes either side drop away sharply in mist.",
  "Water: none on the ridge, so carry two litres each.",
  "The summit is the third and highest of the knolls, marked by a trig point.",
  "There is shelter from a west wind in the lee of the summit rocks.",
  "Lunch here, and check the time before starting down.",
  "If it is after two, take the short descent by the north spur.",
];

function notes(second: boolean): string {
  return [
    "# Ridge loop: trail notes",
    "",
    "## Getting there",
    "",
    second
      ? "Start before 6:30 to have the ridge to yourselves."
      : "Start before 7:00 to have the ridge to yourselves.",
    second
      ? "Park at the lower car park; the upper one fills by eight on a dry weekend, and the lane to it is single track with few places to pass, so leave room by the gate for the farmer's tractor."
      : "Park at the lower car park; the upper one fills by eight on a dry weekend, and the lane to it is single track with few places to pass, so leave room by the gate for the farm's trailer.",
    "",
    "## The climb",
    "",
    ...CLIMB,
    "",
    "## The descent",
    "",
    "Follow the fence line down to the shepherd's hut.",
    ...(second
      ? [
          "",
          "## River crossing",
          "",
          "Cross at the ford below the hut only while the water is below the knee.",
          "After heavy rain, use the bridge two kilometres downstream instead.",
          "",
        ]
      : ["The stepping stones below the hut are slippery after rain."]),
    "From the hut, the track runs back along the valley floor to the car park.",
    "",
    "## Times",
    "",
    second
      ? "Up: 2 hours 30 minutes. Down: 2 hours."
      : "Up: 2 hours 45 minutes. Down: 1 hour 45 minutes.",
    "Allow an hour for stops.",
    "",
  ].join("\n");
}

const PACKING_LIST = [
  "Packing list for the ridge loop",
  "",
  "- Waterproof jacket and trousers",
  "- Two litres of water each",
  "- Map, compass and a printed copy of the notes",
  "- Head torch with spare batteries",
  "- Lunch and something warm in a flask",
  "",
].join("\n");

/** A log too long to compare with the notes line by line: past the comparison's lines. */
const CAMP_LOG_TEXT = Array.from(
  { length: 4_990 },
  (_, at) => `Day ${Math.floor(at / 10) + 1}, entry ${(at % 10) + 1}: wind light, cloud lifting.`,
).join("\n");

/** The three answers that hand the files over, after the scene's own rows. */
export function compareRows(
  start: number,
  attachment: (id: string, label: string, mimeType: string, size: number) => unknown,
) {
  const first = notes(false);
  const second = notes(true);
  return [
    {
      role: "user",
      content: "Write up the trail notes and a packing list.",
      timestamp: start + 120 * SECOND,
      __openclaw: { id: "row-7", seq: 7 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here are the notes and the list." },
        attachment(NOTES_FIRST, COMPARE_NOTES, "text/markdown", first.length),
        attachment(PACKING, "packing-list.txt", "text/plain", PACKING_LIST.length),
      ],
      timestamp: start + 122 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-8", seq: 8, runId: "run-files-3" },
    },
    {
      role: "user",
      content: "Start half an hour earlier, and add the river crossing.",
      timestamp: start + 300 * SECOND,
      __openclaw: { id: "row-9", seq: 9 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Done. Here are the notes again." },
        attachment(NOTES_SECOND, COMPARE_NOTES, "text/markdown", second.length),
      ],
      timestamp: start + 302 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-10", seq: 10, runId: "run-files-4" },
    },
    {
      role: "user",
      content: "Send the camp log, and the notes once more.",
      timestamp: start + 480 * SECOND,
      __openclaw: { id: "row-11", seq: 11 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here is the log, and the notes." },
        attachment(CAMP_LOG, "camp-log.txt", "text/plain", CAMP_LOG_TEXT.length),
        attachment(NOTES_THIRD, COMPARE_NOTES, "text/markdown", second.length),
      ],
      timestamp: start + 482 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-12", seq: 12, runId: "run-files-5" },
    },
  ];
}

/** A text's bytes as the host hands them over. */
function compareText(value: string, mimeType: string): ChatFileRead {
  const data = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return {
    status: "content",
    mimeType,
    bytes: data.length,
    transfer: { id: null, chunks: 1, data: btoa(binary) },
  };
}

/** Each file's bytes as the host hands them over. */
export function compareAnswer(artifactId: string): ChatFileRead | null {
  const text = compareText;
  switch (artifactId) {
    case NOTES_FIRST:
      return text(notes(false), "text/markdown");
    case NOTES_SECOND:
    case NOTES_THIRD:
      return text(notes(true), "text/markdown");
    case PACKING:
      return text(PACKING_LIST, "text/plain");
    case CAMP_LOG:
      return text(CAMP_LOG_TEXT, "text/plain");
    default:
      return null;
  }
}

/** Two files of one line each, as long as a comparison takes, a word apart (F-638). */
const LONG_A = "artifact_managed_media_f7a8b9c0-d1e2-4f3a-b4c5-d6e7f8091a2b";
const LONG_B = "artifact_managed_media_a8b9c0d1-e2f3-4a4b-c5d6-e7f8091a2b3c";
const BUSY_A = "artifact_managed_media_b9c0d1e2-f3a4-4b5c-d6e7-f8091a2b3c4d";
const BUSY_B = "artifact_managed_media_c0d1e2f3-a4b5-4c6d-e7f8-091a2b3c4d5e";
/** 1,600 lines, every other one changed in each of its 32 words (F-638). */
const busy = (letter: string) =>
  Array.from({ length: 1_600 }, (_, at) =>
    at % 2 === 1 ? `keep ${at}` : `${`${letter} ! `.repeat(16)}${at}`,
  ).join("\n");
const longLine = (word: string) =>
  `${"cairn ridge saddle ford ".repeat(5_400)}${word} ${"ridge ".repeat(200)}`.trimEnd();

/** The long-lines scene's answer: two one-line logs at the comparison's bound. */
export function longRows(
  start: number,
  attachment: (id: string, label: string, mimeType: string, size: number) => unknown,
) {
  return [
    {
      role: "user",
      content: "Send the two route logs.",
      timestamp: start + 120 * SECOND,
      __openclaw: { id: "row-7", seq: 7 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here they are." },
        attachment(LONG_A, "route-log.txt", "text/plain", longLine("north").length),
        attachment(LONG_B, "route-log.txt", "text/plain", longLine("south").length),
        attachment(BUSY_A, "gauge-log.txt", "text/plain", busy("A").length),
        attachment(BUSY_B, "gauge-log.txt", "text/plain", busy("B").length),
      ],
      timestamp: start + 122 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-8", seq: 8, runId: "run-files-3" },
    },
  ];
}

/** The two logs' bytes. */
export function longAnswer(artifactId: string): ChatFileRead | null {
  if (artifactId === BUSY_A || artifactId === BUSY_B)
    return compareText(busy(artifactId === BUSY_A ? "A" : "B"), "text/plain");
  if (artifactId !== LONG_A && artifactId !== LONG_B) return null;
  return compareText(longLine(artifactId === LONG_A ? "north" : "south"), "text/plain");
}
