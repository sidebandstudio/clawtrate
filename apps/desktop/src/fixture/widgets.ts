import { showWidget, type ClawtrateState, type WidgetDesign } from "@clawtrate/core";
import { SAMPLES } from "../../../../packages/core/test/widget-samples.ts";
import { OPEN_BOT, OPEN_TASK } from "./data.ts";
import { exchanged, type Exchange } from "./engine-task.ts";

const MINUTE = 60_000;
const training = {
  ...SAMPLES.training!,
  ask: "Make me a widget that tracks my best squat.",
  reply: "Here’s your best lift and how it’s changed over eight weeks.",
};
const all: WidgetDesign = {
  ...training.design,
  sizes: {
    ...training.design.sizes,
    large: {
      type: "column",
      gap: "large",
      items: [
        { type: "text", text: "Best squat", style: "label" },
        { type: "text", text: "{best} lb", style: "hero" },
        { type: "text", text: "{change}", tone: "good" },
        { type: "chart", points: "{weeks}", ends: true },
        { type: "text", text: "Next session", style: "label" },
        { type: "text", text: "{next}", style: "title" },
      ],
    },
    circular: { type: "text", text: "{best}", style: "title" },
    rectangular: {
      type: "column",
      items: [
        { type: "text", text: "Squat · {best} lb", style: "title" },
        { type: "text", text: "{change}", style: "note" },
      ],
    },
    inline: { type: "text", text: "Squat · {best} lb" },
  },
};

export function widgetsScene(scene: string, state: ClawtrateState, now: number): ClawtrateState {
  const samples = {
    chat: training,
    all: { ...training, design: all },
    needs: {
      ...SAMPLES.morning!,
      ask: "Make a widget for my morning brief.",
      reply: "I put what needs you above the day’s plans.",
    },
    old: {
      ...SAMPLES.servers!,
      ask: "Show my home server on a widget.",
      reply: "I’ll check the server every half hour.",
    },
    timer: {
      ...SAMPLES.timer!,
      data: {
        values: {
          ...SAMPLES.timer!.data.values,
          since: now - 36 * MINUTE,
          until: now + 84 * MINUTE,
        },
      },
      ask: "Make a timer for my bread dough.",
      reply: "It counts down to the end of the second rise.",
    },
    buttons: {
      ...SAMPLES.dinner!,
      ask: "Make a widget with tonight’s dinner.",
      reply: "Tap a button on it to change the dinner or ask for the shopping list.",
    },
    updated: training,
    replaced: training,
  };
  if (!Object.hasOwn(samples, scene)) return state;
  const { design, data, ask, reply } = samples[scene as keyof typeof samples];
  const madeAt = now - (scene === "old" ? 180 : 4) * MINUTE;
  const widget = showWidget(design, data, scene === "updated" ? now - MINUTE : madeAt);
  const work = (engineTool: string) => [
    {
      id: engineTool,
      kind: "tool_call",
      title: engineTool,
      engineTool,
      engineTitle: `[${scene}] ${widget.name}`,
    },
  ];
  const exchanges: Exchange[] = [
    {
      turn: "made",
      at: madeAt - MINUTE,
      ask,
      work: work("make_widget"),
      reply,
      repliedAt: madeAt,
    },
  ];
  if (scene === "updated")
    exchanges.push({
      turn: "updated",
      at: now - 2 * MINUTE,
      ask: "I just hit 225 lb. Update my widget.",
      work: work("update_widget"),
      reply: "Your new best is 225 lb.",
      repliedAt: now - MINUTE,
    });
  return {
    ...state,
    connection: { ...state.connection, engine: true, computer: "Devbox", widgets: true },
    widgets: [
      {
        id: scene === "replaced" ? "new" : scene,
        botId: OPEN_BOT,
        taskId: scene === "replaced" ? "another" : OPEN_TASK,
        madeAt,
        widget,
      },
    ],
    tasksByBot: {
      ...state.tasksByBot,
      [OPEN_BOT]: state.tasksByBot[OPEN_BOT]!.map((task) =>
        task.key === OPEN_TASK ? { ...task, title: `${widget.name} widget` } : task,
      ),
    },
    transcripts: {
      ...state.transcripts,
      [OPEN_TASK]: exchanged(OPEN_TASK, OPEN_BOT, exchanges, now),
    },
  };
}
