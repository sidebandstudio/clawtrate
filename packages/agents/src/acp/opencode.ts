// OpenCode through ACP: `opencode acp`, and how it asks its questions.
//
// OpenCode asks with a form whose questions are fields `q0`, `q1`, …, each a string with a title
// and, for a choice, `oneOf` entries; a `qN_custom` field beside one takes the person's own words.
// The reading is written from T3 Code's (packages/provider-acp-registry/src/server/opencodeAcp.ts,
// commit c1c461d0, MIT): the same form it recognises, and the same content it sends back.

import type { RequestAnswer, RequestOption } from "../adapter.ts";
import { cleanText } from "../text.ts";
import { ASK_LABEL_MAX_CHARS, type FormQuestion, type QuestionForm } from "./asks.ts";
import type { AcpAgent } from "./launch.ts";
import { isRecord, text } from "./protocol.ts";

const QUESTION_ID = /^q\d+$/;
const COMPANION = "_custom";
/** The companion field says only this of itself: it carries words, never a title to show. */
const COMPANION_SAYS = ["Type your own answer", "Add your own answer"];

const nonEmpty = (value: unknown): string | undefined => {
  const given = text(value)?.trim();
  return given ? given : undefined;
};

/** A string field with a title: a question, with its choices when it has `oneOf`. */
function question(
  field: unknown,
): { title: string; prompt: string; choices?: RequestOption[] } | undefined {
  if (!isRecord(field) || field.type !== "string") return undefined;
  const title = nonEmpty(field.title);
  if (title === undefined) return undefined;
  const prompt = nonEmpty(field.description) ?? title;
  if (!("oneOf" in field)) {
    // A choice in a shape this reading does not know is left to the generic card.
    if ("enum" in field || "anyOf" in field || "items" in field) return undefined;
    return { title, prompt };
  }
  if (!Array.isArray(field.oneOf)) return undefined;
  const choices: RequestOption[] = [];
  for (const entry of field.oneOf) {
    const value = isRecord(entry) ? text(entry.const) : undefined;
    const label = isRecord(entry) ? nonEmpty(entry.title) : undefined;
    if (value === undefined || label === undefined) return undefined;
    choices.push({ id: value, label: cleanText(label, ASK_LABEL_MAX_CHARS) || value });
  }
  return { title, prompt, choices };
}

const isCompanion = (field: unknown): boolean =>
  isRecord(field) &&
  field.type === "string" &&
  COMPANION_SAYS.includes(text(field.description) ?? "");

/**
 * OpenCode's question form, read; undefined for any other form, which the generic card shows.
 * Only a form with at least one choice is OpenCode's.
 */
export function openCodeQuestions(request: unknown): QuestionForm | undefined {
  if (!isRecord(request) || request.mode !== "form") return undefined;
  const schema = request.requestedSchema;
  if (!isRecord(schema) || !isRecord(schema.properties)) return undefined;
  const properties = schema.properties;
  const questions: (FormQuestion & { readonly companion: boolean })[] = [];
  let withChoices = 0;
  for (const [id, field] of Object.entries(properties)) {
    if (!QUESTION_ID.test(id)) {
      const owner = id.endsWith(COMPANION) ? id.slice(0, -COMPANION.length) : undefined;
      if (owner === undefined || !QUESTION_ID.test(owner) || !Object.hasOwn(properties, owner))
        return undefined;
      continue;
    }
    const companion = Object.hasOwn(properties, `${id}${COMPANION}`);
    if (companion && !isCompanion(properties[`${id}${COMPANION}`])) return undefined;
    const read = question(field);
    if (read === undefined) return undefined;
    const options = read.choices ?? [];
    if (options.length > 0) withChoices += 1;
    questions.push({
      id,
      prompt: read.prompt,
      options,
      freeText: companion || options.length === 0,
      companion,
    });
  }
  if (withChoices === 0) return undefined;
  return {
    questions,
    content(answers: readonly RequestAnswer[]): Record<string, string> {
      const content: Record<string, string> = {};
      for (const [index, asked] of questions.entries()) {
        const answer = answers[index];
        if (answer === undefined) continue;
        if ("optionId" in answer) content[asked.id] = answer.optionId;
        // The person's own words go to the companion, or to a question with no choices.
        else content[asked.companion ? `${asked.id}${COMPANION}` : asked.id] = answer.text;
      }
      return content;
    },
  };
}

export const OPENCODE: AcpAgent = {
  kind: "opencode",
  name: "OpenCode",
  program: "opencode",
  args: ["acp"],
  canResumeAfterRestart: true,
  questionForm: openCodeQuestions,
};
