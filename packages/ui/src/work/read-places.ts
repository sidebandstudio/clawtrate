// Where a person was reading (F-634): for each task, the handed-over file open
// when they left it, and for each file read, its view and the line or block
// that was at the top. Kept in memory for this session only, never written to
// disk, to this device's preferences or to the gateway, and only for the
// gateway it was kept on: on another gateway it is emptied, as the back and
// forward history is (`history.ts`). At most `MAX_READ_PLACE_TASKS` tasks and
// `MAX_READ_PLACE_FILES` files a task, the least recently read going first.

import { MAX_READ_PLACE_FILES, MAX_READ_PLACE_TASKS } from "@clawtrate/core";
import type { ArtifactRequest } from "./ArtifactReader.tsx";
import type { CellAt } from "./table-copy.ts";
import type { Sort } from "./table-order.ts";

/** The gateway a memory is kept for: the host's target and the gateway's identity. */
export type PlaceGateway = { target: number; gatewayId: string | null };

/** The gateway of a connection, as the memory keeps it. */
export const gatewayOf = (connection: PlaceGateway): PlaceGateway => ({
  target: connection.target,
  gatewayId: connection.gatewayId,
});

/** The first visible block and how far into it the view begins. In a margin,
 * keep the space above the block in pixels so the next page doesn't jump up. */
export type Top = { at: number; within: number; gap?: number };

/**
 * One file's place: for the content it was read in (`version`), the view last chosen and the top.
 * Open for more of a file's place, such as a PDF's page and zoom or a picture's zoom.
 */
export type KeptPlace = {
  version: string;
  view: string | null;
  top: Top | null;
  /** A PDF's page at the top of its viewer and how far into it (#1370). */
  page?: Top;
  /** The zoom it was read at: a PDF's ("fit" or a share), or the pane's picture's view (null is fit). */
  zoom?: KeptZoom;
  /** Where a recording or video was paused or closed, in seconds from its start. */
  played?: number;
  /**
   * Each table's selected cells (#3864), by its sheet in a spreadsheet ("" for a file's one table):
   * a `Map`, so any sheet's name is only a name.
   */
  cells?: ReadonlyMap<string, KeptCells>;
};

/**
 * A table's selected cells by the file's own rows and columns, never by where they are shown: the
 * cell the range started from and the one it reaches, each with its row in the file (0 is the
 * first row under the heading); the order and filter the rows were shown in, which the table
 * takes back when it is drawn again.
 */
export type KeptCells = { anchor: CellAt; focus: CellAt } & ShownAs;
/** The order and filter a table's rows are shown in. */
export type ShownAs = { sort: Sort; query: string };

/** The zoom a file was read at: one small field, two numbers' worth at most. */
export type KeptZoom =
  | { kind: "pdf"; zoom: "fit" | number }
  | { kind: "picture"; view: { scale: number; x: number; y: number } | null };

/** Where a file is kept: the gateway, the task and the file. */
export type PlaceWhere = { gateway: PlaceGateway; taskKey: string; fileKey: string };

type TaskPlaces = { open: ArtifactRequest | null; files: Map<string, KeptPlace> };

let keptOn: PlaceGateway = { target: Number.NaN, gatewayId: null };
const tasks = new Map<string, TaskPlaces>();
const onEmpty = new Set<() => void>();

/** Run `clear` whenever the memory is emptied for another gateway (other session memories). */
export function whenEmptied(clear: () => void) {
  onEmpty.add(clear);
}

/**
 * Whether `now` may be the gateway `was` was: the same target, and the same identity once both
 * are known. Another target, a removal included, is another gateway whatever it turns out to be.
 */
export const sameGateway = (was: PlaceGateway, now: PlaceGateway) =>
  was.target === now.target &&
  (was.gatewayId === null || now.gatewayId === null || was.gatewayId === now.gatewayId);

/**
 * Whether the memory may be used for `gateway`, emptying it first when it was kept for another.
 * Nothing is read or kept while the gateway's identity isn't known.
 */
export function placesOn(gateway: PlaceGateway): boolean {
  if (!sameGateway(keptOn, gateway)) {
    keptOn = { target: gateway.target, gatewayId: gateway.gatewayId };
    tasks.clear();
    for (const clear of onEmpty) clear();
  } else if (keptOn.gatewayId === null && gateway.gatewayId !== null) {
    keptOn = { target: gateway.target, gatewayId: gateway.gatewayId };
  }
  return gateway.gatewayId !== null && keptOn.gatewayId === gateway.gatewayId;
}

/** The task's places, read now: it becomes the most recently read, and the oldest past the bound go. */
function taskOf(gateway: PlaceGateway, taskKey: string, make: boolean): TaskPlaces | null {
  if (!placesOn(gateway)) return null;
  let task = tasks.get(taskKey);
  if (!task && !make) return null;
  task ??= { open: null, files: new Map() };
  tasks.delete(taskKey);
  tasks.set(taskKey, task);
  while (tasks.size > MAX_READ_PLACE_TASKS) tasks.delete(tasks.keys().next().value!);
  return task;
}

/** The place a file was read at, or null: it becomes the most recently read. */
export function keptPlace(where: PlaceWhere): KeptPlace | null {
  const files = taskOf(where.gateway, where.taskKey, false)?.files;
  const place = files?.get(where.fileKey);
  if (!files || !place) return null;
  files.delete(where.fileKey);
  files.set(where.fileKey, place);
  return place;
}

/** Keep a file's place, as the most recently read. */
export function keepPlace(where: PlaceWhere, place: KeptPlace) {
  const files = taskOf(where.gateway, where.taskKey, true)?.files;
  if (!files) return;
  files.delete(where.fileKey);
  files.set(where.fileKey, place);
  while (files.size > MAX_READ_PLACE_FILES) files.delete(files.keys().next().value!);
}

/** A PDF's page kept for this content, or null; read without making the file the newest. */
export function keptPage(where: PlaceWhere, version: string): Top | null {
  const place = taskOf(where.gateway, where.taskKey, false)?.files.get(where.fileKey);
  return place?.version === version ? (place.page ?? null) : null;
}

/** Keep a PDF's page with its file's place, for the content the place was kept for only. */
export function keepPage(where: PlaceWhere, version: string, page: Top) {
  const files = taskOf(where.gateway, where.taskKey, false)?.files;
  const place = files?.get(where.fileKey);
  if (!files || place?.version !== version) return;
  files.set(where.fileKey, { ...place, page });
}

/** The zoom kept for this content, or null; read without making the file the newest. */
export function keptZoom(where: PlaceWhere, version: string): KeptZoom | null {
  const place = taskOf(where.gateway, where.taskKey, false)?.files.get(where.fileKey);
  return place?.version === version ? (place.zoom ?? null) : null;
}

/** Keep the zoom with its file's place, for the content the place was kept for only. */
export function keepZoom(where: PlaceWhere, version: string, zoom: KeptZoom) {
  const files = taskOf(where.gateway, where.taskKey, false)?.files;
  const place = files?.get(where.fileKey);
  if (!files || place?.version !== version) return;
  files.set(where.fileKey, { ...place, zoom });
}

/** Where a recording was paused or closed, for this content, or null; read without making it the newest. */
export function keptPlayed(where: PlaceWhere, version: string): number | null {
  const place = taskOf(where.gateway, where.taskKey, false)?.files.get(where.fileKey);
  return place?.version === version ? (place.played ?? null) : null;
}

/**
 * Keep where a recording was paused or closed, for the content the place was kept for only. A
 * player that closes once the memory is another gateway's keeps nothing, and empties nothing.
 */
export function keepPlayed(where: PlaceWhere, version: string, played: number) {
  if (!sameGateway(keptOn, where.gateway)) return;
  const files = taskOf(where.gateway, where.taskKey, false)?.files;
  const place = files?.get(where.fileKey);
  if (!files || place?.version !== version) return;
  files.set(where.fileKey, { ...place, played });
}

/** A sheet's key among a file's kept cells: its name, or "" for a file's one table. */
const sheetKey = (sheet: string | null) => sheet ?? "";

/**
 * The cells kept for the table of `sheet` (null for a file's one table) in this content, or null;
 * read without making the file the newest.
 */
export function keptCells(
  where: PlaceWhere,
  version: string,
  sheet: string | null,
): KeptCells | null {
  const place = taskOf(where.gateway, where.taskKey, false)?.files.get(where.fileKey);
  return place?.version === version ? (place.cells?.get(sheetKey(sheet)) ?? null) : null;
}

/**
 * Keep the table's selected cells with the file's place, for the content the place was kept for
 * only; null forgets them. Kept through expanding and closing the viewer, so the file opens again
 * with the same cells selected.
 */
export function keepCells(
  where: PlaceWhere,
  version: string,
  sheet: string | null,
  cells: KeptCells | null,
) {
  if (!sameGateway(keptOn, where.gateway)) return;
  const files = taskOf(where.gateway, where.taskKey, false)?.files;
  const place = files?.get(where.fileKey);
  if (!files || place?.version !== version) return;
  // Each sheet keeps its own: another sheet's cells stay as they are.
  const kept = new Map(place.cells);
  if (cells) kept.set(sheetKey(sheet), cells);
  else kept.delete(sheetKey(sheet));
  const next: KeptPlace = { ...place };
  if (kept.size > 0) next.cells = kept;
  else delete next.cells;
  files.set(where.fileKey, next);
}

/**
 * The reader's own place kept again, its view and top: the page, the zoom, the position and the
 * selected cells kept with it stay, for the same content only; another content's place starts
 * without them.
 */
export function keepRead(
  where: PlaceWhere,
  place: Omit<KeptPlace, "page" | "zoom" | "played" | "cells">,
) {
  const page = keptPage(where, place.version);
  const zoom = keptZoom(where, place.version);
  const played = keptPlayed(where, place.version);
  const old = taskOf(where.gateway, where.taskKey, false)?.files.get(where.fileKey);
  const cells = old?.version === place.version ? old.cells : undefined;
  keepPlace(where, {
    ...place,
    ...(page ? { page } : {}),
    ...(zoom ? { zoom } : {}),
    ...(played !== null ? { played } : {}),
    ...(cells ? { cells } : {}),
  });
}

/** Forget a file's place: its content is not the content it was kept for. */
export function dropPlace(where: PlaceWhere) {
  taskOf(where.gateway, where.taskKey, false)?.files.delete(where.fileKey);
}

/** The handed-over file open when the person left the task, or null. */
export function keptOpen(gateway: PlaceGateway, taskKey: string): ArtifactRequest | null {
  return taskOf(gateway, taskKey, false)?.open ?? null;
}

/** Keep the handed-over file open in the task now; null when none is (closed on purpose too). */
export function keepOpen(gateway: PlaceGateway, taskKey: string, request: ArtifactRequest | null) {
  if (request === null && !tasks.has(taskKey)) return;
  const task = taskOf(gateway, taskKey, true);
  if (task) task.open = request;
}

/** A handed-over file's key: its message and the gateway's id for it, or its name when it has none. */
export const handedFileKey = (file: ArtifactRequest["file"]) =>
  `artifact:${file.messageId ?? ""}:${file.artifactId ?? `name:${file.name}`}`;
