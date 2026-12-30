import type { DatabaseSync } from "node:sqlite";
import {
  MAX_WIDGETS_CHARS,
  showWidget,
  WidgetProblem,
  type WidgetData,
  type WidgetDesign,
  type WidgetSummary,
} from "@clawtrate/core";
import { isObject } from "./apps/shape.ts";
import { stmt } from "./statements.ts";
import type { Decider, Projector } from "./types.ts";

const MAX_WIDGETS = 12;
const GONE = "This bot has no such widget. Check widget_guide for its widgets.";
const VISIBLE = "FROM widgets w JOIN bots b ON b.id = w.bot_id WHERE b.status <> 'removed'";

interface StoredWidget {
  id: string;
  taskId: string;
  madeAt: number;
  design: WidgetDesign;
  data: WidgetData;
  asOf: number;
}

export const widgetView = (db: DatabaseSync) => ({
  shellWidgets: () => shellWidgets(db),
  widgetsFor(botId: string): StoredWidget[] {
    return stmt(
      db,
      `SELECT w.id, w.task_id, w.made_at, w.design_json, w.data_json, w.as_of ${VISIBLE} AND w.bot_id = ? ORDER BY w.rowid`,
    )
      .all(botId)
      .map((row) => ({
        id: String(row.id),
        taskId: String(row.task_id),
        madeAt: Number(row.made_at),
        design: JSON.parse(String(row.design_json)),
        data: JSON.parse(String(row.data_json)),
        asOf: Number(row.as_of),
      }));
  },
  // Count hidden widgets too, so restoring a bot always fits. UTF-8 bytes cover JSON characters.
  widgetRoom(id: string) {
    const row = stmt(
      db,
      "SELECT coalesce(sum(octet_length(summary_json) + 1), 0) AS used FROM widgets WHERE id <> ?",
    ).get(id)!;
    return MAX_WIDGETS_CHARS - Number(row.used) - 2;
  },
  hasWidgetInTask(taskId: string) {
    return stmt(db, "SELECT 1 FROM widgets WHERE task_id = ?").get(taskId) !== undefined;
  },
  hasWidgetsFor(botId: string) {
    return stmt(db, "SELECT 1 FROM widgets WHERE bot_id = ?").get(botId) !== undefined;
  },
  hasWidget(id: string) {
    return stmt(db, `SELECT 1 ${VISIBLE} AND w.id = ?`).get(id) !== undefined;
  },
});

// Keep the checked result so a busy chat doesn't lay out every widget again on each shell.
export const shellWidgets = (db: DatabaseSync): WidgetSummary[] =>
  stmt(db, `SELECT w.summary_json ${VISIBLE} ORDER BY w.rowid`)
    .all()
    .map((row) => JSON.parse(String(row.summary_json)));

const write: Decider = (state, { kind, payload, at }, newId) => {
  const { botId, taskId, widgetId } = payload;
  if (
    typeof botId !== "string" ||
    typeof taskId !== "string" ||
    state.task(taskId)?.botId !== botId ||
    state.bot(botId)?.status !== "ready"
  )
    return { refused: "A widget belongs to the bot making it in its own chat." };
  const widgets = state.widgetsFor(botId);
  const make = kind === "widget.make";
  const before = make ? undefined : widgets.find((each) => each.id === widgetId);
  if (make && widgets.length >= MAX_WIDGETS)
    return {
      refused: `A bot can keep at most ${MAX_WIDGETS} widgets. Update one or ask the person to remove one.`,
    };
  if (!make && !before) return { refused: GONE };
  if (payload.design === undefined && payload.data === undefined)
    return { refused: "Give a design, new values, or both." };
  const { design = before?.design, data = before?.data } = payload;
  if (!isObject(design) || !isObject(data))
    return { refused: "Give the widget's design and values as objects." };
  if (
    data.later !== undefined &&
    (!Array.isArray(data.later) ||
      data.later.some((each) => !isObject(each) || !isObject(each.values)))
  )
    return { refused: "later needs a list of moments, each with at and values." };
  // Changing the layout alone doesn't make the values any fresher.
  const asOf = before && payload.data === undefined ? before.asOf : at;
  let widget: WidgetSummary["widget"];
  try {
    widget = showWidget(design as unknown as WidgetDesign, data as unknown as WidgetData, asOf);
  } catch (error) {
    return {
      refused:
        error instanceof WidgetProblem
          ? error.message
          : "Check the blocks and values against widget_guide.",
    };
  }
  // The person picks a widget by its name, so two with the same name would be ambiguous.
  if (widgets.some((each) => each !== before && each.design.name.trim() === widget.name))
    return {
      refused: `You already have a widget named ${widget.name}. Update that one, or give this one another name.`,
    };
  const id = before?.id ?? newId();
  const summary: WidgetSummary = {
    id,
    botId,
    taskId: before?.taskId ?? taskId,
    madeAt: before?.madeAt ?? at,
    widget,
  };
  const json = JSON.stringify(summary);
  if (Buffer.byteLength(json) > state.widgetRoom(id))
    return {
      refused: "The widgets together are too large. Show fewer rows, sizes or later moments.",
    };
  return {
    events: [
      {
        kind: make ? "widget.made" : "widget.changed",
        payload: { widgetId: id, botId, taskId: summary.taskId },
        beside: { design, data, asOf, json },
      },
    ],
    effects: [],
  };
};

export const WIDGET_DECIDERS: Record<string, Decider> = {
  "widget.make": write,
  "widget.change": write,
  "widget.remove"(state, { payload: { widgetId } }) {
    if (typeof widgetId !== "string" || !state.hasWidget(widgetId))
      return { refused: "That widget is no longer available." };
    return { events: [{ kind: "widget.removed", payload: { widgetId } }], effects: [] };
  },
};

export const WIDGET_PROJECTORS: Record<string, Projector> = {
  "widget.made"(db, { payload, occurredAt }, { design, data, json }) {
    db.prepare(`INSERT INTO widgets (id, bot_id, task_id, design_json, data_json, summary_json, as_of, made_at, changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      String(payload.widgetId),
      String(payload.botId),
      String(payload.taskId),
      JSON.stringify(design),
      JSON.stringify(data),
      String(json),
      occurredAt,
      occurredAt,
      occurredAt,
    );
  },
  "widget.changed"(db, { payload, occurredAt }, { design, data, asOf, json }) {
    db.prepare(
      `UPDATE widgets SET design_json = ?, data_json = ?, summary_json = ?, as_of = ?, changed_at = ? WHERE id = ?`,
    ).run(
      JSON.stringify(design),
      JSON.stringify(data),
      String(json),
      Number(asOf),
      occurredAt,
      String(payload.widgetId),
    );
  },
  "widget.moved"(db, { payload }) {
    db.prepare(
      "UPDATE widgets SET task_id = ?1, summary_json = json_set(summary_json, '$.taskId', ?1) WHERE task_id = ?2",
    ).run(String(payload.taskId), String(payload.from));
  },
  "widget.removed"(db, { payload }) {
    db.prepare("DELETE FROM widgets WHERE id = ?").run(String(payload.widgetId));
  },
};
