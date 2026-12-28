// What tells apart the files of one name in the message box (#6484). Two can also be of one size,
// so each says its place among them, and when it was changed.
import { attachedSize } from "./file-limits.ts";
import { clockTime, daysAgo, exactDate, fullDate } from "./format.ts";

/**
 * For each file, in the order the box shows them: null where no other has its name, else its
 * `place` ("1 of 2") and when it was `changed`, to the second where the minute is the same. The time
 * is left out where it tells none of them apart, or isn't known.
 */
export function toldApartFiles(
  files: readonly { name: string; changed?: number | undefined }[],
): ({ place: string; changed: string | null } | null)[] {
  // One name can be written in two ways that look the same.
  const nameOf = (file: { name: string }) => file.name.normalize();
  return files.map((file) => {
    const same = files.filter((each) => nameOf(each) === nameOf(file));
    if (same.length === 1) return null;
    const place = `${same.indexOf(file) + 1} of ${same.length}`;
    const { changed = null } = file;
    const exact = same.map((each) => exactDate(each.changed ?? null));
    if (changed === null || new Set(exact).size === 1) return { place, changed: null };
    const minute = fullDate(changed);
    const at = same.some((each) => each !== file && fullDate(each.changed ?? null) === minute)
      ? exactDate(changed)
      : daysAgo(changed) === 0
        ? clockTime(changed)
        : minute;
    return { place, changed: `Changed ${at}` };
  });
}

/** Sent files have no change time. Count each position, even when two entries are the same object. */
export function messageFilePlaces(files: readonly ({ fileName: string } | { name: string })[]) {
  return toldApartFiles(
    files.map((file) => ({ name: "fileName" in file ? file.fileName : file.name })),
  ).map((twin) => twin?.place);
}

/** The size as it was in the box, with the copy's place when names repeat. */
export function messageFileDetail(bytes: number | null, place?: string): string {
  return [place, bytes === null ? "" : attachedSize(bytes)].filter(Boolean).join(" · ");
}
