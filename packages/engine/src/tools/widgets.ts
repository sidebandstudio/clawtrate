import { noDeviceMarkWords } from "@clawtrate/core";
import { z } from "zod";
import { readIn, readService, wordsMayUseProfile } from "../turns/speaker.ts";
import { reach } from "./apps.ts";
import { MAX_TOOL_RESULT_CHARS } from "./limits.ts";
import { askId, defineTool, refuse, type ToolContext } from "./tool.ts";
import { WIDGET_GUIDE } from "./widget-guide.ts";

const object = z.looseObject({});
const later = z.array(z.object({ at: z.union([z.string(), z.number()]), values: object }));

// A widget carries words across chats, including into unattended routines.
function allowed({ record, turnId, devices, computerName }: ToolContext) {
  const own = record.view((state) => {
    const turn = turnId && state.turn(turnId);
    return (
      wordsMayUseProfile(state, turnId) &&
      !readIn(state, turnId) &&
      (!turn || !readService(state, turn))
    );
  });
  if (!own) refuse("Use widgets in a chat with only the owner's words.");
  const phones = devices?.list().filter((each) => each.widgets !== undefined);
  if (!phones || phones.some((each) => each.widgets === "shown")) return;
  const noDeviceMark = devices?.noDeviceMark;
  if (phones.length && noDeviceMark?.()) {
    const why = "Only an iPhone marked as yours can show a widget.";
    refuse(
      phones.some((each) => noDeviceMark(each.id))
        ? `${why} ${noDeviceMarkWords(computerName?.())}`
        : why,
    );
  }
  refuse(
    phones.length > 0
      ? "Before you can make a widget, the person has to open Settings › Computers on their iPhone, choose this computer and tap Mark as yours."
      : "Before you can make a widget, the person has to open the newest Clawtrate app on an iPhone paired with this computer.",
  );
}

export const widgetGuide = defineTool({
  name: "widget_guide",
  description:
    "How to design an iPhone widget, and your own widgets with their ids, designs and values.",
  input: { widget: z.string().optional() },
  run({ widget }, context) {
    allowed(context);
    const all = context.record.view((state) => state.widgetsFor(context.botId));
    const widgets = widget === undefined ? all : all.filter(({ id }) => id === widget);
    const text = WIDGET_GUIDE + "\n\nYour widgets:\n" + JSON.stringify(widgets);
    if (text.length <= MAX_TOOL_RESULT_CHARS) return text;
    return (
      WIDGET_GUIDE +
      "\n\nCall widget_guide with widget (id) to read one in full:\n" +
      JSON.stringify(all.map(({ id, design }) => ({ id, name: design.name })))
    );
  },
});

export const makeWidget = defineTool({
  name: "make_widget",
  description: "Make an iPhone widget. Call widget_guide first.",
  input: {
    design: object,
    values: object.optional(),
    later: later.optional(),
    app: object.optional(),
  },
  run({ design, app, values = {}, later }, context) {
    allowed(context);
    const { botId, taskId, turnId } = context;
    if (typeof app?.id === "string") reach(context, app.id, "read");
    const payload = { botId, taskId, design, data: { values, later }, app };
    const id = turnId && askId("make_widget", turnId, payload, 1);
    const { receipt, committed } = context.commit("widget.make", payload, id);
    if (receipt.status === "refused") return refuse(receipt.error ?? "Refused.");
    const title = String(design.name).trim();
    const how = ` On your iPhone, touch and hold the Home Screen, tap Edit, then Add Widget. Choose Clawtrate, then pick ${title}.`;
    return {
      title: `[${receipt.made[0]}] ${title}`,
      text: `Made the widget ${title}.${how}\nKeep this id for updates: ${receipt.made[0]}`,
      ...(!committed && { existed: true as const }),
    };
  },
});

export const updateWidget = defineTool({
  name: "update_widget",
  description: "Replace all values of one of your widgets, change its design, or both.",
  input: {
    widget: z.string(),
    app: object.optional(),
    values: object.optional(),
    later: later.optional(),
    design: object.optional(),
  },
  run({ widget: widgetId, design, values, later, app }, context) {
    allowed(context);
    const { record, botId, taskId } = context;
    if (later !== undefined && values === undefined) return refuse("Give values with later.");
    const source =
      app ?? record.view((state) => state.widgetsFor(botId).find((w) => w.id === widgetId)?.app);
    if (typeof source?.id === "string") reach(context, source.id, "read");
    const data = values === undefined ? undefined : { values, later };
    const { receipt } = context.commit("widget.change", {
      botId,
      taskId,
      widgetId,
      design,
      data,
      app,
    });
    if (receipt.status === "refused") return refuse(receipt.error ?? "Refused.");
    const title = record.view((state) =>
      state
        .widgetsFor(botId)
        .find(({ id }) => id === widgetId)!
        .design.name.trim(),
    );
    return { title: `[${widgetId}] ${title}`, text: `Updated the widget ${title}.` };
  },
});
