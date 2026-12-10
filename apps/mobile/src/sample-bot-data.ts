import {
  emptyActivity,
  initialState,
  newRun,
  type ClawtrateState,
  type QuestionCard,
  type Step,
  type TranscriptItem,
} from "@clawtrate/core";

export const SAMPLE_NAME = "Sample bots";
export const SAMPLE_ROW_PROOF_ARG = "ClawtrateSampleRowProof";

const cleanupResult = "Removed temporary previews. The video library was left in place.";
const cleanupCall = { callId: "clear-previews", name: "clear_previews" };

const bots = [
  {
    id: "otto",
    name: "Otto",
    theme: "Home server",
    job: "Keep the home server tidy and easy to look after.",
    chats: [
      [
        "main",
        "Otto",
        "What can you help me with?",
        "I can help check the home server, make sense of a warning, or plan a change before you make it.",
      ],
      [
        "disk-space",
        "Free up space",
        "The media box is nearly full. Can you clear the old previews?",
        "**Found**\n\nOld video previews were taking up most of the space.\n\n**Changed**\n\nI cleared the previews and left the videos alone. There are 24 GB free now.",
      ],
      [
        "backup",
        "Check the backup",
        "Did last night's backup finish?",
        "Yes. The backup finished before breakfast. I checked that the newest photos are in it.",
      ],
    ],
  },
  {
    id: "marlow",
    name: "Marlow",
    theme: "Writing",
    job: "Draft and edit short pieces in your voice.",
    chats: [
      [
        "main",
        "Marlow",
        "What can you help me write?",
        "Give me a first pass or a few notes. I can help you find an opening, cut a long paragraph, or put together a draft.",
      ],
      [
        "garden-note",
        "Write a garden note",
        "Draft a short note for the garden noticeboard about Saturday's work.",
        "Here's a draft for the noticeboard.\n\nDraft post for the garden noticeboard\n\nWe'll be in the garden on Saturday morning to clear the paths and plant peas. Drop by when you can. Bring gloves if you have them.\n\nEnd draft",
      ],
      [
        "opening",
        "Shorten an opening",
        "Can you shorten “At this point in time, we have no plans to change the hours”?",
        "“We don't plan to change the hours.” You can lose the first seven words without losing the point.",
      ],
    ],
  },
  {
    id: "pip",
    name: "Pip",
    theme: "Planning",
    job: "Turn everyday plans into lists you can use.",
    chats: [
      [
        "main",
        "Pip",
        "What can you help me plan?",
        "I can put errands in order, make a packing list, or turn a loose idea for the weekend into a plan.",
      ],
      [
        "picnic",
        "Plan a picnic",
        "Put together a simple picnic for four.",
        "I planned for lunch. Pack sandwiches, sliced apples and water, and bring a blanket. An hour at the park should be plenty.",
      ],
      [
        "errands",
        "Saturday errands",
        "Put my Saturday errands in order.",
        "Pick up the library books first, then stop for groceries on the way home. Pick up anything cold last.",
      ],
    ],
  },
] as const;

export function sampleJob(botId: string): string | null {
  return bots.find((bot) => bot.id === botId)?.job ?? null;
}

export function sampleMessage(
  id: string,
  role: "user" | "assistant",
  text: string,
  timestamp: number,
): TranscriptItem {
  return { id, messageId: id, role, timestamp, blocks: [{ kind: "text", text }], model: null };
}

function answeredPicnic(runId: string, at: number): QuestionCard {
  return {
    id: "picnic-time",
    runId,
    status: "answered",
    questions: [
      {
        id: "time",
        header: "Picnic time",
        question: "When should the picnic start?",
        options: ["Lunch", "Afternoon"].map((label, index) => ({
          index,
          label,
          value: label,
          description: null,
        })),
        optionsOmitted: 0,
        multiSelect: false,
        allowsOther: true,
      },
    ],
    createdAt: at,
    expiresAt: null,
    answers: { time: ["Lunch"] },
    submitting: false,
    error: null,
    raw: null,
    ordinary: true,
    sent: null,
    settledBy: [],
  };
}

function previewCleanup(at: number): Step {
  return {
    id: `tool:${cleanupCall.callId}`,
    kind: "tool",
    title: "Clear old previews",
    toolName: cleanupCall.name,
    toolCallId: cleanupCall.callId,
    status: "done",
    startedAt: at,
    endedAt: at + 1000,
    argsText: null,
    output: null,
    result: { text: cleanupResult, totalChars: cleanupResult.length },
    error: null,
    approvalId: null,
    failureKind: null,
    truncated: false,
    replaceable: false,
    correction: 0,
    continuation: null,
    raw: null,
    rawSize: null,
  };
}

export function sampleState(now: number, visit: number, rowProof = false): ClawtrateState {
  const state: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayId: "sample-bots",
      gatewayName: SAMPLE_NAME,
      // As the engine welcomes a session that may only read (`welcomed` in the engine's client).
      scopes: ["read"],
      engine: true,
      computer: SAMPLE_NAME,
      target: visit,
      connectedAt: now,
    },
    routines: { ...initialState.routines, status: "loaded" },
    tasksByBot: {},
    transcripts: {},
  };
  const read = { target: visit, gatewayId: state.connection.gatewayId, connectedAt: now };
  state.discovery = { ...state.discovery, status: "ready", botsRead: read, tasksRead: read };
  state.bots = bots.map(({ id, name, theme }) => ({
    id,
    name,
    theme: rowProof && id === "otto" ? "Home server maintenance and backups" : theme,
    avatarUrl: null,
    emoji: null,
    isDefault: false,
    model: null,
  }));
  for (const { id, chats } of bots) {
    state.tasksByBot[id] = chats.map(([slug, title, prompt, reply], i) => {
      // Each visit gets new task keys so the existing run disclosures start folded again.
      const key = `agent:${id}:sample-${visit}-${slug}`;
      // The Simulator proof uses the same long time even if it runs around midnight.
      const at =
        rowProof && id === "otto" && slug === "main"
          ? new Date(now).setHours(22, 27, 0, 0)
          : now - (i + 1) * 60 * 60_000;
      const question = slug === "picnic";
      const activity = slug === "disk-space";
      const runId = `${key}:run`;
      const person = sampleMessage(`${key}:user`, "user", prompt, at - 4000);
      const bot = sampleMessage(`${key}:bot`, "assistant", reply, at);
      if (activity)
        bot.blocks.unshift({
          kind: "tool-call",
          ...cleanupCall,
          argumentsText: "{}",
          result: { text: cleanupResult, isError: false },
        });
      const row = {
        key,
        botId: id,
        title,
        // A row shows words, not a bold heading.
        preview: reply.split("\n").find((line) => line && !/^\*\*.*\*\*$/.test(line))!,
        updatedAt: at,
        isMain: slug === "main",
        sessionId: null,
        status: "done",
        unread: false,
      } as const;
      state.transcripts[key] = {
        ...emptyActivity,
        status: "ready",
        sessionKey: key,
        error: null,
        items: [person, question || activity ? { ...bot, runId } : bot],
        live: null,
        linkedRuns: {},
        interSession: [],
        mcpTools: {},
        hasMore: false,
        loadedAt: now,
        listedAs: { updatedAt: at, preview: row.preview },
        runs:
          question || activity
            ? [
                newRun(
                  runId,
                  {
                    state: "completed",
                    origin: "history",
                    bound: true,
                    anchorItemId: person.id,
                    textItemId: bot.id,
                    endedAt: at,
                    steps: activity ? [previewCleanup(at - 3000)] : [],
                  },
                  person.timestamp,
                ),
              ]
            : [],
        questions: question ? [answeredPicnic(runId, at - 3000)] : [],
      };
      return row;
    });
  }
  return state;
}
