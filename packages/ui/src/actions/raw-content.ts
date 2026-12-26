// What Raw holds for one action (conversation.md, section 9): the gateway's record of the call
// as it was received or kept, each part under its own heading, and a sentence for each part that
// is not here. Apart from the cards that draw it, so the desktop's and the iPhone's say the same.

import type { ActionCall, Step, StepRaw, Thought } from "@clawtrate/core";
import type { RawContent } from "../cards/raw.ts";
import { formatJson, timeOf, tookOf as tookText } from "../cards/raw-format.ts";
import type { StepRawState } from "../cards/raw-reads.ts";
import { atStart } from "../format.ts";

/** What Raw reads beyond the call: the engine's step and run for it, and its whole payload. */
export type RawEnv = {
  sessionKey: string;
  /** The engine's step a call was read from, and its run's id (`CallSteps.of`). */
  stepOf: (call: Pick<ActionCall, "id" | "runId">) => { step: Step; runId: string } | undefined;
  /** A step's raw payload, of its run when named, read whole when needed. */
  rawState: (stepId: string, runId?: string) => StepRawState;
  /** On the engine, the machine the call ran on, named where the gateway was. */
  on?: string | undefined;
};

type Loaded = Extract<RawContent, { state: "loaded" }>;

const rec = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** What the gateway sent for one call, as section 9 lays it out. */
export function rawContentOf(
  call: ActionCall,
  env: RawEnv,
): { content: RawContent; load: () => void } {
  const found = env.stepOf(call);
  const open = call.status === "running" || call.status === "waiting" || call.status === "review";
  const timing = [
    { label: "Started", value: timeOf(call.startedAt) },
    { label: "Ended", value: open ? "not reported" : timeOf(call.endedAt) },
    { label: "Took", value: open ? "not reported" : tookText(call.startedAt, call.endedAt) },
  ];
  const ids = [
    { label: "Tool call", value: call.id },
    ...(found ? [{ label: "Run", value: found.runId }] : []),
    { label: "Session", value: env.sessionKey },
  ];
  // Only what was received, each part under its own heading; a part that was not received or
  // not kept says so in words, and nothing is drawn from an absent value (section 9).
  const missing: Array<{ label: string; text: string }> = [];
  const parts: Partial<Pick<Loaded, "args" | "argsLabel" | "result" | "error" | "resultLabel">> =
    {};
  if (!found) {
    // Only the history item's row is here: its arguments and result text as the page kept them,
    // an explicit null as null, and no arguments where the row had none.
    const row = call.rowArgs;
    if (row && !row.kept) missing.push({ label: "Arguments", text: "Arguments weren't kept." });
    else {
      parts.args = row ? row.value : call.args;
      parts.argsLabel = "Arguments, from the history the gateway returned";
    }
    if (call.text !== null) {
      if (call.isError) parts.error = call.text;
      else parts.result = call.text;
      parts.resultLabel = call.isError
        ? "Error text, from the history the gateway returned"
        : "Result text, from the history the gateway returned";
    } else if (!open)
      missing.push({
        label: "Result",
        text: "The gateway's history holds no result for this call.",
      });
    return {
      load: () => {},
      content: {
        state: "loaded",
        tool: call.name,
        ...parts,
        ...(missing.length ? { missing } : {}),
        running: open,
        // The gateway cut the result it returned.
        ...(call.cut && call.text !== null ? { truncated: true } : {}),
        timing,
        ids,
        notes: ["From the history the gateway returned; this app keeps no more of this call."],
      },
    };
  }
  const state = env.rawState(found.step.id, found.runId);
  if (state.state === "pending") return { content: state.content, load: state.load };
  const raw: StepRaw | null = state.raw;
  const notes: string[] = [];
  if (state.cut) notes.push(state.cut);
  if (raw) {
    // The call's start as received: its arguments under the key the gateway sent them in.
    const callRec = rec(raw.call);
    const argsKey =
      raw.source === "live"
        ? callRec && "args" in callRec
          ? "args"
          : null
        : callRec && "arguments" in callRec
          ? "arguments"
          : callRec && "input" in callRec
            ? "input"
            : null;
    if (argsKey) parts.args = callRec![argsKey];
    else
      missing.push({
        label: "Arguments",
        text: callRec
          ? "The call's start as received names no arguments."
          : "This app received no start for this call, so its arguments are not here.",
      });
    // Its result as received, if one was.
    const resultRec = rec(raw.result);
    const received =
      raw.result === null || raw.result === undefined
        ? undefined
        : raw.source === "live" && resultRec && "result" in resultRec
          ? resultRec.result
          : raw.result;
    if (received !== undefined) {
      if (call.isError) parts.error = formatJson(received);
      else parts.result = received;
    } else if (!open)
      missing.push({
        label: "Result",
        text:
          raw.source === "history"
            ? `${env.on === undefined ? "The gateway" : atStart(env.on)}'s history holds no result for this call.`
            : "No result for this call was received.",
      });
  } else {
    notes.push(
      `This app no longer holds what ${env.on ?? "the gateway"} sent; only the texts it keeps of the call are here.`,
    );
    const argsText = found.step.argsText?.text;
    if (argsText !== undefined) {
      parts.args = argsText;
      parts.argsLabel = "Arguments, as this app keeps them";
    } else missing.push({ label: "Arguments", text: "This app keeps no arguments for this call." });
    if (call.text !== null && !open) {
      if (call.isError) parts.error = call.text;
      else parts.result = call.text;
      parts.resultLabel = call.isError
        ? "Error text, as this app keeps it"
        : "Result text, as this app keeps it";
    } else if (!open)
      missing.push({ label: "Result", text: "This app keeps no result for this call." });
  }
  // A connected service's call is named by its row in words, so its own name always stands here.
  const named = found.step.service !== undefined;
  if (!("args" in parts) && !("result" in parts) && !("error" in parts) && !open && !named)
    return {
      load: state.load,
      content: {
        state: "unavailable",
        reason: "Neither this call's arguments nor its result were received or kept.",
      },
    };
  return {
    load: state.load,
    content: {
      state: "loaded",
      tool: call.name,
      ...parts,
      ...(missing.length ? { missing } : {}),
      running: open,
      truncated: found.step.truncated || Boolean(state.cut),
      timing,
      ids,
      ...(notes.length ? { notes } : {}),
    },
  };
}

/** What the gateway sent for reasoning: each segment's event as received. */
export function thoughtRaw(
  thought: Thought,
  env: Pick<RawEnv, "rawState" | "sessionKey" | "on">,
): { content: RawContent; load: () => void } {
  const states = thought.segments.map((segment) => env.rawState(segment.id, segment.runId));
  const pending = states.find((s) => s.state === "pending");
  const load = () => states.forEach((s) => s.load());
  if (pending && pending.state === "pending") return { content: pending.content, load };
  const events: Array<[string, unknown]> = [];
  states.forEach((s, i) => {
    if (s.state !== "available" || !s.raw) return;
    const label =
      s.raw.source === "live"
        ? `Reasoning event as received${states.length > 1 ? ` (${i + 1})` : ""}`
        : `Reasoning as ${env.on ?? "the gateway"}'s history returned it${states.length > 1 ? ` (${i + 1})` : ""}`;
    events.push([label, s.raw.call]);
  });
  return {
    load,
    content: {
      state: "loaded",
      events,
      ids: [
        { label: "Reasoning", value: thought.id },
        { label: "Session", value: env.sessionKey },
      ],
      ...(events.length
        ? {}
        : {
            notes: [
              `${env.on === undefined ? "The gateway" : atStart(env.on)} did not keep this event.`,
            ],
          }),
    },
  };
}
