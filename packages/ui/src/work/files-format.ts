// Words and numbers the Files tab writes (work-pane.md, sections 4 and 8).

import type { FileLimit, WorkMachine } from "@clawtrate/core";

/** "820 B", "2.4 KB", "14 MB": binary units, one decimal below 10. */
export function formatSize(bytes: number | null): string {
  if (bytes === null) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const shown = value < 9.95 ? value.toFixed(1) : String(Math.round(value));
  return `${shown.replace(/\.0$/, "")} ${units[unit]}`;
}

/**
 * A name split so a long one is cut in the middle and keeps its end: "disk-report-…-final.md".
 * Never within a character as a person sees it, such as an emoji.
 */
export function nameParts(name: string): { start: string; end: string } {
  if (name.length <= 16) return { start: name, end: "" };
  const keep = Math.min(10, Math.max(name.length - name.lastIndexOf(".") + 3, 8));
  const cut = name.length - keep;
  const characters =
    typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en").segment(name) : undefined;
  // A browser without it still never cuts within a code point.
  const half = /[\uDC00-\uDFFF]/.test(name[cut]!) ? 1 : 0;
  const at = characters?.containing(cut)?.index ?? cut - half;
  return { start: name.slice(0, at), end: name.slice(at) };
}

/** The folder a path is in ("" at the root). */
export function folderOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at > 0 ? path.slice(0, at) : "";
}

const inside = (path: string | null): path is string =>
  path !== null &&
  path !== "" &&
  !path.startsWith("/") &&
  !path.startsWith("~") &&
  !/^[A-Za-z]:[\\/]/.test(path);

/**
 * The folder a file sits in, relative to the bot's workspace (#1442): from its path in the
 * workspace when the list gives one, or its own path when that is relative. "" at the root; null
 * when the file is outside the workspace: an absolute path, which may be one of the person's own
 * home, is never shown.
 */
export function shownFolder(path: string, workspacePath: string | null = null): string | null {
  const within = inside(workspacePath) ? workspacePath : inside(path) ? path : null;
  return within === null ? null : folderOf(within);
}

/** On the engine: how many of a task's files it couldn't check. It never says which. */
export const uncheckedSentence = (count: number) =>
  `${count} ${count === 1 ? "file" : "files"} couldn't be checked.`;

/** On the engine: the one sentence for a file it can't show here. */
export function engineLimitSentence(name: string, limit: FileLimit): string {
  return limit.code === "text-too-large"
    ? `${sized(name, limit.size)}Files up to ${formatSize(limit.limit)} are shown here.`
    : `${name} isn't text or a picture, so it can't be shown here.`;
}

/** On the engine: where a file too large to show is, when it can't be saved from here. */
export const wholeFileSentence = (bot: string, computer: string) =>
  `The whole file is in ${bot}'s workspace on ${computer}.`;

/** On the engine: a changed file outside the bot's folder, which is never read. */
export const outsideSentence = (name: string, bot: string) =>
  `${name} is outside ${bot}'s workspace, so it isn't shown here. Ask ${bot} to send it.`;

/**
 * On the engine: a file `bot` changed on another computer, `file.worksOn`, which can't be opened
 * from here. It says where the file is, and how to get it while the bot still works there. A
 * computer that isn't in `machines` has no name here: it was removed, or this app isn't told of it.
 */
export function elsewhereSentence(
  file: { name: string; worksOn: string },
  bot: { name: string; worksOn?: string | undefined },
  machines: readonly Pick<WorkMachine, "id" | "name" | "sendsFiles">[] | undefined,
): string {
  const machine = machines?.find((each) => each.id === file.worksOn);
  if (!machine || bot.worksOn !== machine.id)
    return `${file.name} is on ${machine?.name ?? "another computer"}, so it can't be opened here.`;
  return machine.sendsFiles === false
    ? `Update Clawtrate on ${machine.name} to get files from there.`
    : `${file.name} is on ${machine.name}. Ask ${bot.name} to send it.`;
}

/**
 * What tells a task's listed file from the others: its path, and the other computer it is on. One
 * there is listed by its name alone, which a file at home may have as its path.
 */
export const taskFileKey = (file: { path: string; worksOn?: string | undefined }): string =>
  file.worksOn === undefined ? `task:${file.path}` : `task-on:${file.worksOn}:${file.path}`;

const what = (media: "audio" | "video") => (media === "audio" ? "recording" : "video");

/** The one sentence that names the limit a file met (section 8). */
export function limitSentence(name: string, limit: FileLimit, bot: string): string {
  switch (limit.code) {
    case "not-text-or-media":
      return `${name} isn't text or media. None of the gateway's file readers sends files like this, so it can't be shown or saved here.`;
    case "text-too-large":
      return `${sized(name, limit.size)}The gateway's file readers send text up to ${formatSize(limit.limit)}, so it can't be shown or saved here.`;
    case "script-too-large":
      return `${sized(name, limit.size)}The gateway sends stylesheets and scripts from a task's folder up to ${formatSize(limit.limit)}.`;
    case "media-too-large":
      return `${sized(name, limit.size)}The gateway sends recordings and videos from a task's folder up to ${formatSize(limit.limit)}, so it can't be played or saved here.`;
    case "media-in-repository":
      return `This task works in a repository the gateway keeps. The gateway sends only text and pictures from it, so ${name} can't be played or saved here.`;
    case "media-outside-task":
      return `This ${what(limit.media)} is in ${bot}'s workspace, outside this task's folder. The gateway sends ${what(limit.media)}s only from a task's folder, so it can't be played here.`;
    case "picture-type-not-sent":
      return limit.where === "repository"
        ? `${name} is a picture${ofType(limit.mimeType)} the gateway doesn't send from a repository it keeps, so it can't be shown or saved here.`
        : `${name} is a picture${ofType(limit.mimeType)} the gateway doesn't send from a task's folder, so it can't be shown or saved here.`;
    case "picture-too-large":
      return limit.where === "workspace"
        ? `${sized(name, limit.size)}The gateway sends pictures from the workspace up to ${formatSize(limit.limit)}.`
        : limit.where === "repository"
          ? `${sized(name, limit.size)}From a repository the gateway keeps, it sends pictures up to ${formatSize(limit.limit)}.`
          : `${sized(name, limit.size)}From this task's folder the gateway sends pictures up to ${formatSize(limit.limit)}.`;
    case "refused":
      return `The gateway didn't send ${name}: ${limit.message}`;
  }
}

function ofType(mimeType: string | null): string {
  return mimeType ? ` of a type (${mimeType})` : " of a type";
}

function sized(name: string, size: number | null): string {
  return size === null ? `${name} is too large. ` : `${name} is ${formatSize(size)}. `;
}
