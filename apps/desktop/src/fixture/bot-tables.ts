// A table a bot hands over, for sorting and filtering it in the reader (F-631): the `artifact-table`
// scene of `bot-files.ts`. Made up: a loop's legs with numbers, a negative climb, empty cells,
// text with digits in it, a surface written in two cases, and cells that look like markup, a
// formula and an address, which are drawn as their text.

import type { ChatFileRead } from "@clawtrate/core";

export const TRAIL_LOG = [
  "leg,stop,km,climb_m,surface,note",
  'L1,Lake car park,0,0,path,"Water, toilets"',
  "L2,Fern gully,3.1,120,mud,Muddy after rain",
  "L10,Old road,21.4,15,road,",
  "L3,Ridge top,6.0,410,rock,Best view",
  "L4,Saddle,7.5,-35,scree,<b>loose</b> at the end",
  "L5,Summit,8.2,160,rock,=SUM(C2:C6)",
  "L6,Scree,9.0,-120,scree,",
  "L7,Long descent,13.8,-300,Path,https://maps.example/descent",
  "L8,Creek,16.1,-40,stones,Low enough to cross",
  "L9,Meadow,18.0,30,mud,",
  "L11,Car park,23.0,,road,Back where you started",
  "L12,Lake car park,24.2,10,path,Lake again",
  "",
].join("\n");

const LOG = "artifact_managed_media_4d5e6f7a-8b9c-4dae-f0a1-b2c3d4e5f6a7";
const SECOND = 1000;

/** The scene's later answer: the log as a table. */
export function tableRows(
  start: number,
  attachment: (id: string, label: string, mimeType: string, size: number) => unknown,
) {
  return [
    {
      role: "user",
      content: "Send the leg log as a table.",
      timestamp: start + 120 * SECOND,
      __openclaw: { id: "row-7", seq: 7 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here it is." },
        attachment(LOG, "trail-log.csv", "text/csv", TRAIL_LOG.length),
      ],
      timestamp: start + 122 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-8", seq: 8, runId: "run-files-3" },
    },
  ];
}

/** What the scene's answer says of the log's row the question asked about (#3864). */
export const ASKED_ROW = "Row 5 climbs most: 410 metres up to the ridge top.";

/**
 * The `artifact-asked` scene's question and answer after the log (#3864): two of its rows quoted
 * with "Ask about this", and an answer that names one of them.
 */
export function askedRows(start: number) {
  return [
    {
      role: "user",
      content:
        '> Quoting "trail-log.csv", rows 5–6:\n> leg\tstop\tclimb_m\n> L3\tRidge top\t410\n' +
        "> L4\tSaddle\t-35\n\nWhich of these climbs most?",
      timestamp: start + 180 * SECOND,
      __openclaw: { id: "row-9", seq: 9 },
    },
    {
      role: "assistant",
      content: [{ type: "text", text: ASKED_ROW }],
      timestamp: start + 184 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-10", seq: 10, runId: "run-files-4" },
    },
  ];
}

/** The log's bytes as the host hands them over. */
export function tableAnswer(artifactId: string): ChatFileRead | null {
  if (artifactId !== LOG) return null;
  return {
    status: "content",
    mimeType: "text/csv",
    bytes: TRAIL_LOG.length,
    transfer: { id: null, chunks: 1, data: btoa(TRAIL_LOG) },
  };
}

/** A table with no numbers at all, for the chart's "nothing to chart" (F-640). Made up. */
export const CREW_ROTA = [
  "crew,task,day",
  "North,Clear the path,Saturday",
  "South,Mend the stile,Sunday",
  "Bridge,Paint the sign,Saturday",
  "",
].join("\n");

const ROTA = "artifact_managed_media_f6a7b8c9-d0e1-4f2a-b3c4-d5e6f7a8b9c0";

/** The chart scene's later answer: a table with nothing to chart. */
export function rotaRows(
  start: number,
  attachment: (id: string, label: string, mimeType: string, size: number) => unknown,
) {
  return [
    {
      role: "user",
      content: "What does each crew do?",
      timestamp: start + 120 * SECOND,
      __openclaw: { id: "row-7", seq: 7 },
    },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here is the rota." },
        attachment(ROTA, "crew-rota.csv", "text/csv", CREW_ROTA.length),
      ],
      timestamp: start + 122 * SECOND,
      model: "scripted/dev-1",
      __openclaw: { id: "row-8", seq: 8, runId: "run-files-3" },
    },
  ];
}

/** The rota's bytes as the host hands them over. */
export function rotaAnswer(artifactId: string): ChatFileRead | null {
  if (artifactId !== ROTA) return null;
  return {
    status: "content",
    mimeType: "text/csv",
    bytes: CREW_ROTA.length,
    transfer: { id: null, chunks: 1, data: btoa(CREW_ROTA) },
  };
}
