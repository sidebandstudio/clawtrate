// Which bots, chats and routines of a home came over before. The record keeps each by a source that
// starts with its home's id, made from the path the home was reached by. A disk may take one folder
// by several paths, so the id each is recorded under comes first, whichever path that was made from;
// only a home that has none gets a new one (`homeIds`).
import { homeIds, type OpenClawHome, type OpenClawSchedule } from "@clawtrate/import";
import type { StateView } from "../types.ts";
import type { Product } from "./record.ts";

/** Each bot of the home by its id, and each of its schedules, with the source it is recorded by. */
export interface Sources {
  bots: Map<string, string>;
  schedules: Map<OpenClawSchedule, string>;
}

/** The sources of `home`; `names` are other paths it may have been reached by. */
export function sourcesOf(
  state: StateView,
  product: Product,
  home: OpenClawHome,
  names: readonly string[],
): Sources {
  const ids = homeIds(home.dir, names);
  const known = ids.find((id) => state.hasSourceOf(`${product}:${id}:`)) ?? (ids.at(-1) as string);
  const sourceOf = (rest: string, isKnown: (source: string) => boolean): string => {
    const source = (id: string) => `${product}:${id}:${rest}`;
    return ids.map(source).find(isKnown) ?? source(known);
  };
  return {
    bots: new Map(
      home.bots.map(({ id }) => [
        id,
        sourceOf(id, (source) => state.botOfSource(source) !== undefined),
      ]),
    ),
    // A schedule is kept by its home and job, whichever bot runs it.
    schedules: new Map(
      home.schedules.map((schedule) => [
        schedule,
        sourceOf(
          `schedule:${schedule.source.agent ?? ""}:${schedule.source.job ?? ""}`,
          (source) =>
            state.checkInOfSource(source) !== undefined || state.checkInSourceRemoved(source),
        ),
      ]),
    ),
  };
}
