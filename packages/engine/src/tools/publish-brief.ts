import { z } from "zod";
import {
  MAX_BRIEF_ITEM_ACTIONS,
  MAX_BRIEF_ITEM_CHARS,
  MAX_BRIEF_ITEM_SOURCES,
  MAX_BRIEF_SECTION_ITEMS,
  MAX_BRIEF_TITLE_CHARS,
  type BriefMaterial,
} from "../briefs/state.ts";
import type { GivenItem } from "../briefs/commands.ts";
import { defineTool, refuse, runningTurn } from "./tool.ts";

const id = z.string().min(1).max(256);

const source = z.object({
  kind: z
    .enum(["task", "message", "request", "file"])
    .describe("What it is: a task, a message, a question (request) or a file."),
  id: id.describe("Its id, as your run's list gives it."),
  turn_id: id.optional().describe("For a request: its turn_id, as the list gives it."),
});

const item = z.object({
  text: z.string().min(1).max(MAX_BRIEF_ITEM_CHARS).describe("The row, in one or two sentences."),
  sources: z
    .array(source)
    .max(MAX_BRIEF_ITEM_SOURCES)
    .describe("What the row comes from: at least one, each from your run's list."),
  answers: z
    .array(z.object({ turn_id: id, id }))
    .max(MAX_BRIEF_ITEM_ACTIONS)
    .optional()
    .describe(
      "Needs you only: a question this row lets the person answer, also named in its sources.",
    ),
});

const section = (what: string) => z.array(item).max(MAX_BRIEF_SECTION_ITEMS).describe(what);

const given = (rows: z.infer<typeof item>[]): GivenItem[] =>
  rows.map((row) => ({
    text: row.text,
    sources: row.sources.map((each) => ({
      kind: each.kind,
      id: each.id,
      ...(each.turn_id === undefined ? {} : { turnId: each.turn_id }),
    })),
    ...(row.answers === undefined
      ? {}
      : { answers: row.answers.map((answer) => ({ turnId: answer.turn_id, id: answer.id })) }),
  }));

export const publishBrief = defineTool({
  name: "publish_brief",
  description:
    "Publishes the person's brief, only in a run of a brief routine, whose message lists what " +
    "it may read. Give a title and three sections: needs_you (questions waiting on the person, " +
    "and tasks that need them), today and overnight (work done since the last brief). Every row " +
    "names at least one source from that list, by its kind and id (and turn_id for a request); a " +
    "row or source that does not check out is refused with the reason, and nothing is stored. " +
    "A needs_you row may let the person answer a question it names as a source; never make up " +
    "a decision. The engine counts what the brief read itself. The brief is stored as your " +
    "reply in this task, once a run: after it succeeds, end your turn without repeating it.",
  input: {
    title: z.string().min(1).max(MAX_BRIEF_TITLE_CHARS).describe("A short title of one line."),
    needs_you: section("What waits on the person."),
    today: section("What is on today."),
    overnight: section("What the bots did since the last brief."),
  },
  run(input, context) {
    const { botId, taskId } = context;
    const turnId = runningTurn(context);
    const read = context.record.readers()["brief.material"]?.({ botId, taskId, turnId });
    if (read === undefined || "refused" in read) return refuse(read?.refused ?? "Refused.");
    const material = read.value as BriefMaterial;
    const result = context.commit("brief.publish", {
      botId,
      taskId,
      title: input.title,
      sections: {
        needsYou: given(input.needs_you),
        today: given(input.today),
        overnight: given(input.overnight),
      },
      read: material.read,
    });
    if (result.receipt.status === "refused") return refuse(result.receipt.error ?? "Refused.");
    return {
      text: "Published the brief as your reply in this task. End your turn without repeating it.",
      title: material.name,
    };
  },
});
