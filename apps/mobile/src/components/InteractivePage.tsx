// A page a bot published with `render_page` (`application/vnd.clawtrate.page`), live in the chat
// as on the desktop (`packages/ui/src/work/InteractivePage.tsx`). It runs in the engine's own page
// runtime, inside a document of fixed bytes (`scripts/page-host.mts`): a sandboxed frame with no
// network, whose scripts run in a worker. The WebView adds what WKWebView can: it goes nowhere,
// keeps nothing and carries no data out but the page's height and that it started, each with the
// version it is of.
//
// A page the bot revised is drawn where its first version is, in the same WebView, by the
// desktop's rules (`packages/ui/src/work/page-edits.ts`): the latest version once it can be read,
// and the last that worked when a later one doesn't start.

import {
  APP_NAME_MAX_CHARS,
  APP_TINTS,
  gatewayStamp,
  pageValuesOf,
  randomId,
  toBase64,
  type ChatFile,
  type TranscriptItem,
} from "@clawtrate/core";
import { requireNativeView } from "expo";
import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Modal, View, type ViewProps } from "react-native";
import type WebView from "react-native-webview";
import type { WebViewMessageEvent } from "react-native-webview";
import { readBotFile } from "../bot-files.ts";
import { OpenAppContext, ShowPageContext } from "../file-links.ts";
import { appRights, APPS_WORDS } from "../presentation/apps.ts";
import { refusalWords } from "../presentation/composer.ts";
import { samePreviewConnection } from "../presentation/document-previews.ts";
import { useLiveFrame } from "../../../../packages/ui/src/work/live-frame.ts";
import {
  failVersion,
  firstVersion,
  offeredVersions,
  PAGE_EDIT_WORDS,
  pageFiles,
  retryVersion,
  startVersion,
  useEditsTick,
  versionFailed,
  versionsOf,
  versionStarted,
} from "../../../../packages/ui/src/work/page-edits.ts";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { AppCard } from "./AppCard.tsx";
import { pageColours, PageWebView } from "./PageWebView.tsx";
import { ClockRow, ScreenFrame } from "./ScreenFrame.tsx";
import { Button, SHEET_TURNS, Txt } from "./ui.tsx";

export const PAGE_WORDS = {
  expand: "Expand",
  close: "Close",
  restart: "Restart",
  loading: "Loading page…",
  notYet: "This page hasn’t started yet.",
  stopped: "This page stopped working.",
  tryAgain: "Try again",
} as const;

/** Where an expanded page shows: the app's native slot (`ClawtratePageSlot.swift`). */
const Slot = requireNativeView<ViewProps & { page: string }>("ClawtratePageSlot");

type Read =
  | { status: "shown"; source: string }
  | { status: "failed"; note: string; retry: boolean };

type Props = {
  taskKey: string;
  file: ChatFile & { artifactId: string };
  drawnOn: ShownStamp;
  onScreen: boolean;
  /** Saves the version drawn, which may not be the row's own file. */
  onSave: (file: ChatFile) => void;
  saving: boolean;
  note: string | null;
};

/** The app each page was saved as since Clawtrate started, by the page's first version. */
const savedAs = new Map<string, string>();

const NO_ITEMS: readonly TranscriptItem[] = [];
const titleOf = (file: ChatFile) => file.name.replace(/\.html?$/i, "");

/**
 * Loaded only when a chat has a page (`BotFiles.tsx`), as the desktop viewer is. A page that
 * revises one earlier in the chat is drawn there, in its place, and here only says so once it
 * has started. A page that is an app is drawn as that app.
 */
export default function InteractivePage(props: Props) {
  const { app } = props.file;
  return app === undefined ? (
    <PageInChat {...props} />
  ) : (
    <AppCard taskKey={props.taskKey} file={{ ...props.file, app }} onScreen={props.onScreen} />
  );
}

function PageInChat(props: Props) {
  const { taskKey, file } = props;
  const { redact } = useRuntime();
  useEditsTick();
  const items = useClawtrateState().transcripts[taskKey]?.items ?? NO_ITEMS;
  // Named as the chat's own rows are, with every credential this host holds scrubbed out.
  const files = useMemo(
    () => pageFiles(items).map((each) => ({ ...each, name: redact(each.name) })),
    [items, redact],
  );
  const first = firstVersion(files, file.artifactId);
  const versions = versionsOf(files, first);
  // A revision that was only slow to start is tried again when its page is drawn anew, as when
  // its chat opens again.
  useEffect(() => {
    if (first === file.artifactId) for (const each of versions) retryVersion(each.artifactId!);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the page is drawn
  }, []);
  if (first !== file.artifactId)
    return versionStarted(file.artifactId) ? (
      <RevisedHere first={first} title={redact(titleOf(file))} />
    ) : null;
  const ids = offeredVersions(versions.map((each) => each.artifactId!));
  const offered = versions.filter((each) => ids.includes(each.artifactId!));
  return (
    <PageSheet
      {...props}
      versions={offered.length > 0 ? offered : [file]}
      latest={versions.at(-1)?.artifactId ?? first}
    />
  );
}

function RevisedHere({ first, title }: { first: string; title: string }) {
  const show = useContext(ShowPageContext);
  return (
    <View
      testID="interactive-page-revised"
      style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6 }}
    >
      <Txt size={S["text-sm"]} color="text-muted">
        {PAGE_EDIT_WORDS.revisedHere(title)}
      </Txt>
      {show && (
        <Button
          small
          variant="quiet"
          label={PAGE_EDIT_WORDS.show}
          spoken={`Show ${title}`}
          testID="interactive-page-show"
          style={{ paddingHorizontal: 0 }}
          onPress={() => show(first, title)}
        />
      )}
    </View>
  );
}

function PageSheet({
  taskKey,
  versions,
  latest,
  drawnOn,
  onScreen,
  onSave,
  saving,
  note,
}: Omit<Props, "file"> & {
  /** The versions of the page that can be drawn, oldest first (`offeredVersions`). */
  versions: readonly ChatFile[];
  /** The page's latest version, also when it didn't start. */
  latest: string;
}) {
  const { send, client, redact } = useRuntime();
  const state = useClawtrateState();
  const openApp = useContext(OpenAppContext);
  const [toApps, setToApps] = useState<{ busy: boolean; failed: string | null }>({
    busy: false,
    failed: null,
  });
  const theme = useTheme();
  const { c } = theme;
  // The slot finds the WebView by this, so it is this page's alone.
  const webId = `interactive-page-web-${useId()}`;
  const [expanded, setExpanded] = useState(false);
  const live = useLiveFrame(onScreen, expanded, true);
  // Each version's read, by its id; none while it is being read.
  const [reads, setReads] = useState<ReadonlyMap<string, Read>>(new Map());
  const sourceOf = (each: ChatFile) => {
    const read = reads.get(each.artifactId!);
    return read?.status === "shown" ? read.source : null;
  };
  // The last version that can be read is the one asked for. The one drawn is the last read so
  // far: the version drawn before stays until the one after it can be drawn.
  const readable = versions.filter((each) => reads.get(each.artifactId!)?.status !== "failed");
  const wanted = readable.at(-1)?.artifactId ?? null;
  const asked = wanted === null ? undefined : reads.get(wanted);
  const drawn = readable.findLast((each) => sourceOf(each) !== null);
  const shown = drawn ? sourceOf(drawn) : null;
  const shownFile = drawn ?? versions.at(-1)!;
  const version = drawn?.artifactId ?? null;
  const first = versions[0]!.artifactId!;
  const title = titleOf(shownFile);
  const missed = reads.get(versions.at(-1)!.artifactId!);
  // Until the page says how tall it is. The page itself still starts in a 720-point frame, as
  // preview_page does (`page-host.mts`); this only holds its place, low so a short page doesn't
  // push the bot's words off the screen while it loads (#4885).
  const [height, setHeight] = useState(240);
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  // The version drawn when iOS ended the page's process: the next one drawn loads the page anew.
  const [lostOn, setLostOn] = useState<string | null>(null);
  const web = useRef<WebView>(null);

  useEffect(() => {
    if (!live || wanted === null || asked !== undefined) return;
    let visible = true;
    const connection = client.store.get().connection;
    const store = { getState: client.store.get, subscribe: client.store.subscribe };
    const gone = () => !visible || !samePreviewConnection(connection, store.getState().connection);
    const done = (read: Read) => setReads((now) => new Map(now).set(wanted, read));
    void readBotFile(send, store, drawnOn, taskKey, wanted, gone)
      .then((result) => {
        if (!result || gone()) return;
        done(
          result.status === "content"
            ? { status: "shown", source: toBase64(result.bytes) }
            : result.status === "too-large"
              ? { status: "failed", note: "This page is too large to show.", retry: false }
              : { status: "failed", note: result.message, retry: result.retryable },
        );
      })
      .catch(() => {
        if (visible) done({ status: "failed", note: "Couldn't read this page.", retry: true });
      });
    return () => {
      visible = false;
    };
  }, [live, wanted, asked, client, send, drawnOn, taskKey]);

  // A version drawn in place of another starts afresh in the same WebView, with what was set on
  // the one before it (`scripts/page-host.mts`), also when its bytes are the same.
  useEffect(() => {
    if (!ready || shown === null) return;
    setFailure(null);
    setSlow(false);
    setStarted(false);
    web.current?.injectJavaScript(
      `window.page?.open(${JSON.stringify({ source: shown, title, version })}); true;`,
    );
  }, [ready, shown, title, version]);
  // After the page opens, and again whenever the theme changes, as the desktop does.
  const colours = pageColours(theme);
  useEffect(() => {
    if (ready) web.current?.injectJavaScript(`window.page?.look(${colours}); true;`);
  }, [ready, colours]);
  // A revision that has never started here. One that stops before it starts, or hasn't drawn in
  // its time, gives way to the last version that worked.
  const unproven =
    version !== null && version !== first && !versionStarted(version) ? version : null;
  // A page says how tall it is once it starts. One that hasn't in ten seconds may only be slow
  // (#4288): it goes on starting under a note that says so, and is shown once it starts.
  useEffect(() => {
    if (!ready || shown === null || failure !== null || started) return;
    const timer = setTimeout(
      () => (unproven === null ? setSlow(true) : failVersion(unproven, true)),
      10_000,
    );
    return () => clearTimeout(timer);
  }, [ready, shown, failure, started, unproven]);
  const trouble = failure ?? (slow ? PAGE_WORDS.notYet : null);
  useEffect(() => {
    if (trouble === null) return;
    setExpanded(false);
    AccessibilityInfo.announceForAccessibility(trouble);
  }, [trouble]);
  const notStarted = versionFailed(latest) && version !== null && versionStarted(version);
  useEffect(() => {
    if (notStarted) AccessibilityInfo.announceForAccessibility(PAGE_EDIT_WORDS.notStarted);
  }, [notStarted]);

  // Only this shape comes back from the host document; anything else is dropped. The bridge is
  // the top document's alone, and the page's frame runs only the runtime's own hashed script.
  const message = ({ nativeEvent }: WebViewMessageEvent) => {
    if (nativeEvent.url === "about:srcdoc") return;
    let data: {
      ready?: unknown;
      version?: unknown;
      started?: unknown;
      height?: unknown;
      error?: unknown;
      escape?: unknown;
      kept?: unknown;
    };
    try {
      data = JSON.parse(nativeEvent.data);
    } catch {
      return;
    }
    if (data.ready === true) {
      setStarted(false);
      setLostOn(null);
      setReady(true);
    } else if (data.escape === true) setExpanded(false);
    // What a version replaced said last, still on its way, is never the next one's.
    else if (data.version !== version) return;
    else if (data.started === true) {
      if (version !== null) startVersion(version);
    } else if (data.error === true) {
      if (unproven === null) setFailure(PAGE_WORDS.stopped);
      else failVersion(unproven);
    } else if (data.kept !== undefined) {
      const appId = savedAs.get(first);
      const values = pageValuesOf(data.kept);
      if (appId && values?.length)
        void send({ type: "setAppValues", appId, writeId: randomId(), values, stamp: stamp() })
          .then(({ outcome }) => {
            if (outcome !== "taken") setToApps({ busy: false, failed: APPS_WORDS.notMoved });
          })
          .catch(() => setToApps({ busy: false, failed: APPS_WORDS.notMoved }));
    } else if (typeof data.height === "number" && Number.isFinite(data.height)) {
      setStarted(true);
      setSlow(false);
      setHeight(Math.min(16000, Math.max(80, Math.ceil(data.height))));
    }
  };
  useEffect(() => {
    if (lostOn === null || version === lostOn) return;
    setLostOn(null);
    setFailure(null);
    setSlow(false);
    web.current?.reload();
  }, [lostOn, version]);
  const stamp = () => gatewayStamp(client.store.get().connection);
  const app = state.apps?.find(({ id }) => id === savedAs.get(first));
  const saveToApps = () => {
    setToApps({ busy: true, failed: null });
    send({
      ...{ type: "savePageAsApp", key: taskKey, artifactId: version!, icon: "box" },
      ...{ name: title.slice(0, APP_NAME_MAX_CHARS), tint: APP_TINTS[0]!, stamp: stamp() },
    }).then(
      ({ appId }) => {
        savedAs.set(first, appId);
        setToApps({ busy: false, failed: null });
        // What the person set on it goes along.
        web.current?.injectJavaScript("window.page?.keep(); true;");
      },
      (error: unknown) => setToApps({ busy: false, failed: refusalWords(error, redact) }),
    );
  };
  const restart = () => {
    setFailure(null);
    setStarted(false);
    web.current?.injectJavaScript("window.page?.restart(); true;");
  };
  const tryAgain = () => {
    if (missed?.status === "failed") {
      setReads((now) => new Map([...now].filter(([, read]) => read.status !== "failed")));
      return;
    }
    // A lost web content process takes the host document with it: load it afresh.
    setFailure(null);
    setSlow(false);
    setReady(false);
    web.current?.reload();
  };

  const running = live && shown !== null;
  const tools = (closing: boolean) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
      <Txt
        weight="medium"
        numberOfLines={1}
        accessibilityRole={closing ? "header" : undefined}
        style={{ flex: 1 }}
      >
        {title}
      </Txt>
      {running && failure === null && (
        <Button
          small
          label={PAGE_WORDS.restart}
          spoken={`Restart ${title}`}
          testID="interactive-page-restart"
          onPress={restart}
        />
      )}
      <Button
        small
        label="Save"
        spoken={`Save ${shownFile.name}`}
        hint="Opens the share sheet"
        busy={saving}
        testID="interactive-page-save"
        onPress={() => onSave(shownFile)}
      />
      {closing ? (
        <Button
          small
          label={PAGE_WORDS.close}
          spoken={`Close ${title}`}
          testID="interactive-page-close"
          onPress={() => setExpanded(false)}
        />
      ) : (
        <Button
          small
          label={PAGE_WORDS.expand}
          spoken={`Expand ${title}`}
          disabled={!started || failure !== null}
          testID="interactive-page-expand"
          onPress={() => setExpanded(true)}
        />
      )}
    </View>
  );
  // A version that couldn't be read leaves the one before it drawn, and says so.
  const fallback =
    missed?.status === "failed"
      ? { note: missed.note, retry: missed.retry }
      : trouble !== null
        ? { note: trouble, retry: true }
        : null;

  return (
    <View
      testID="interactive-page"
      accessibilityLabel={title}
      style={{
        alignSelf: "stretch",
        gap: S["space-2"],
        paddingVertical: 8,
        paddingHorizontal: 12,
        borderRadius: S["radius-md"],
        borderWidth: 1,
        borderColor: c.border,
        backgroundColor: c["bg-inset"],
      }}
    >
      {tools(false)}
      {note !== null && (
        <Txt testID="interactive-page-note" size={S["text-sm"]} color="text-muted">
          {note}
        </Txt>
      )}
      {notStarted && (
        <Txt testID="interactive-page-not-started" size={S["text-sm"]} color="text-muted">
          {PAGE_EDIT_WORDS.notStarted}
        </Txt>
      )}
      {fallback ? (
        <View style={{ gap: S["space-2"], alignItems: "flex-start" }}>
          <Txt testID="interactive-page-failed" size={S["text-sm"]} color="text-muted">
            {fallback.note}
          </Txt>
          {fallback.retry && (
            <Button
              label={PAGE_WORDS.tryAgain}
              spoken={`Try again to open ${title}`}
              testID="interactive-page-retry"
              onPress={tryAgain}
            />
          )}
        </View>
      ) : (
        !started && (
          <Txt testID="interactive-page-loading" size={S["text-sm"]} color="text-muted">
            {PAGE_WORDS.loading}
          </Txt>
        )
      )}
      {running && (
        <View
          testID="interactive-page-box"
          style={{
            height: failure === null ? height : 0,
            opacity: started ? 1 : 0,
            overflow: "hidden",
            marginHorizontal: -12,
          }}
        >
          <PageWebView
            ref={web}
            testID={webId}
            onMessage={message}
            onError={() => setFailure(PAGE_WORDS.stopped)}
            onContentProcessDidTerminate={() => {
              setReady(false);
              setLostOn(version);
              setFailure(PAGE_WORDS.stopped);
            }}
            // Inline the page is as tall as it is, so the chat takes every vertical swipe.
            scrollEnabled={expanded}
          />
        </View>
      )}
      {toApps.failed !== null && (
        <Txt testID="interactive-page-app-failed" size={S["text-sm"]} color="text-muted">
          {toApps.failed}
        </Txt>
      )}
      {started && failure === null && app && openApp ? (
        <Button
          small
          label={APPS_WORDS.open}
          spoken={`Open ${title} in Apps`}
          testID="interactive-page-open-app"
          onPress={() => openApp(app.id)}
        />
      ) : (
        started &&
        failure === null &&
        !app &&
        state.apps &&
        appRights(state).manage && (
          <Button
            small
            label={APPS_WORDS.saveToApps}
            spoken={`Save ${title} to Apps`}
            busy={toApps.busy}
            testID="interactive-page-save-app"
            onPress={saveToApps}
          />
        )
      )}
      {expanded && (
        <Modal
          supportedOrientations={SHEET_TURNS}
          visible
          transparent
          animationType="fade"
          onRequestClose={() => setExpanded(false)}
        >
          <ScreenFrame
            accessibilityViewIsModal
            onAccessibilityEscape={() => setExpanded(false)}
            testID="interactive-page-full"
            style={{ flex: 1, backgroundColor: c.bg }}
          >
            <ClockRow style={{ paddingHorizontal: S["space-4"], paddingVertical: S["space-2"] }}>
              {tools(true)}
            </ClockRow>
            <Slot page={webId} style={{ flex: 1 }} />
          </ScreenFrame>
        </Modal>
      )}
    </View>
  );
}
