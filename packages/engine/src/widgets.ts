import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MAX_WIDGETS_CHARS,
  showWidget,
  WidgetProblem,
  type WidgetData,
  type WidgetDesign,
  type WidgetSummary,
} from "@clawtrate/core";
import { APPS_OFF } from "./apps/on.ts";
import {
  appWidgetData,
  fitAppValues,
  midnight,
  widgetApp,
  type SharedRecords,
  type WidgetApp,
} from "./apps/widget.ts";
import { keptFromBot } from "./connections/google-models.ts";
import type { EngineRecord } from "./record.ts";
import { isObject } from "./apps/shape.ts";
import { MAX_WAIT_MS } from "./worker.ts";
import { stmt } from "./statements.ts";
import type { Decider, Projector, StateView } from "./types.ts";

const MAX_WIDGETS = 12;
// Leave room for staleAt even when the last successful layout filled the shell.
const STALE_BYTES = 32;
const GONE = "This bot has no such widget. Check widget_guide for its widgets.";
const VISIBLE = "FROM widgets w JOIN bots b ON b.id = w.bot_id WHERE b.status <> 'removed'";

interface StoredWidget {
  id: string;
  taskId: string;
  madeAt: number;
  app?: WidgetApp;
  design: WidgetDesign;
  data: WidgetData;
  asOf: number;
}

export const widgetView = (db: DatabaseSync) => ({
  shellWidgets: () => shellWidgets(db),
  widgetsFor(botId: string): StoredWidget[] {
    return stmt(
      db,
      `SELECT w.id, w.task_id, w.made_at, w.design_json, w.data_json, w.app_json, w.as_of ${VISIBLE} AND w.bot_id = ? ORDER BY w.rowid`,
    )
      .all(botId)
      .map((row) => ({
        id: String(row.id),
        taskId: String(row.task_id),
        madeAt: Number(row.made_at),
        design: JSON.parse(String(row.design_json)),
        ...(row.app_json && { app: JSON.parse(String(row.app_json)) }),
        data: JSON.parse(String(row.data_json)),
        asOf: Number(row.as_of),
      }));
  },
  widgetRecords(appId: string, collection: string, since: number, limit: number) {
    return stmt(
      db,
      `SELECT created_at, values_json FROM app_records
      WHERE app_id = ? AND collection = ? AND created_at >= ?
      ORDER BY created_at DESC, id DESC LIMIT ?`,
    )
      .all(appId, collection, since, limit)
      .map((row) => ({
        createdAt: Number(row.created_at),
        values: JSON.parse(String(row.values_json)),
      }));
  },
  // Count hidden widgets too, so restoring a bot always fits. UTF-8 bytes cover JSON characters.
  widgetRoom(id: string) {
    const row = stmt(
      db,
      `SELECT coalesce(sum(octet_length(summary_json) + 1 + CASE WHEN app_json IS NULL THEN 0 ELSE ${STALE_BYTES} END), 0) AS used FROM widgets WHERE id <> ?`,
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

function draw(
  state: StateView,
  botId: string,
  taskId: string,
  design: WidgetDesign,
  data: WidgetData,
  asOf: number,
  app?: WidgetApp,
  shared?: SharedRecords,
) {
  if (!app) return showWidget(design, data, asOf);
  const saved = state.app(app.id);
  if (
    APPS_OFF ||
    !saved?.saved ||
    state.appLevel(saved, botId) === "none" ||
    keptFromBot(state, app.id, botId, { taskId })
  )
    throw new WidgetProblem("Choose a saved app this bot can read. Check list_apps.");
  const shown = appWidgetData(
    saved.collections,
    (key, since, limit) => state.widgetRecords(app.id, key, since, limit),
    app.values,
    data,
    asOf,
    shared,
  );
  fitAppValues(design, app.values, saved.collections, shown);
  try {
    const widget = showWidget(design, { ...data, values: shown.values }, asOf, shown.later);
    delete widget.staleAt;
    return widget;
  } catch (error) {
    // A layout error can quote a value from an entry. Keep it out of the receipt.
    if (error instanceof WidgetProblem && error.message.startsWith("values: are over")) throw error;
    throw new WidgetProblem(
      "Check the design against widget_guide. Use when for values that can be empty.",
    );
  }
}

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
  if (payload.design === undefined && payload.data === undefined && payload.app === undefined)
    return { refused: "Give a design, new values, or both." };
  const { design = before?.design, data = before?.data, app: source = before?.app } = payload;
  if (!isObject(design) || !isObject(data) || !isObject(data.values))
    return { refused: "Give the widget's design and values as objects." };
  if (
    data.later !== undefined &&
    (!Array.isArray(data.later) ||
      data.later.some((each) => !isObject(each) || !isObject(each.values)))
  )
    return { refused: "later needs a list of moments, each with at and values." };
  // Changing the layout alone doesn't make the values any fresher.
  const asOf = before && !source && payload.data === undefined ? before.asOf : at;
  let widget: WidgetSummary["widget"];
  let app: WidgetApp | undefined;
  try {
    app = source === undefined ? undefined : widgetApp(source);
    widget = draw(
      state,
      botId,
      taskId,
      design as unknown as WidgetDesign,
      data as unknown as WidgetData,
      asOf,
      app,
    );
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
    ...(app && { appId: app.id }),
    widget,
  };
  const json = JSON.stringify(summary);
  if (Buffer.byteLength(json) + (app ? STALE_BYTES : 0) > state.widgetRoom(id))
    return {
      refused: "The widgets together are too large. Show fewer rows, sizes or later moments.",
    };
  return {
    events: [
      {
        kind: make ? "widget.made" : "widget.changed",
        payload: { widgetId: id, botId, taskId: summary.taskId },
        beside: { design, data, app, asOf, json },
      },
    ],
    effects: [],
  };
};

export const WIDGET_DECIDERS: Record<string, Decider> = {
  "widget.make": write,
  "widget.change": write,
  "widget.refresh"(_state, { payload: { widgetId, botId, taskId, json } }) {
    return {
      events: [{ kind: "widget.changed", payload: { widgetId, botId, taskId }, beside: { json } }],
      effects: [],
    };
  },
  "widget.remove"(state, { payload: { widgetId } }) {
    if (typeof widgetId !== "string" || !state.hasWidget(widgetId))
      return { refused: "That widget is no longer available." };
    return { events: [{ kind: "widget.removed", payload: { widgetId } }], effects: [] };
  },
};

export const WIDGET_PROJECTORS: Record<string, Projector> = {
  "widget.made"(db, { payload, occurredAt }, { design, data, app, json }) {
    db.prepare(`INSERT INTO widgets (id, bot_id, task_id, design_json, data_json, app_json, summary_json, as_of, made_at, changed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      String(payload.widgetId),
      String(payload.botId),
      String(payload.taskId),
      JSON.stringify(design),
      JSON.stringify(data),
      app ? JSON.stringify(app) : null,
      String(json),
      occurredAt,
      occurredAt,
      occurredAt,
    );
  },
  "widget.changed"(db, { payload, occurredAt }, { design, data, app, asOf, json }) {
    if (!design) {
      db.prepare(
        "UPDATE widgets SET summary_json = ?1, as_of = json_extract(?1, '$.widget.asOf'), changed_at = ?2 WHERE id = ?3",
      ).run(String(json), occurredAt, String(payload.widgetId));
      return;
    }
    db.prepare(
      `UPDATE widgets SET design_json = ?, data_json = ?, app_json = ?, summary_json = ?, as_of = ?, changed_at = ? WHERE id = ?`,
    ).run(
      JSON.stringify(design),
      JSON.stringify(data),
      app ? JSON.stringify(app) : null,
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

export function followAppWidgets(record: EngineRecord, db: DatabaseSync, clock = () => Date.now()) {
  if (APPS_OFF) return;
  const pending = new Set<string>();
  function schedule(appId: string) {
    if (pending.has(appId)) return;
    pending.add(appId);
    record.retryLater(() => {
      pending.delete(appId);
      const rows = stmt(
        db,
        `SELECT w.summary_json, w.design_json, w.data_json, w.app_json
        ${VISIBLE} AND json_extract(w.app_json, '$.id') = ?`,
      ).all(appId);
      const at = clock();
      const shared: SharedRecords | undefined = rows.length > 1 ? new Map() : undefined;
      for (const row of rows) {
        const summary: WidgetSummary = JSON.parse(String(row.summary_json));
        const { id: widgetId, taskId, botId, widget } = summary;
        const json = record.view((state) => {
          let next: WidgetSummary["widget"] | undefined;
          try {
            next = draw(
              state,
              botId,
              taskId,
              JSON.parse(String(row.design_json)),
              JSON.parse(String(row.data_json)),
              at,
              JSON.parse(String(row.app_json)),
              shared,
            );
          } catch (error) {
            if (!(error instanceof WidgetProblem)) throw error;
          }
          // The first moment starts at the refresh itself, even when nothing changed.
          if (
            next &&
            widget.staleAt === undefined &&
            JSON.stringify(next.moments[0]!.sizes) === JSON.stringify(widget.moments[0]!.sizes) &&
            JSON.stringify(next.moments.slice(1)) === JSON.stringify(widget.moments.slice(1))
          )
            return;
          if (next) {
            const text = JSON.stringify({ ...summary, widget: next });
            if (Buffer.byteLength(text) + STALE_BYTES <= state.widgetRoom(widgetId)) return text;
          }
          if (widget.staleAt !== undefined) return;
          return JSON.stringify({
            ...summary,
            widget: {
              ...widget,
              staleAt: widget.asOf,
              moments: [widget.moments.findLast((moment) => moment.at <= at) ?? widget.moments[0]!],
            },
          });
        });
        if (json)
          record.commit({
            id: randomUUID(),
            kind: "widget.refresh",
            at,
            payload: { widgetId, taskId, botId, json },
          });
      }
    }, [1000, 1000, 10000]);
  }
  function all() {
    for (const row of stmt(
      db,
      "SELECT DISTINCT json_extract(app_json, '$.id') AS id FROM widgets WHERE app_json IS NOT NULL",
    ).all())
      schedule(String(row.id));
  }
  record.subscribe(({ kind, payload }) => {
    if (
      kind === "app.written" ||
      kind === "app.removed" ||
      kind === "app.restored" ||
      kind === "app.access.changed" ||
      kind === "app.version.used"
    )
      schedule(String(payload.appId));
    if (kind === "bot.settled" && payload.status === "ready" && payload.entry === null) all();
  });
  let next: number | undefined;
  function daily() {
    const now = clock();
    const tomorrow = midnight(now, 1);
    if (next !== tomorrow) all();
    next = tomorrow;
    record.retryLater(daily, [Math.min(MAX_WAIT_MS, tomorrow - now)]);
  }
  daily();
}
