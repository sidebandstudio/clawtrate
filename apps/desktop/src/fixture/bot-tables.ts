// A table a bot hands over, for sorting and filtering it in the reader (F-631): the `artifact-table`
// scene of `bot-files.ts`. Made up: a loop's legs with numbers, a negative climb, empty cells,
// text with digits in it, a surface written in two cases, and cells that look like markup, a
// formula and an address, which are drawn as their text.

import type { ChatFileRead } from "@clawtrate/core";
import type { Exchange } from "./engine-task.ts";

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
export function tableRows(start: number): Exchange[] {
  return [
    {
      ask: "Send the leg log as a table.",
      at: start + 120 * SECOND,
      turn: "run-files-3",
      reply: "Here it is.",
      repliedAt: start + 122 * SECOND,
      files: [{ id: LOG, name: "trail-log.csv", type: "text/csv", size: TRAIL_LOG.length }],
    },
  ];
}

/** A short log as tab-separated text, for the copy that names it TSV (#1514). Made up. */
export const WATER_LOG = [
  "stop\tlitres\tnote",
  "Lake car park\t40\tTap by the gate",
  "Ridge top\t0\tNone; carry it up",
  "Creek\t12\tFilter it first",
  "",
].join("\n");

const WATER = "artifact_managed_media_a7b8c9d0-e1f2-4a3b-c4d5-e6f7a8b9c0d1";

/** The tab-separated scene's later answer. */
export function waterRows(start: number): Exchange[] {
  return [
    {
      ask: "Where is there water?",
      at: start + 120 * SECOND,
      turn: "run-files-3",
      reply: "Here is the water log.",
      repliedAt: start + 122 * SECOND,
      files: [
        {
          id: WATER,
          name: "water-log.tsv",
          type: "text/tab-separated-values",
          size: WATER_LOG.length,
        },
      ],
    },
  ];
}

/** The water log's bytes as the host hands them over. */
export function waterAnswer(artifactId: string): ChatFileRead | null {
  if (artifactId !== WATER) return null;
  return {
    status: "content",
    mimeType: "text/tab-separated-values",
    bytes: WATER_LOG.length,
    transfer: { id: null, chunks: 1, data: btoa(WATER_LOG) },
  };
}

/** The words of the cited scene's answer: they name the log's row 5, Ridge top. */
export const CITED_ANSWER = "Row 5 has the hardest climb, up to Ridge top.";

/** After the log: a question that quotes it, and an answer that names one of its rows (#3880). */
export function citedRows(start: number): Exchange[] {
  return [
    {
      ask: `> Quoting "trail-log.csv", row 5:\n> L3\tRidge top\t6.0\t410\n\nWhere is the hardest climb?`,
      at: start + 180 * SECOND,
      turn: "run-files-4",
      reply: CITED_ANSWER,
      repliedAt: start + 182 * SECOND,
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
export function rotaRows(start: number): Exchange[] {
  return [
    {
      ask: "What does each crew do?",
      at: start + 120 * SECOND,
      turn: "run-files-3",
      reply: "Here is the rota.",
      repliedAt: start + 122 * SECOND,
      files: [{ id: ROTA, name: "crew-rota.csv", type: "text/csv", size: CREW_ROTA.length }],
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
