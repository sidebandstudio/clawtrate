// Apps (#6634): `apps=<scene>` gives the fixture an engine that keeps apps, and answers their
// commands and reads as the engine would, short of the engine. The records last as long as the page.
//   none      no app yet
//   filled    Workouts with ten weeks of sets, Shopping list, and a budget that was a page
//   empty     the same apps with no record in them
//   offline   as filled, and the connection goes once an app has its records
//   unsaved   as filled, with one set logged on this device that never got in
//   chat      Workouts as Otto just made it, not saved yet, in the open task
// and for the sidebar, the library and what is done to an app (app-lists.ts):
//   some      five: two pinned, two opened lately, and one that only the library lists
//   many      fourteen, three of them pinned
//   long      the longest names an app can have, pinned, with a new design waiting
//   proposed  as some, with a new design of Workouts waiting
//   one-bot   as none, with one bot to ask
//   failing   as proposed, and every change to an app is refused
import {
  APP_RECORDS_PAGE,
  mergePageValues,
  gatewayStamp,
  sameStamp,
  type AppAccess,
  type AppChange,
  type AppExport,
  type AppDetail,
  type AppOp,
  type AppRecord,
  type AppSource,
  type AppSummary,
  type AppWriteOutcome,
  type BridgeCommand,
  type ClawtrateState,
  type RemovedApp,
} from "@clawtrate/core";
import { BUDGET, budgetHtml } from "../../../../tools/budget-page.ts";
import {
  SHOPPING_COLLECTIONS,
  SHOPPING_HTML,
  shoppingRecords,
  WORKOUT_COLLECTIONS,
  workoutRecords,
  workoutsHtml,
} from "../../../../tools/sample-apps.ts";
import { appsIn, isAppList, LISTS, withWorkoutsTask } from "./app-lists.ts";
import { OPEN_BOT, OPEN_TASK } from "./data.ts";
import { exchanged } from "./engine-task.ts";

const SCENES = [
  "none",
  "filled",
  "empty",
  "offline",
  "unsaved",
  "chat",
  "loading",
  "failed",
  "removed",
  "refused",
  "held",
  ...LISTS,
] as const;
export type AppsScene = (typeof SCENES)[number];
export const isAppsScene = (value: string | null): value is AppsScene =>
  SCENES.some((scene) => scene === value);

const MINUTE = 60_000;

interface Kept {
  source: string;
  collections: AppDetail["collections"];
  values?: AppDetail["values"];
  records: Map<string, AppRecord>;
  /** The record each change was of, the first change first. */
  changes: { record: AppRecord; before?: AppRecord; op: AppOp["op"]; at: number }[];
  versions: number;
  access: AppAccess[];
}
const kept = new Map<string, Kept>();
const removed = new Map<string, RemovedApp>();
let sceneNow: AppsScene;
let pagesSaved = 0;

const summary = (
  app: Pick<AppSummary, "id" | "name" | "icon" | "tint"> & Partial<AppSummary>,
  now: number,
): AppSummary => ({
  ...{ botId: OPEN_BOT, saved: true, taskId: OPEN_TASK },
  ...{ pinnedAt: null, openedAt: null, version: 1, proposed: null },
  changed: kept.get(app.id)!.changes.length,
  updatedAt: now,
  ...app,
});

const keep = (
  id: string,
  given: Omit<Kept, "records" | "changes" | "access" | "versions">,
  records: AppRecord[] = [],
) =>
  kept.set(id, {
    ...given,
    records: new Map(records.map((record) => [record.id, record])),
    changes: records.map((record) => ({ record, op: "add", at: record.createdAt })),
    versions: 1,
    access: [],
  });

export function appsScene(scene: AppsScene, state: ClawtrateState, now: number): ClawtrateState {
  sceneNow = scene;
  const filled = scene !== "empty" && scene !== "chat";
  const workouts = { source: workoutsHtml(now), collections: WORKOUT_COLLECTIONS };
  keep("app-workouts", workouts, filled ? workoutRecords(now) : []);
  const shopping = { source: SHOPPING_HTML, collections: SHOPPING_COLLECTIONS };
  keep("app-shopping", shopping, filled ? shoppingRecords(now) : []);
  keep("app-budget", {
    ...{ source: budgetHtml(), collections: [] },
    values: filled ? [["deposit", "on"]] : [],
  });
  if (isAppList(scene)) {
    const listed = appsIn(scene, now);
    for (const { id, version } of listed) {
      if (!kept.has(id)) keep(id, shopping, id === "app-trips" ? [] : shoppingRecords(now));
      kept.get(id)!.versions = version;
    }
    return {
      ...withWorkoutsTask(state, now),
      // The gateway's own unnamed bot isn't an engine's.
      bots: state.bots.filter(({ id }) => (scene === "one-bot" ? id === "pip" : id !== "main")),
      connection: { ...state.connection, engine: true, computer: "Devbox", apps: true },
      apps: listed.map((app) => ({ ...app, changed: kept.get(app.id)!.changes.length })),
    };
  }
  const looks = { id: "app-workouts", name: "Workouts", icon: "dumbbell", tint: "lime" } as const;
  const apps: AppSummary[] =
    scene === "none"
      ? []
      : scene === "chat"
        ? [summary({ ...looks, saved: false }, now)]
        : [
            summary({ ...looks, openedAt: now - 8 * MINUTE }, now),
            summary(
              {
                ...{ id: "app-shopping", name: "Shopping list", icon: "cart", tint: "green" },
                ...{ botId: "marlow", taskId: null, openedAt: now - 300 * MINUTE },
              },
              now,
            ),
            summary(
              { id: "app-budget", name: "Garden club budget", icon: "leaf", tint: "blue" },
              now,
            ),
          ];
  if (scene === "unsaved" || scene === "held" || scene === "refused") {
    const op: AppOp = {
      ...{ op: "add", id: "sets-waiting", collection: "sets" },
      values: {
        ...workoutRecords(now).at(-1)!.values,
        reps: 3,
      },
    };
    localStorage.setItem(
      `clawtrate.app-writes.${state.connection.gatewayId}.app-workouts:write-waiting`,
      JSON.stringify({
        id: "write-waiting",
        change: { ops: [op] },
        refused: scene === "refused" ? "This set changed on another device." : null,
      }),
    );
  }
  return {
    ...state,
    connection: { ...state.connection, engine: true, computer: "Devbox", apps: true },
    apps,
    ...(scene === "chat" && {
      transcripts: {
        ...state.transcripts,
        [OPEN_TASK]: exchanged(
          OPEN_TASK,
          OPEN_BOT,
          [
            {
              ask: "Make me something to log my lifts, with a chart for each one.",
              ...{ at: now - 4 * MINUTE, turn: "run-app", repliedAt: now - MINUTE },
              reply: "Here it is. Pick a lift, set the weight and reps, and log each set.",
              files: [
                {
                  ...{ id: "app-file", app: "app-workouts", name: "Workouts.html" },
                  ...{ type: "application/vnd.clawtrate.page", size: workouts.source.length },
                },
              ],
            },
          ],
          now,
        ),
      },
    }),
  };
}

const you = { kind: "person", you: true } as const;
function write(app: Kept, ops: readonly AppOp[]): AppWriteOutcome {
  const now = Date.now();
  const records = new Map(app.records);
  const changes: Kept["changes"] = [];
  for (const op of ops) {
    const was = records.get(op.id);
    if (op.op === "update" && op.collection !== undefined && op.collection !== was?.collection)
      return { outcome: "refused", why: "That entry belongs to another list." };
    if (
      op.op === "update" &&
      was &&
      Object.keys(op.set).every((key) => was.values[key] === op.set[key])
    )
      continue;
    if (op.op === "remove") {
      if (
        !was ||
        was.revision !== op.revision ||
        (op.collection !== undefined && op.collection !== was.collection)
      )
        return {
          outcome: "refused",
          why: "That entry changed since. Look at it again.",
          record: { id: op.id, now: was ?? null },
        };
      records.delete(op.id);
    } else if (op.op === "update" && was)
      records.set(op.id, {
        ...{ ...was, values: { ...was.values, ...op.set }, revision: was.revision + 1 },
        ...{ updatedAt: now, updatedBy: you },
      });
    else if (op.op === "add") {
      const fields = app.collections.find(({ key }) => key === op.collection)?.fields ?? [];
      const unset = Object.fromEntries(fields.map((field) => [field.key, field.default ?? null]));
      const revision =
        (app.changes.findLast((each) => each.record.id === op.id)?.record.revision ?? 0) + 1;
      records.set(op.id, {
        ...{ id: op.id, collection: op.collection, values: { ...unset, ...op.values } },
        ...{ revision, createdAt: now, createdBy: you, updatedAt: now, updatedBy: you },
      });
    }
    changes.push({
      record: records.get(op.id) ?? was!,
      ...(was && { before: was }),
      op: op.op,
      at: now,
    });
  }
  app.records = records;
  app.changes.push(...changes);
  return { outcome: "taken" };
}

type AppCommand = Extract<BridgeCommand, { stamp: unknown; appId: string }>;

/** The engine's answer to an app's command; null when `command` is none. */
export function appsCommand(
  command: BridgeCommand,
  state: () => ClawtrateState,
  set: (next: ClawtrateState) => void,
): Promise<unknown> | null {
  const apps = state().apps;
  if (!apps) return null;
  const said = answer(command, apps, state, set);
  return said === null ? null : said instanceof Error ? Promise.reject(said) : said;
}

function answer(
  command: BridgeCommand,
  apps: AppSummary[],
  state: () => ClawtrateState,
  set: (next: ClawtrateState) => void,
): Promise<unknown> | Error | null {
  const put = (next: AppSummary[]) => set({ ...state(), apps: next });
  const here = () =>
    "stamp" in command &&
    sameStamp(command.stamp as AppCommand["stamp"], gatewayStamp(state().connection)) &&
    state().connection.status === "connected";
  if (command.type === "listRemovedApps") return Promise.resolve([...removed.values()]);
  if (command.type === "savePageAsApp") {
    if (!here()) return new Error("Not connected.");
    const id = `app-page-${++pagesSaved}`;
    const { key, artifactId, values } = command;
    keep(id, { source: budgetHtml(), collections: [], values });
    const now = state();
    const open = now.transcripts[key]!;
    const looks = { id, name: BUDGET.title, icon: "globe", tint: "blue" } as const;
    set({
      ...now,
      apps: [...apps, summary(looks, Date.now())],
      transcripts: {
        ...now.transcripts,
        [key]: {
          ...open,
          items: open.items.map((item) =>
            item.files?.some((file) => file.artifactId === artifactId)
              ? {
                  ...item,
                  files: item.files.map((file) =>
                    file.artifactId === artifactId ? { ...file, app: id } : file,
                  ),
                }
              : item,
          ),
        },
      },
    });
    return Promise.resolve({ appId: id });
  }
  if (!("appId" in command)) return null;
  const { appId } = command as AppCommand;
  const app = kept.get(appId);
  const change = (next: Partial<AppSummary>) => {
    put(state().apps!.map((each) => (each.id === appId ? { ...each, ...next } : each)));
    return Promise.resolve();
  };
  if (!here()) return new Error("Not connected.");
  if (!app) return new Error("This app isn’t here any more.");
  const listed = apps.find(({ id }) => id === appId);
  if (command.type === "useAppVersion" && command.proposalOnly && command.n !== listed?.proposed)
    return new Error("That version isn't waiting for an answer.");
  if (
    sceneNow === "failing" &&
    !["openedApp", "writeApp"].includes(command.type) &&
    !/^read/.test(command.type)
  )
    return new Error("The engine didn't take it.");
  switch (command.type) {
    case "saveApp":
      return change({ saved: true });
    case "renameApp":
      return change({
        name: command.name ?? listed!.name,
        icon: command.icon ?? listed!.icon,
        tint: command.tint ?? listed!.tint,
      });
    case "pinApp":
      return change({ pinnedAt: command.pinned ? Date.now() : null });
    case "openedApp":
      return change({ openedAt: Date.now() });
    case "removeApp":
      removed.set(appId, {
        ...listed!,
        removedAt: Date.now(),
        purgedAt: Date.now() + 30 * 86_400_000,
        recordCount: app.records.size,
        ...(app.values && { page: true }),
      });
      put(apps.filter(({ id }) => id !== appId));
      return Promise.resolve();
    case "restoreApp": {
      if (command.removedAt !== undefined && command.removedAt !== removed.get(appId)?.removedAt)
        return new Error("This app was restored and deleted again. Check it before restoring it.");
      const {
        removedAt: _gone,
        purgedAt: _expiry,
        recordCount: _count,
        page: _page,
        ...back
      } = removed.get(appId)!;
      removed.delete(appId);
      put([...apps, back]);
      return Promise.resolve();
    }
    case "useAppVersion":
      app.versions = Math.max(app.versions, command.n);
      return change({
        version: command.n,
        proposed: listed!.proposed === command.n ? null : listed!.proposed,
      });
    case "setAsideAppVersion":
      return change({ proposed: null });
    case "setAppAccess": {
      const { botId, level } = command;
      const others = app.access.filter((each) => each.botId !== botId);
      app.access = level === "none" ? others : [...others, { botId, level }];
      return change({ updatedAt: listed!.updatedAt + 1 });
    }
    case "purgeApp":
      if (removed.get(appId)?.removedAt !== command.removedAt)
        return new Error(
          "This app was restored and deleted again. Check its entries before deleting it for good.",
        );
      removed.delete(appId);
      kept.delete(appId);
      return Promise.resolve();
    case "writeApp": {
      if (sceneNow === "unsaved") return Promise.resolve({ outcome: "unknown" });
      const outcome = write(app, command.ops);
      if (outcome.outcome === "taken") void change({ changed: app.changes.length });
      return Promise.resolve(outcome);
    }
    case "setAppValues": {
      const values = mergePageValues(app.values ?? [], command.was, command.set);
      if ("refused" in values) return Promise.resolve({ outcome: "refused", why: values.refused });
      app.values = values;
      void change({ updatedAt: listed!.updatedAt + 1 });
      return Promise.resolve({ outcome: "taken" });
    }
    case "readApp":
      return Promise.resolve({
        ...listed!,
        ...{ collections: app.collections, access: app.access, recordCount: app.records.size },
        versions: Array.from({ length: app.versions }, (_, i) => ({
          n: app.versions - i,
          note:
            appId === "app-workouts"
              ? i
                ? "Log sets by exercise"
                : "Show a chart for each exercise"
              : "",
          madeAt: listed!.updatedAt - i * 7 * 86_400_000,
          state: "used" as const,
          current: app.versions - i === listed!.version,
          madeBy: app.values
            ? you
            : {
                kind: "bot" as const,
                botId: listed!.botId,
                name: state().bots.find((bot) => bot.id === listed!.botId)!.name,
              },
        })),
        ...(app.values && { values: app.values }),
      } satisfies AppDetail);
    case "readAppSource":
      if (sceneNow === "loading") return new Promise(() => {});
      if (sceneNow === "failed") {
        sceneNow = "filled";
        return new Error("Couldn’t read the app.");
      }
      return Promise.resolve({
        ...{ n: command.n ?? 1, source: app.source, collections: app.collections },
      } satisfies AppSource);
    case "undoAppChange": {
      const entry = app.changes[command.change - 1]!;
      const { id, values, collection } = entry.record;
      if (app.changes.slice(command.change).some((each) => each.record.id === id))
        return new Error("That entry changed since. Look at it again.");
      write(app, [
        entry.op === "remove"
          ? { op: "add", id, collection, values }
          : entry.before
            ? { op: "update", id, set: entry.before.values, was: values }
            : { op: "remove", id, revision: entry.record.revision },
      ]);
      return change({ changed: app.changes.length });
    }
    case "readAppActivity": {
      const end = (command.before ?? app.changes.length + 1) - 1;
      const start = Math.max(0, end - 50);
      const changes = app.changes
        .slice(start, end)
        .reverse()
        .map(({ record, op, at, before }, i): AppChange => ({
          change: end - i,
          at,
          by: op === "remove" ? you : record.updatedBy,
          op,
          recordId: record.id,
          collection: record.collection,
          title: String(record.values.exercise ?? record.values.name ?? "entry"),
          fields: app.collections
            .find((c) => c.key === record.collection)!
            .fields.filter(({ key }) =>
              op === "update"
                ? before!.values[key] !== record.values[key]
                : key !== "exercise" && key !== "name" && record.values[key] != null,
            )
            .slice(0, op === "update" ? undefined : 3)
            .map(({ key, type, label }) => ({
              label,
              type,
              value: record.values[key]!,
              ...(op === "update" && { before: before!.values[key]! }),
            })),
          undoable: !app.changes.slice(end - i).some((each) => each.record.id === record.id),
        }));
      return Promise.resolve({ changes, next: start ? start + 1 : null });
    }
    case "exportApp":
    case "readAppRecords": {
      const from = Number(command.after ?? 0);
      const all = [...app.records.values()];
      const next = from + APP_RECORDS_PAGE;
      return Promise.resolve({
        ...(command.type === "exportApp" &&
          !command.after && {
            app: {
              ...listed!,
              kind: "html" as const,
              source: app.source,
              collections: app.collections,
              ...(app.values && { values: app.values }),
            },
          }),
        records: all.slice(from, next),
        next: next < all.length ? String(next) : null,
        changed: app.changes.length,
      } satisfies AppExport);
    }
    case "readAppChanges": {
      const ids = [...new Set(app.changes.slice(command.after).map((each) => each.record.id))];
      const records = ids.flatMap((id) => app.records.get(id) ?? []);
      if (sceneNow === "offline" || sceneNow === "held") set(connected(false, state()));
      if (sceneNow === "removed") setTimeout(() => put(apps.filter((each) => each !== listed)));
      if (sceneNow !== "failing" && sceneNow !== "unsaved") sceneNow = "filled";
      return Promise.resolve({
        records,
        removed: ids.filter((id) => !app.records.has(id)),
        changed: app.changes.length,
      });
    }
    default:
      return null;
  }
}

/** The connection going, or coming back. */
export const connected = (up: boolean, state: ClawtrateState): ClawtrateState => ({
  ...state,
  connection: { ...state.connection, status: up ? "connected" : "reconnecting" },
});
