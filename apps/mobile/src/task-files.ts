import {
  PREVIEW_MAX_BYTES,
  endedCommandRuns,
  fileMarks,
  fileSteps,
  toBase64,
  type BridgeCommand,
  type BridgeResultFor,
  type Bot,
  type ClawtrateState,
  type FileFacts,
  type FileMark,
  type FileRead,
  type GatewayStamp,
  type TaskFileList,
  type Transcript,
  type WorkspaceEntry,
} from "@clawtrate/core";
import {
  elsewhereSentence,
  engineLimitSentence,
  limitSentence,
} from "../../../packages/ui/src/work/files-format.ts";
import { sendWait } from "./presentation/composer.ts";
import type { ShownStamp } from "../../../packages/ui/src/stamp.ts";
import { readBotFile } from "./bot-files.ts";
import { collectPicture } from "./sent-pictures.ts";

export type Attachment = {
  source: "attachment";
  artifactId: string;
  drawnOn: ShownStamp;
  mimeType: string | null;
  sentAt?: number;
  name: string;
  size: number | null;
};

export type FileSelection =
  | Attachment
  | {
      source: "task" | "workspace";
      path: string;
      name: string;
      size: number | null;
      updatedAt: number | null;
      /**
       * On the engine: a file the task changed outside the bot's folder, or in its folder on
       * another machine, which is never read: a file of the same path here is not that one.
       */
      outside?: true;
      /** On the engine, the other computer such a file was changed on (`TaskFile.worksOn`). */
      worksOn?: string;
    };
export type Sort = "name" | "modified";
type Send = <C extends BridgeCommand>(command: C) => Promise<BridgeResultFor<C>>;

export function sortFiles<T extends Pick<WorkspaceEntry, "name" | "updatedAt"> & { kind: string }>(
  entries: readonly T[],
  sort: Sort,
): T[] {
  return [...entries].sort((a, b) => {
    const folders = Number(b.kind === "directory") - Number(a.kind === "directory");
    const modified = (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    return (
      folders ||
      (sort === "modified" ? modified : 0) ||
      a.name.localeCompare(b.name, undefined, { numeric: true })
    );
  });
}

/** Match workspace entries only when core established that it is also the task's workspace. */
function workspacePaths(list: TaskFileList | null, path: string): string[] {
  if (!list?.folder.sameAsWorkspace) return [];
  return [
    ...new Set([
      path,
      ...list.files.filter((file) => file.workspacePath === path).map((file) => file.path),
    ]),
  ];
}

export function workspaceMarks(list: TaskFileList | null, marks: Map<string, FileMark>) {
  const mapped = new Map<string, FileMark>();
  if (!list?.folder.sameAsWorkspace) return mapped;
  for (const [path, mark] of marks) {
    const relative = list.files.find((file) => file.path === path)?.workspacePath ?? path;
    mapped.set(relative, mark);
  }
  return mapped;
}

export const changeMarks = (transcript: Transcript | undefined) =>
  transcript ? fileMarks(transcript) : new Map<string, FileMark>();

/**
 * An open reader reloads for results on its own path, including results that failed, and once a run
 * that ran a command is over: a command names no file it changed.
 */
export function previewVersion(
  transcript: Transcript | undefined,
  list: TaskFileList | null,
  file: FileSelection,
): string {
  if (file.source === "attachment") return file.artifactId;
  const paths = file.source === "task" ? [file.path] : workspacePaths(list, file.path);
  const changes = transcript
    ? paths
        .flatMap((path) => fileSteps(transcript, path))
        .filter(
          (step) => step.action !== "read" && ["done", "failed", "unknown"].includes(step.status),
        )
        .map((step) => step.toolCallId ?? step.stepId)
        .concat(`commands:${endedCommandRuns(transcript)}`)
    : [];
  const changedAt =
    list?.files.find((entry) => paths.includes(entry.path) && entry.worksOn === file.worksOn)
      ?.updatedAt ?? null;
  return JSON.stringify([changedAt, [...new Set(changes)].sort()]);
}

export function fileConnection(
  state: Pick<ClawtrateState, "connection" | "discovery">,
  opened: GatewayStamp,
): number | null {
  return state.connection.status === "connected" && sendWait(opened, state) === null
    ? state.connection.connectedAt
    : null;
}

type Content = Extract<FileRead, { status: "content" }>;
export type Preview =
  | Exclude<FileRead, Content>
  | (Content & { data: Uint8Array })
  | {
      status: "content";
      kind: "text" | "image" | "document";
      facts?: FileFacts;
      mimeType: string;
      hash: string;
      data: Uint8Array;
    };

export async function attachmentPreview(
  send: Send,
  source: Parameters<typeof readBotFile>[1],
  file: Attachment,
  key: string,
  current: () => boolean,
): Promise<Preview | null> {
  const read = await readBotFile(
    send,
    source,
    file.drawnOn,
    key,
    file.artifactId,
    () => !current(),
  );
  if (!read || read.status === "failed") return read;
  if (read.status === "too-large") return { status: "failed", message: "This file is too large." };
  const mimeType = file.mimeType ?? "";
  const text = mimeType.startsWith("text/") || /\.(txt|md|markdown|mdx|csv|json)$/i.test(file.name);
  return {
    status: "content",
    kind:
      text && read.bytes.length <= PREVIEW_MAX_BYTES
        ? "text"
        : mimeType.startsWith("image/")
          ? "image"
          : "document",
    mimeType,
    data: read.bytes,
    hash: file.artifactId,
  };
}

export async function readPreview(
  send: Send,
  file: Exclude<FileSelection, Attachment>,
  taskKey: string | null,
  bot: Pick<Bot, "id" | "name"> & { worksOn?: string | undefined },
  machines: ClawtrateState["workMachines"],
  current: () => boolean,
): Promise<Preview | null> {
  if (!current() || (file.source === "task" && taskKey === null)) return null;
  if (file.source === "task" && file.outside === true) {
    const message =
      file.worksOn === undefined
        ? outsideSentence(file.name)
        : elsewhereSentence({ name: file.name, worksOn: file.worksOn }, bot, machines);
    return { status: "failed", message };
  }
  const read = await send(
    file.source === "task"
      ? { type: "readTaskFile", key: taskKey!, path: file.path }
      : {
          type: "readWorkspaceFile",
          botId: bot.id,
          key: taskKey,
          path: file.path,
          size: file.size,
        },
  );
  if (read.status !== "content" && !(read.status === "cannot-show" && read.file))
    return current() ? read : null;
  const whole = read.status === "content" ? read : read.file!;
  const data = await collectPicture(send, whole.transfer, whole.bytes, () => !current());
  if (!current()) return null;
  if (!data) return { status: "failed", message: "The file's content arrived incomplete." };
  if (read.status === "content" && (read.kind !== "text" || data.length <= PREVIEW_MAX_BYTES))
    return { ...read, data };
  // The pane draws neither a PDF nor a long text. Preview may, and Share and Save to Files take any.
  const { facts } = read;
  return {
    status: "content",
    kind: "document",
    facts,
    mimeType: facts.mimeType ?? "",
    data,
    hash: String(facts.updatedAt),
  };
}

/** As the desktop's reader says it of a file it never reads. */
export const outsideSentence = (name: string) =>
  `${name} is outside the bot's workspace, so it isn't shown here.`;

export const isHtmlSource = (name: string) => /\.(html?|xhtml|shtml)$/i.test(name);

export type PreviewBody =
  | { kind: "text"; text: string; markdown: boolean }
  | { kind: "image"; uri: string }
  | { kind: "note"; text: string };

const PICTURES = new Set([
  "image/avif",
  "image/heic",
  "image/heif",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/x-ms-bmp",
]);

/** The preview reads the bytes without changing them. */
export function previewBody(
  preview: Preview,
  name: string,
  bot: string,
  reduceMotion: boolean,
  engine: boolean,
): PreviewBody {
  switch (preview.status) {
    case "failed":
      return { kind: "note", text: preview.message };
    case "missing":
      return { kind: "note", text: "This file is missing." };
    case "cannot-show":
      return {
        kind: "note",
        text: engine
          ? engineLimitSentence(name, preview.limit)
          : limitSentence(name, preview.limit, bot),
      };
    case "content":
      if (preview.kind === "text") {
        try {
          // decodeURIComponent validates UTF-8 on Hermes as well as on Node.
          const escaped = Array.from(
            preview.data,
            (byte) => `%${byte.toString(16).padStart(2, "0")}`,
          );
          const text = decodeURIComponent(escaped.join("")).replace(/^\uFEFF/, "");
          return { kind: "text", text, markdown: /\.(md|markdown|mdx)$/i.test(name) };
        } catch {
          return { kind: "note", text: "The file's text is not UTF-8." };
        }
      }
      if (preview.kind === "image" && preview.mimeType === "image/gif" && reduceMotion)
        return { kind: "note", text: "GIFs play only when Reduce Motion is off." };
      if (preview.kind === "image" && PICTURES.has(preview.mimeType))
        return { kind: "image", uri: `data:${preview.mimeType};base64,${toBase64(preview.data)}` };
      return { kind: "note", text: "This iPhone can't preview this type of file." };
  }
}

/** The native reader can zoom a picture or try bytes the pane couldn't draw. */
export function taskDocumentBytes(
  preview: Preview | null,
  body: PreviewBody | null,
  name: string,
  previewImage = false,
): Uint8Array | null {
  if (preview?.status !== "content" || isHtmlSource(name)) return null;
  if (body?.kind !== "note" && !previewImage) return null;
  if (preview.mimeType === "image/gif" || !["text", "image", "document"].includes(preview.kind))
    return null;
  return preview.data;
}
