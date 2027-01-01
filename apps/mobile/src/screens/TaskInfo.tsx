import {
  changesUnlisted,
  commandsSince,
  finishedChanges,
  modelsThere,
  withModelsOf,
  type Bot,
  type ClawtrateState,
  type GatewayStamp,
  type HandedFileList,
  type Task,
  type TaskFileList,
  type Transcript,
  type WorkspacePage,
  takesAnswer,
} from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Image,
  Pressable,
  ScrollView,
  type ScrollViewProps,
  View,
  type ViewStyle,
} from "react-native";
import { ClockRow, ScreenFrame, useSidePaneIndicators } from "../components/ScreenFrame.tsx";
import { NameValueRow } from "../components/NameValueRow.tsx";
import { contextValue, stampTime } from "../../../../packages/ui/src/format.ts";
import { workPlace } from "../../../../packages/ui/src/bots/works-on-words.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { botListStamp } from "../../../../packages/ui/src/stamp.ts";
import {
  folderOf,
  formatSize,
  taskFileKey,
  uncheckedSentence,
} from "../../../../packages/ui/src/work/files-format.ts";
import { typeWords } from "../../../../packages/ui/src/work/file-kind.ts";
import { saveInPieces } from "../bot-files.ts";
import { BotDocument, BotFiles } from "../components/BotFiles.tsx";
import { ChevronIcon, FileIcon, FolderIcon } from "../components/icons.tsx";
import { useReduceMotion } from "../components/motion.ts";
import { Markdown } from "../components/Markdown.tsx";
import { SwipeBack, type BackReveal } from "../components/SwipeBack.tsx";
import { barBack } from "../presentation/vertical-bar.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { BackButton } from "../components/Top.tsx";
import { VirtualScreen } from "../components/VirtualScreen.tsx";
import { Button, PhoneSettings, Txt } from "../components/ui.tsx";
import { PREVIEW_WORDS } from "../host/preview.ts";
import { createViewer, SHARE_WORDS } from "../host/share.ts";
import { sendableDecisions } from "../../../../packages/ui/src/cards/model.ts";
import { canLoadHere } from "../presentation/bot-files.ts";
import { isNotAvailable, NOT_YET } from "../not-available.ts";
import { useRuntime, type Runtime } from "../runtime.ts";
import { useMachine } from "../machine.ts";
import { elsewhere } from "../presentation/composer.ts";
import { notConnected } from "../presentation/gateway-state.ts";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import {
  attachmentPreview,
  changeMarks,
  fileConnection,
  isHtmlSource,
  previewBody,
  previewVersion,
  readPreview,
  sortFiles,
  taskDocumentBytes,
  workspaceMarks,
  type Attachment,
  type FileSelection,
  type Preview,
  type Sort,
} from "../task-files.ts";
import { taskModelHere, taskModelSummary } from "../presentation/task-model.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { handedOverEntries } from "../transcript.ts";
import { BotModel, TaskModel } from "./TaskModel.tsx";

// Wait for a burst of file-tool results to settle, as the desktop Files tab does.
const REFETCH_AFTER_MS = 600;

type Scope = { connectedAt: number | null; current: () => number | null };
type ReadState<T> = {
  value: T | null;
  readOn: number | null;
  version: string | number | null;
  loading: boolean;
  error: string | null;
  /** The engine doesn't answer it yet (`not-available.ts`). */
  notYet: boolean;
};
type Loader<T> = (current: () => boolean) => Promise<T | null>;

function useFileRead<T>(scope: Scope, load: Loader<T>, version: string | number) {
  const [state, setState] = useState<ReadState<T>>({
    value: null,
    readOn: null,
    version: null,
    loading: false,
    error: null,
    notYet: false,
  });
  const { connectedAt, current } = scope;
  const seen = useRef(version);
  const request = useRef<object | null>(null);
  const failed = useRef<Loader<T> | null>(null);

  useLayoutEffect(
    () => () => {
      request.current = null;
    },
    [connectedAt, current, load],
  );

  const fetch = useCallback(
    (loader = load) => {
      if (connectedAt === null || current() !== connectedAt) return;
      const requested = seen.current;
      const ticket = {};
      request.current = ticket;
      const live = () => request.current === ticket && current() === connectedAt;
      setState((previous) => ({ ...previous, loading: true }));
      void loader(live).then(
        (value) => {
          if (!live() || value === null) return;
          failed.current = null;
          setState({
            value,
            version: requested,
            readOn: connectedAt,
            loading: false,
            error: null,
            notYet: false,
          });
        },
        (error: unknown) => {
          if (!live()) return;
          failed.current = loader;
          setState((previous) => ({
            ...previous,
            loading: false,
            error: error instanceof Error ? error.message : String(error),
            notYet: isNotAvailable(error),
          }));
        },
      );
    },
    [connectedAt, current, load],
  );

  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => {
      if (live) fetch();
    });
    return () => {
      live = false;
    };
  }, [fetch]);

  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    const timer = setTimeout(fetch, REFETCH_AFTER_MS);
    return () => clearTimeout(timer);
  }, [fetch, version]);

  return {
    ...state,
    loading: connectedAt !== null && state.loading,
    refresh: fetch,
    retry: () => fetch(failed.current ?? load),
  };
}

const markWords = {
  writing: "Writing…",
  "this-run": "Changed this run",
  "last-run": "Changed last run",
};
const announce = (text: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
const target = { minHeight: TOUCH.taskRow };

function LevelTitle({ text, active }: { text: string; active: boolean }) {
  const heading = useRef<ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (active && heading.current)
      AccessibilityInfo.sendAccessibilityEvent(heading.current, "focus");
  }, [active]);
  return (
    <View ref={heading} accessible accessibilityRole="header" accessibilityLabel={text}>
      <Txt size={S["text-lg"]} weight="strong">
        {text}
      </Txt>
    </View>
  );
}

function fileName(name: string): string {
  return name.replace(/\p{Bidi_Control}/gu, "");
}

function FileRow({
  name: rawName,
  detail,
  time,
  status,
  folder = false,
  onPress,
}: {
  name: string;
  detail: string;
  time?: string;
  status?: string;
  folder?: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const name = fileName(rawName);
  const Icon = folder ? FolderIcon : FileIcon;
  const timeLine = time ? `${detail ? " · " : ""}${time}` : "";
  const statusLine = status ? `${detail || time ? " · " : ""}${status}` : "";
  const metadata = `${detail}${timeLine}${statusLine}`;
  return (
    <Pressable
      testID={folder ? "task-folder-row" : "task-file-row"}
      accessibilityRole="button"
      accessibilityLabel={[name, metadata].filter(Boolean).join(", ")}
      onPress={() => onPress()}
      style={({ pressed }) => ({
        ...target,
        flexDirection: "row",
        gap: S["space-3"],
        alignItems: "center",
        padding: S["space-3"],
        borderRadius: S["radius-md"],
        backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
      })}
    >
      <View accessibilityElementsHidden>
        <Icon color={c["text-muted"]} />
      </View>
      <View style={{ flex: 1 }}>
        <Txt weight={time ? "strong" : "medium"}>{name}</Txt>
        {metadata !== "" && (
          <Txt color="text-muted">
            {detail}
            {timeLine !== "" && (
              <Txt size={S["text-xs"]} color="text-faint">
                {timeLine}
              </Txt>
            )}
            {statusLine}
          </Txt>
        )}
      </View>
    </Pressable>
  );
}

function Trouble({
  text,
  retry,
  online,
  preview = false,
  onPhotosOn,
}: {
  text: string;
  /** Null where the refusal says asking again won't help. */
  retry: (() => void) | null;
  online: boolean;
  preview?: boolean;
  onPhotosOn?: () => void;
}) {
  const { photosOff } = useRuntime();
  useEffect(() => {
    if (!preview) announce(text);
  }, [preview, text]);
  return (
    <View testID="task-files-error" style={{ gap: S["space-2"], alignItems: "flex-start" }}>
      <Txt>{text}</Txt>
      {text === SHARE_WORDS.photosOff && (
        <PhoneSettings onReturn={() => photosOff() || onPhotosOn?.()} />
      )}
      {retry && <Button label="Try again" onPress={retry} disabled={!online} style={target} />}
    </View>
  );
}

function ListingControls({
  sort,
  setSort,
  checkedAt,
  online,
  busy,
  refresh,
  command,
  empty = false,
}: {
  sort: Sort;
  setSort: (sort: Sort) => void;
  checkedAt: number | null;
  online: boolean;
  busy: boolean;
  refresh: () => void;
  command: boolean;
  /** Nothing listed: no order to choose. */
  empty?: boolean;
}) {
  const machine = useMachine();
  const { scheme } = useTheme();
  const sheet = useRef({});
  useEffect(() => {
    const owner = sheet.current;
    return () => dismissSheet(owner);
  }, []);
  return (
    <>
      {/* Empty and offline there is no button: no row, so no gap above the status line. */}
      {(!empty || online) && (
        <View testID="task-files-controls" style={styles.controls}>
          {!empty && (
            <Button
              label={`Sort: ${sort === "name" ? "Name" : "Modified"}`}
              spoken={`Sort: ${sort === "name" ? "Name" : "Modified, newest first"}`}
              onPress={() =>
                showSheet(
                  sheet.current,
                  {
                    title: "Sort",
                    options: ["Name", "Modified, newest first", "Cancel"],
                    cancelButtonIndex: 2,
                    userInterfaceStyle: scheme,
                  },
                  (index) => {
                    if (index < 2) setSort(index === 0 ? "name" : "modified");
                  },
                )
              }
              style={target}
            />
          )}
          {online && (
            <Button label="Refresh" busy={busy} disabled={busy} onPress={refresh} style={target} />
          )}
        </View>
      )}
      <Txt color="text-muted">
        {busy
          ? "Checking…"
          : checkedAt !== null
            ? `${online ? "Checked" : "Last checked"} ${stampTime(checkedAt)}`
            : online
              ? "Checking…"
              : notConnected(machine)}
      </Txt>
      {command && (
        <Txt color="text-muted">Commands ran since then. Refresh to see what they changed.</Txt>
      )}
    </>
  );
}

function Folder({
  scope,
  path,
  bot,
  transcript,
  list,
  version,
  onOpen,
  onFolder,
  pages,
  preview,
}: {
  scope: Scope;
  path: string;
  bot: Bot;
  transcript: Transcript | undefined;
  list: TaskFileList | null;
  version: number;
  onOpen: (file: FileSelection) => void;
  onFolder: (path: string, name: string) => void;
  pages: Map<string, { connectedAt: number; page: WorkspacePage }>;
  preview: boolean;
}) {
  const { send, redact, engine } = useRuntime();
  const [sort, setSort] = useState<Sort>("name");
  // How many entries were on screen, also before a file here was opened: read again, the folder is
  // read as far.
  const loaded = useRef(pages.get(path)?.page.entries.length ?? 0);
  const load = useCallback(async () => {
    const read = (offset: number) => send({ type: "listWorkspace", botId: bot.id, path, offset });
    let page = await read(0);
    while (page.nextOffset < page.totalEntries && page.entries.length < loaded.current) {
      const next = await read(page.nextOffset);
      page = { ...next, entries: [...page.entries, ...next.entries] };
    }
    return page;
  }, [send, bot.id, path]);
  const folder = useFileRead<WorkspacePage>(
    preview ? { ...scope, connectedAt: null } : scope,
    load,
    version,
  );
  const cached = pages.get(path);
  // What was read before stands in until the folder is read again, so its place is there to keep.
  const page =
    (preview || !folder.value) && cached?.connectedAt === scope.connectedAt
      ? cached.page
      : folder.value;
  useLayoutEffect(() => {
    if (preview || !folder.value || folder.readOn === null) return;
    pages.set(path, { connectedAt: folder.readOn, page: folder.value });
    loaded.current = folder.value.entries.length;
  }, [folder.readOn, folder.value, pages, path, preview]);
  const online = scope.connectedAt !== null;
  const marks = workspaceMarks(list, changeMarks(transcript));
  return (
    <>
      {path !== "" && <Txt color="text-muted">{redact(path)}</Txt>}
      <ListingControls
        sort={sort}
        setSort={setSort}
        checkedAt={page?.checkedAt ?? null}
        online={online}
        busy={folder.loading}
        refresh={() => folder.refresh()}
        command={!!(page && transcript && commandsSince(transcript, page.checkedAt))}
      />
      {folder.error !== null && (
        <Trouble
          text={redact(`Couldn't load this folder. ${folder.error}`)}
          retry={folder.retry}
          online={online}
        />
      )}
      {page?.missing && (
        <Trouble
          text="This folder is missing."
          retry={() => folder.refresh()}
          online={online}
          preview={preview}
        />
      )}
      {page && !page.missing && page.entries.length === 0 && <Txt>This folder is empty.</Txt>}
      {page &&
        sortFiles(page.entries, sort).map((entry) => {
          const directory = entry.kind === "directory";
          const mark = marks.get(entry.path);
          return (
            <FileRow
              key={entry.path}
              name={redact(entry.name)}
              detail={directory ? "Folder" : formatSize(entry.size)}
              time={entry.updatedAt === null ? "" : stampTime(entry.updatedAt)}
              status={mark ? markWords[mark] : ""}
              folder={directory}
              onPress={() =>
                directory
                  ? onFolder(entry.path, entry.name)
                  : onOpen({ ...entry, source: "workspace" })
              }
            />
          );
        })}
      {page && page.nextOffset < page.totalEntries && (
        <>
          {/* The engine gives no count before a folder's last page. */}
          {!engine && (
            <Txt color="text-muted">
              {page.entries.length} of {page.totalEntries} items
            </Txt>
          )}
          <Button
            label="Show more"
            onPress={() =>
              folder.refresh(async () => {
                const next = await send({
                  type: "listWorkspace",
                  botId: bot.id,
                  path,
                  offset: page.nextOffset,
                });
                return next.missing
                  ? next
                  : { ...next, entries: [...page.entries, ...next.entries] };
              })
            }
            disabled={!online || folder.loading}
            style={target}
          />
        </>
      )}
    </>
  );
}

function Reader({
  opened,
  scope,
  subscribe,
  file,
  bot,
  machines,
  taskKey,
  list,
  transcript,
}: {
  opened: GatewayStamp;
  scope: Scope;
  subscribe: Runtime["client"]["store"]["subscribe"];
  file: FileSelection;
  bot: Bot;
  machines: ClawtrateState["workMachines"];
  taskKey: string | null;
  list: TaskFileList | null;
  transcript: Transcript | undefined;
}) {
  const { redact, send, shareFile, workFile, previews, engine, client } = useRuntime();
  const machine = useMachine();
  const load = useCallback<Loader<Preview>>(
    (current) =>
      file.source === "attachment"
        ? attachmentPreview(
            send,
            { getState: client.store.get, subscribe },
            file,
            taskKey!,
            current,
          )
        : readPreview(
            send,
            file,
            taskKey,
            { id: bot.id, name: bot.name, worksOn: bot.worksOn },
            machines,
            current,
          ),
    [send, client, subscribe, file, taskKey, bot.id, bot.name, bot.worksOn, machines],
  );
  const version = previewVersion(transcript, list, file);
  const read = useFileRead(scope, load, version);
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const activeShare = useRef<ReturnType<typeof createViewer> | null>(null);
  const activePreview = useRef<ReturnType<typeof createViewer> | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<{ file: Preview; message: string } | null>(null);
  const value = read.value;
  const { connectedAt, current } = scope;
  const online = connectedAt !== null;
  const canShare =
    online &&
    read.readOn === connectedAt &&
    read.version === version &&
    !read.loading &&
    read.error === null;
  const large =
    value?.status === "cannot-show" &&
    value.limit.code === "text-too-large" &&
    value.limit.savable &&
    workFile &&
    file.source !== "attachment"
      ? () =>
          workFile(
            opened,
            file.source === "task"
              ? { kind: "task", key: taskKey!, path: file.path }
              : { kind: "workspace", botId: bot.id, path: file.path },
          )
      : null;
  useLayoutEffect(
    () => () => {
      activeShare.current?.leave();
      activePreview.current?.leave();
    },
    [connectedAt, current],
  );

  const facts = value && "facts" in value ? value.facts : null;
  const name = fileName(redact(facts?.name ?? file.name));
  const size = facts?.size ?? file.size;
  const modified = file.source === "attachment" ? null : (facts?.updatedAt ?? file.updatedAt);
  const time =
    file.source === "attachment" && file.sentAt !== undefined
      ? `Sent ${stampTime(file.sentAt)}`
      : modified === null
        ? null
        : `Modified ${stampTime(modified)}`;
  const mimeType = facts?.mimeType ?? (value?.status === "content" ? value.mimeType : null);
  const reduceMotion = useReduceMotion(
    value?.status === "content" && value.mimeType === "image/gif",
  );
  const body = useMemo(
    () => (value ? previewBody(value, file.name, bot.name, reduceMotion, engine === true) : null),
    [value, file.name, bot.name, reduceMotion, engine],
  );
  const lastHash = useRef<string | null>(null);
  useEffect(() => {
    if (value?.status !== "content") return;
    if (lastHash.current !== null && value.hash !== lastHash.current) announce(`${name} updated`);
    lastHash.current = value.hash;
  }, [name, value]);

  const imageFailed = value?.status === "content" && failedImage === value.hash;
  const document = taskDocumentBytes(
    value,
    body,
    file.name,
    imageFailed || (file.source === "attachment" && body?.kind === "image"),
  );
  const open = () => {
    if (
      !value ||
      !document ||
      !canShare ||
      current() !== connectedAt ||
      activeShare.current ||
      activePreview.current
    )
      return;
    const viewer = createViewer();
    activePreview.current = viewer;
    const stop = subscribe(() => {
      if (current() !== connectedAt) viewer.leave();
    });
    const fail = (message: string) => {
      if (viewer.gone()) return;
      setPreviewError({ file: value, message });
      announce(message);
    };
    setPreviewing(true);
    setPreviewError(null);
    void previews
      .open(name, document, viewer, time)
      .then((end) => {
        if (end !== "closed") fail(PREVIEW_WORDS[end]);
      })
      .catch(() => fail(PREVIEW_WORDS.failed))
      .finally(() => {
        stop();
        activePreview.current = null;
        setPreviewing(false);
      });
  };

  const share = () => {
    if (
      (!large && value?.status !== "content") ||
      !canShare ||
      current() !== connectedAt ||
      activeShare.current ||
      activePreview.current
    )
      return;
    const viewer = createViewer();
    activeShare.current = viewer;
    const stop = subscribe(() => {
      if (current() !== connectedAt) viewer.leave();
    });
    setSharing(true);
    setShareError(null);
    const save = async () => {
      if (value?.status === "content") return shareFile(name, value.data, viewer);
      const result = await saveInPieces(large!, name, shareFile, viewer);
      if (result.status === "failed") throw new Error(result.message);
      return result.status;
    };
    void save()
      .then(
        (outcome) => {
          if (viewer.gone()) return;
          if (outcome === "saved") announce(`Saved ${name}`);
          if (outcome === "shared") announce(`Shared ${name}`);
        },
        (error: unknown) => {
          if (!viewer.gone())
            setShareError(redact(error instanceof Error ? error.message : String(error)));
        },
      )
      .finally(() => {
        stop();
        if (activeShare.current === viewer) {
          activeShare.current = null;
          setSharing(false);
        }
      });
  };

  const failed = read.error ?? (value?.status === "failed" ? value.message : null);
  const retry = () => {
    if (imageFailed) setFailedImage(null);
    read.refresh();
  };
  return (
    <>
      {file.source !== "attachment" && (
        <Txt color="text-muted">{fileName(redact(facts?.path ?? file.path))}</Txt>
      )}
      {size !== null && <Txt color="text-muted">{formatSize(size)}</Txt>}
      {time !== null && <Txt color="text-muted">{time}</Txt>}
      {mimeType && <Txt color="text-muted">{typeWords(name, mimeType)}</Txt>}
      {(value?.status === "content" || large) && (
        <View style={styles.controls}>
          {document !== null && (
            <Button
              label="Preview"
              hint="Opens a preview"
              onPress={open}
              busy={previewing}
              disabled={!canShare || sharing || previewing}
              style={target}
            />
          )}
          {!large && (
            <Button
              label="Share"
              hint="Opens the share sheet"
              onPress={share}
              busy={sharing}
              disabled={!canShare || sharing || previewing}
              style={target}
            />
          )}
          <Button
            label="Save to Files"
            hint="Choose Save to Files in the share sheet"
            onPress={share}
            busy={sharing}
            disabled={!canShare || sharing || previewing}
            style={target}
          />
        </View>
      )}
      {previewError?.file === value && <Txt>{previewError.message}</Txt>}
      {shareError !== null && (
        <Trouble
          text={shareError}
          retry={share}
          online={canShare}
          onPhotosOn={() => setShareError(null)}
        />
      )}
      {(failed !== null || imageFailed || value?.status === "missing") && (
        <Trouble
          text={redact(
            `Couldn't open ${name}. ${failed ?? (imageFailed ? "This iPhone couldn't draw the picture." : "This file is missing.")}`,
          )}
          // A file it may not read, or one that is gone, stays so however often it is asked (F-320).
          retry={
            read.error === null && value?.status === "failed" && value.retryable === false
              ? null
              : retry
          }
          online={online}
        />
      )}
      {read.loading && <Txt color="text-muted">Opening…</Txt>}
      {!value && !online && <Txt color="text-muted">{notConnected(machine)}</Txt>}
      {body?.kind === "note" &&
        value?.status !== "failed" &&
        value?.status !== "missing" &&
        // Preview, above, is how a document is seen.
        !(document && value?.status === "content" && value.kind === "document") && (
          <Txt>{redact(body.text)}</Txt>
        )}
      {body?.kind === "text" && (
        <View testID="task-file-text">
          {body.markdown ? (
            <Markdown text={redact(body.text)} filePreview />
          ) : (
            <Txt
              selectable
              style={isHtmlSource(file.name) ? { fontFamily: FONTS.mono } : undefined}
            >
              {redact(body.text)}
            </Txt>
          )}
        </View>
      )}
      {body?.kind === "image" && value?.status === "content" && !imageFailed && (
        <Image
          accessible
          accessibilityLabel={name}
          accessibilityRole="image"
          source={{ uri: body.uri }}
          resizeMode="contain"
          style={styles.picture}
          onError={() => setFailedImage(value.hash)}
        />
      )}
    </>
  );
}

function useSentInChat(
  taskKey: string | null,
  opened: GatewayStamp,
  connection: ClawtrateState["connection"],
  online: boolean,
  transcript: Transcript | undefined,
) {
  const { send, engine, readOn } = useRuntime();
  const history = transcript && readOn(transcript.items);
  const here =
    taskKey !== null &&
    !elsewhere(opened, connection) &&
    (!transcript?.sessionKey || transcript.sessionKey === taskKey) &&
    (!history || !elsewhere(history, opened));
  const older = here && engine && (transcript?.hasMore || transcript?.status === "loading");
  const key = JSON.stringify([older && taskKey, opened.gatewayId, opened.target, connection.hello]);
  const [pages, setPages] = useState<{
    key: string;
    connectedAt: number | null;
    after: number | null;
    page: HandedFileList | null;
    files: HandedFileList["files"];
  }>({ key, connectedAt: connection.connectedAt, after: null, page: null, files: [] });
  const { after, page, files } = pages;
  const [read, retry] = useKeyedRead(
    older && online ? JSON.stringify([key, connection.connectedAt, after]) : null,
    () => send({ type: "listHandedFiles", key: taskKey!, stamp: opened, after }),
    send,
  );
  const shown = useMemo(
    () => (here && transcript ? handedOverEntries(transcript, files) : null),
    [here, transcript, files],
  );
  if (pages.key !== key || (online && pages.connectedAt !== connection.connectedAt))
    setPages({ key, connectedAt: connection.connectedAt, after: null, page: null, files: [] });
  else if (read.status === "ready" && read.value !== page) {
    // Keep overlaps in case a new snapshot holds fewer messages. Only stop on a file
    // the person hasn't seen, including when history caught up during the read.
    const { files: added, next } = read.value;
    const more = next != null && added.every((file) => shown?.seen.has(file.artifactId));
    setPages({
      ...pages,
      page: read.value,
      files: [...files, ...added],
      after: more ? next : after,
    });
  }
  const entries = shown?.entries ?? [];
  const next = page?.next;
  return {
    entries,
    drawnOn: history ?? { ...opened, connectedAt: connection.connectedAt },
    loading: older && online && read.status === "loading",
    empty: older && read.status === "ready" && next == null && entries.length === 0,
    offline: older && !online,
    error: older && online && read.status === "error" ? read.error : null,
    retry,
    more: older && online && next != null ? () => setPages({ ...pages, after: next }) : null,
  };
}

/** A page that opens where it was left: Back to a long folder, from a file in it, keeps its place. */
function KeptPlace({
  places,
  at,
  ...props
}: ScrollViewProps & { places: Map<string, number>; at: string }) {
  const [y] = useState(() => places.get(at) ?? 0);
  return (
    <ScrollView
      {...props}
      contentOffset={{ x: 0, y }}
      scrollEventThrottle={16}
      onScroll={({ nativeEvent }) => places.set(at, nativeEvent.contentOffset.y)}
    />
  );
}

export function TaskInfo({
  state,
  opened,
  task,
  bot,
  transcript,
  status,
  onClose,
  left,
  onPreviewChat,
  besideChat = false,
  ownScreen = false,
  attachment,
  searchFile,
  model,
}: {
  state: ClawtrateState;
  opened: GatewayStamp;
  task?: Task;
  bot: Bot;
  transcript: Transcript | undefined;
  status?: ReactNode;
  onClose: () => void;
  left: number;
  besideChat?: boolean;
  /** Its own screen on the stack, whose swipe from its first page is the system's. */
  ownScreen?: boolean;
  attachment?: Attachment | undefined;
  searchFile?: string | undefined;
  onPreviewChat: ((reveal: BackReveal | null) => void) | undefined;
  /**
   * Opens at a Model page: Get help's Change model on a run of this chat (#5230), at the chat's own
   * where it has one, else at its bot's.
   */
  model?: "task" | "bot" | undefined;
}) {
  const indicators = useSidePaneIndicators(besideChat);
  const { c } = useTheme();
  const { send, client, redact, redactExcerpt = redact, engine } = useRuntime();
  const current = useCallback(() => fileConnection(client.store.get(), opened), [client, opened]);
  const scope = { connectedAt: fileConnection(state, opened), current };
  const [sort, setSort] = useState<Sort>("modified");
  const [folders, setFolders] = useState<{ path: string; name: string }[]>(() =>
    task ? [] : [{ path: "", name: "Files" }],
  );
  const [pages] = useState(() => new Map<string, { connectedAt: number; page: WorkspacePage }>());
  const [places] = useState(() => new Map<string, number>());
  const [file, setFile] = useState<FileSelection | null>(() =>
    searchFile
      ? {
          source: "workspace",
          path: searchFile,
          name: searchFile.slice(searchFile.lastIndexOf("/") + 1),
          size: null,
          updatedAt: null,
        }
      : (attachment ?? null),
  );
  const [pickingModel, setPickingModel] = useState<"task" | "bot" | false>(model ?? false);
  // The bot's page over a chat changes more than the chat: its title says whose it is.
  const modelTitle = pickingModel === "bot" ? `${redact(bot.name)}'s model` : "Model";
  const canChooseModel =
    task !== undefined && taskModelHere(state, task, opened, state.connection.connectedAt);
  const binding = state.accounts.bindings.find((each) => each.botId === bot.id);
  const there = modelsThere(state.workMachines, bot.worksOn, binding?.provider);
  const catalog = withModelsOf(state.accounts, binding?.account, there);
  // As in the picker, the agent can still name an old choice missing from the bot's list.
  const names =
    catalog === state.accounts ? catalog.models : [...catalog.models, ...state.accounts.models];
  const summary = task
    ? taskModelSummary(
        task,
        redact(bot.name),
        redactExcerpt,
        state.connection.engine === true ? names : undefined,
      )
    : "";
  const context = contextValue(task?.context);
  const place = workPlace(bot, state.workMachines, state.connection);
  const screen = state.connection.virtualScreen
    ? "watch"
    : state.connection.macComputer && !state.connection.macAccessOnly && bot.canUseMac !== undefined
      ? "paired"
      : "unavailable";
  const settingsCard =
    task?.macNeeds && state.connection.canApprove
      ? transcript?.approvals.find(
          (card) =>
            card.action?.computer === task.macNeeds &&
            takesAnswer(card) &&
            sendableDecisions(card, false, state.connection).has("allow-once"),
        )?.id
      : undefined;
  const version = transcript ? finishedChanges(transcript) : 0;
  const taskKey = task?.key ?? null;
  const load = useCallback(
    () =>
      taskKey === null ? Promise.resolve(null) : send({ type: "listTaskFiles", key: taskKey }),
    [send, taskKey],
  );
  const listing = useFileRead<TaskFileList>(
    task && !attachment ? scope : { ...scope, connectedAt: null },
    load,
    version,
  );
  const list = listing.value;
  const loadedAt = transcript?.loadedAt;
  const seenHistory = useRef(loadedAt);
  useEffect(() => {
    if (seenHistory.current === loadedAt) return;
    seenHistory.current = loadedAt;
    if (transcript && (list ? changesUnlisted(transcript, list) : listing.error !== null)) {
      const timer = setTimeout(listing.refresh, REFETCH_AFTER_MS);
      return () => clearTimeout(timer);
    }
  }, [loadedAt, list, listing.error, listing.refresh, transcript]);

  const online = scope.connectedAt !== null;
  const workspace = `${bot.name}'s workspace`;
  const folder = folders.at(-1);
  const parent = file ? folder : folders.at(-2);
  const start =
    !!searchFile ||
    !!attachment ||
    (task === undefined ? folder?.path === "" && !file : !file && !folder);
  const returnTo = searchFile
    ? "Back to Search"
    : besideChat
      ? "Back"
      : task === undefined
        ? "Back to profile"
        : "Back to chat";
  const rootTitle = task === undefined ? "Files" : "this task's files";
  const back = start ? returnTo : `Back to ${parent?.name ?? rootTitle}`;
  const parentBack = (file ? folders.at(-2) : folders.at(-3))?.name ?? rootTitle;
  const pageKey = (folder: { path: string } | undefined, file: FileSelection | null) =>
    JSON.stringify([
      folder?.path,
      file?.source,
      file?.source === "attachment" ? file.artifactId : file?.path,
    ]);
  const goBack = () => {
    if (!pickingModel) places.delete(pageKey(folder, file));
    if (pickingModel) setPickingModel(false);
    else if (attachment || searchFile) onClose();
    else if (file) setFile(null);
    else if (folder && !start) {
      pages.delete(folder.path);
      setFolders((previous) => previous.slice(0, -1));
    } else onClose();
  };
  const openFolder = (path: string, name: string) =>
    setFolders((previous) => [...previous, { path, name }]);
  const marks = changeMarks(transcript);
  const sorted = sortFiles(list?.files ?? [], sort);
  const emptyList = !!list && sorted.length === 0;
  const unchecked = list?.unchecked ?? 0;
  const noFiles = emptyList && unchecked === 0;
  // Null: a command with no time (the engine's, #2504) may have run since the check.
  const commandsRan = list && transcript ? commandsSince(transcript, list.checkedAt) : false;
  const sent = useSentInChat(
    attachment ? null : taskKey,
    opened,
    state.connection,
    online,
    transcript,
  );
  const showSent =
    sent.entries.length > 0 || sent.loading || sent.offline || sent.empty || sent.error !== null;
  const machine = useMachine();
  const navBar = useNavBar();
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the page keeps clear of it.
  const rail = useVerticalBar();
  const vertical = rail && !navBar;

  const page = (
    folder: { path: string; name: string } | undefined,
    file: FileSelection | null,
    backLabel: string,
    preview = false,
  ) => {
    const key = pageKey(folder, file);
    const content = (
      <KeptPlace
        key={key}
        places={places}
        at={key}
        keyboardShouldPersistTaps="handled"
        {...indicators}
        // Under the bar no page title parts the first line from it.
        contentContainerStyle={
          navBar ? [styles.content, { paddingTop: S["space-3"] }] : styles.content
        }
        testID={
          preview
            ? undefined
            : file
              ? "task-file-preview"
              : folder
                ? "task-folder"
                : "task-info-details"
        }
      >
        {!navBar && (
          <LevelTitle
            text={fileName(redact(file?.name ?? folder?.name ?? task?.title ?? "Files"))}
            active={!preview}
          />
        )}
        {file ? (
          <Reader
            opened={opened}
            scope={scope}
            subscribe={client.store.subscribe}
            file={file}
            bot={bot}
            machines={state.workMachines}
            taskKey={taskKey}
            list={list}
            transcript={transcript}
          />
        ) : folder ? (
          <Folder
            scope={scope}
            path={folder.path}
            bot={bot}
            transcript={transcript}
            list={list}
            version={version}
            onOpen={setFile}
            onFolder={openFolder}
            pages={pages}
            preview={preview}
          />
        ) : task ? (
          <>
            {/* A main conversation is titled with the bot's name: its line never says it again. */}
            {!task.isMain && <Txt>{redact(bot.name)}</Txt>}
            {canChooseModel ? (
              <Pressable
                testID="task-model-row"
                accessibilityRole="button"
                accessibilityLabel={`Model, ${summary}`}
                onPress={() => setPickingModel("task")}
                style={{
                  minHeight: TOUCH.taskRow,
                  flexDirection: "row",
                  alignItems: "center",
                  gap: S["space-3"],
                }}
              >
                <View style={{ flex: 1 }}>
                  <NameValueRow label="Model" labelProps={{ weight: "medium" }} value={summary} />
                </View>
                <ChevronIcon color={c["text-muted"]} size={14} />
              </Pressable>
            ) : (
              <NameValueRow label="Model" labelProps={{ color: "text-muted" }} value={summary} />
            )}
            {place && (
              <View
                testID="task-computer"
                accessible
                accessibilityLabel={[redact(place.name), place.state, place.seen]
                  .filter(Boolean)
                  .join(", ")}
              >
                <NameValueRow
                  label={redact(place.name)}
                  labelProps={{ weight: "medium" }}
                  state={{ label: place.state, tone: place.connected ? "connected" : "error" }}
                />
                {place.seen && (
                  <Txt size={S["text-sm"]} color="text-muted">
                    {place.seen}
                  </Txt>
                )}
              </View>
            )}
            {!preview &&
              online &&
              engine &&
              !bot.worksOn &&
              state.connection.scopes.includes("manage") && (
                <VirtualScreen
                  key={JSON.stringify([
                    opened.gatewayId,
                    opened.target,
                    state.connection.hello,
                    scope.connectedAt,
                    task.key,
                    task.sessionId,
                    screen,
                  ])}
                  taskKey={task.key}
                  mode={screen}
                  needs={task.macNeeds}
                  settingsCard={settingsCard}
                  stamp={{ ...opened, hello: state.connection.hello }}
                />
              )}
            {context && (
              <NameValueRow
                label="Context"
                labelProps={{ color: "text-muted" }}
                value={context}
                valueProps={{ testID: "task-context", style: { fontVariant: ["tabular-nums"] } }}
              />
            )}
            <NameValueRow
              label="Last activity"
              labelProps={{ color: "text-muted" }}
              value={task.updatedAt === null ? "Unknown" : stampTime(task.updatedAt)}
              valueProps={{ testID: "task-last-activity" }}
            />
            <Txt accessibilityRole="header" size={S["text-lg"]} weight="strong">
              Files
            </Txt>
            {showSent && (
              <View testID="task-handed-over-files" style={styles.group}>
                <Txt accessibilityRole="header" weight="medium">
                  Sent in chat
                </Txt>
                {sent.entries.map((entry) =>
                  "files" in entry ? (
                    <BotFiles
                      key={`${entry.id}:${entry.files[0]!.artifactId}`}
                      taskKey={task.key}
                      files={entry.files.map((file) => ({ ...file, name: redact(file.name) }))}
                      drawnOn={sent.drawnOn}
                      canLoad={canLoadHere(engine === true, state.connection.gatewayUrl)}
                      onScreen={false}
                      onOpen={besideChat ? setFile : undefined}
                      fill
                    />
                  ) : (
                    <BotDocument
                      key={`document:${entry.id}`}
                      taskKey={task.key}
                      name={redact(entry.name)}
                      files={entry.formats.map(({ file }) => ({
                        ...file,
                        name: redact(file.name),
                      }))}
                      drawnOn={sent.drawnOn}
                      canLoad={canLoadHere(engine === true, state.connection.gatewayUrl)}
                      onScreen={false}
                      onOpen={besideChat ? setFile : undefined}
                    />
                  ),
                )}
                {sent.loading ? (
                  <Txt color="text-muted" accessibilityState={{ busy: true }}>
                    Loading files…
                  </Txt>
                ) : sent.offline ? (
                  <Txt color="text-muted">{notConnected(machine)}</Txt>
                ) : sent.error !== null ? (
                  isNotAvailable(sent.error) ? (
                    <Txt color="text-muted">Only files from loaded messages are shown.</Txt>
                  ) : (
                    <Trouble
                      text={redact(`Couldn't load the files sent in chat. ${sent.error}`)}
                      preview={preview}
                      retry={sent.retry}
                      online={online}
                    />
                  )
                ) : sent.empty ? (
                  <Txt color="text-muted">No files yet</Txt>
                ) : sent.more ? (
                  <Button
                    label="Show more"
                    spoken="Show more files sent in chat"
                    onPress={sent.more}
                    style={target}
                  />
                ) : null}
              </View>
            )}
            {listing.notYet ? (
              <Txt color="text-muted" testID="task-files-not-yet">
                {NOT_YET.taskFiles}
              </Txt>
            ) : (
              // With no files, Refresh shows unless no command can have run since the check (F-448);
              // offline, the line still says when the list was last checked.
              (!noFiles || commandsRan !== false || !online) && (
                <ListingControls
                  sort={sort}
                  setSort={setSort}
                  online={online}
                  checkedAt={list?.checkedAt ?? null}
                  busy={listing.loading}
                  refresh={() => listing.refresh()}
                  command={commandsRan === true}
                  empty={emptyList}
                />
              )
            )}
            {listing.error !== null && !listing.notYet && (
              <Trouble
                text={redact(`Couldn't load this task's files. ${listing.error}`)}
                preview={preview}
                retry={listing.retry}
                online={online}
              />
            )}
            {noFiles && !showSent && <Txt>No files yet</Txt>}
            {(["modified", "read"] as const).map((kind) => {
              const entries = sorted.filter((entry) => entry.kind === kind);
              if (entries.length === 0) return null;
              return (
                <View key={kind} style={styles.group}>
                  <Txt accessibilityRole="header" weight="medium">
                    {kind === "modified" ? "Changed" : "Read"}
                  </Txt>
                  {entries.map((entry) => {
                    // No step names a file on another computer: one with its path is a file's here.
                    const mark = entry.worksOn === undefined ? marks.get(entry.path) : undefined;
                    const detail = [
                      redact(folderOf(entry.workspacePath ?? entry.path)),
                      formatSize(entry.size),
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    const status = [mark ? markWords[mark] : "", entry.missing ? "Missing" : ""]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <FileRow
                        key={taskFileKey(entry)}
                        name={redact(entry.name)}
                        detail={detail}
                        time={entry.updatedAt === null ? "" : stampTime(entry.updatedAt)}
                        status={status}
                        onPress={() =>
                          setFile({
                            ...entry,
                            source: "task",
                            ...(engine === true &&
                              entry.workspacePath === null && {
                                outside: true as const,
                              }),
                          })
                        }
                      />
                    );
                  })}
                </View>
              );
            })}
            {list && list.omitted > 0 && (
              <Txt color="text-muted">{list.omitted} more files couldn't fit in this list.</Txt>
            )}
            {unchecked > 0 && (
              <Txt color="text-muted" testID="task-files-unchecked">
                {uncheckedSentence(unchecked)}
              </Txt>
            )}
            <FileRow
              name={redact(workspace)}
              detail="All files, by folder"
              folder
              onPress={() => openFolder("", workspace)}
            />
          </>
        ) : null}
      </KeptPlace>
    );
    return (
      <ScreenFrame
        top={!navBar}
        rail={rail}
        pane={besideChat ? "list" : !vertical && left > 0 ? "detail" : undefined}
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        {!vertical && !navBar && (
          <ClockRow style={styles.header}>
            <BackButton label={redact(backLabel)} onPress={goBack} />
          </ClockRow>
        )}
        {!preview && status}
        {content}
      </ScreenFrame>
    );
  };
  return (
    <View
      testID={task ? "task-info" : "bot-files"}
      accessibilityViewIsModal={!besideChat}
      style={styles.overlay}
    >
      {navBar && (
        <NavBar
          title={
            pickingModel
              ? modelTitle
              : fileName(redact(file?.name ?? folder?.name ?? task?.title ?? "Files"))
          }
          // Over a chat, its first page's Back closes it and goes back to the chat.
          inner={
            start && !pickingModel && ownScreen
              ? undefined
              : {
                  back: pickingModel
                    ? redact(task?.title ?? rootTitle)
                    : start
                      ? "Chat"
                      : redact(parent?.name ?? rootTitle),
                  onBack: goBack,
                }
          }
        />
      )}
      {vertical && (
        <VerticalBar
          actions={[barBack(pickingModel ? "Back to task info" : redact(back), goBack)]}
        />
      )}
      <SwipeBack
        page={pickingModel ? "model" : pageKey(folder, file)}
        left={left}
        onBack={ownScreen && start && !pickingModel ? undefined : goBack}
        onPreview={start && !pickingModel ? onPreviewChat : undefined}
        preview={
          pickingModel
            ? () => page(undefined, null, "Back to chat", true)
            : !start
              ? () =>
                  page(
                    parent,
                    null,
                    parent && (task || parent.path !== "") ? `Back to ${parentBack}` : returnTo,
                    true,
                  )
              : null
        }
      >
        {pickingModel && task ? (
          <ScreenFrame
            top={!navBar}
            rail={rail}
            pane={besideChat ? "list" : !vertical && left > 0 ? "detail" : undefined}
            style={{ flex: 1, backgroundColor: c.bg }}
          >
            {!vertical && !navBar && (
              <ClockRow style={styles.header}>
                <BackButton label="Back to task info" onPress={goBack} />
              </ClockRow>
            )}
            {status}
            {/* The choices are the system's own list, which scrolls itself. */}
            <View
              testID={pickingModel === "bot" ? "bot-model-page" : "task-model-page"}
              style={{ flex: 1 }}
            >
              <View style={[styles.content, { paddingBottom: S["space-3"] }]}>
                {!navBar && <LevelTitle text={modelTitle} active />}
                {pickingModel === "task" && !canChooseModel && (
                  <Txt color="text-muted">Waiting for the chat to reconnect.</Txt>
                )}
              </View>
              {pickingModel === "bot" ? (
                <BotModel
                  bot={bot}
                  state={state}
                  shown={
                    state.connection.canManage
                      ? botListStamp(state.connection, state.discovery)
                      : null
                  }
                  onSaved={() => setPickingModel(false)}
                />
              ) : (
                canChooseModel && (
                  <TaskModel
                    key={JSON.stringify([
                      opened.target,
                      opened.gatewayId,
                      state.connection.connectedAt,
                      task.botId,
                      task.key,
                      task.sessionId,
                    ])}
                    task={task}
                    bot={bot}
                    opened={opened}
                    connection={state.connection}
                    waiting={task.status === "running" || task.status === "waiting"}
                    onSaved={() => setPickingModel(false)}
                  />
                )
              )}
            </View>
          </ScreenFrame>
        ) : (
          page(folder, file, back)
        )}
      </SwipeBack>
    </View>
  );
}

const styles = {
  overlay: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0 },
  header: {
    paddingHorizontal: S["space-4"],
    paddingVertical: S["space-2"],
    alignItems: "flex-start",
  },
  content: { paddingHorizontal: S["space-4"], paddingBottom: S["space-6"], gap: S["space-3"] },
  controls: { flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] },
  group: { gap: S["space-2"] },
  picture: { width: "100%", height: 280 },
} satisfies Record<string, ViewStyle>;
