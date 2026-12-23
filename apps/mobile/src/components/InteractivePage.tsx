// A page a bot published with `render_page` (`application/vnd.clawtrate.page`), live in the chat
// as on the desktop (`packages/ui/src/work/InteractivePage.tsx`). It runs in the engine's own page
// runtime, inside a document of fixed bytes (`scripts/page-host.mts`): a sandboxed frame with no
// network, whose scripts run in a worker. The WebView adds what WKWebView can: it goes nowhere,
// keeps nothing and carries no data out but the page's height.

import { toBase64, type ChatFile } from "@clawtrate/core";
import pageHost from "clawtrate-page-host";
import { requireNativeView } from "expo";
import { useEffect, useId, useRef, useState } from "react";
import { AccessibilityInfo, Modal, View, type ViewProps } from "react-native";
import WebView, { type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";
import { readBotFile } from "../bot-files.ts";
import { samePreviewConnection } from "../presentation/document-previews.ts";
import { useLiveFrame } from "../../../../packages/ui/src/work/live-frame.ts";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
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

const source = { html: pageHost };
// Every address reaches the handler below, which refuses all but the two documents the page
// itself is. An address outside `originWhitelist` would be handed to the system to open instead.
const origins = ["*"];
/** The host document, and the frame inside it. Nothing else loads, in either. */
export const refuseNavigation = ({ url }: WebViewNavigation) =>
  url === "about:blank" || url === "about:srcdoc";

type Read =
  | { status: "loading" }
  | { status: "shown"; source: string }
  | { status: "failed"; note: string; retry: boolean };

// Loaded only when a chat has a page (`BotFiles.tsx`), as the desktop viewer is.
export default function InteractivePage({
  taskKey,
  file,
  drawnOn,
  onScreen,
  onSave,
  saving,
  note,
}: {
  taskKey: string;
  file: ChatFile & { artifactId: string };
  drawnOn: ShownStamp;
  onScreen: boolean;
  onSave: () => void;
  saving: boolean;
  note: string | null;
}) {
  const { send, client } = useRuntime();
  const { c, scheme } = useTheme();
  const title = file.name.replace(/\.html?$/i, "");
  // The slot finds the WebView by this, so it is this page's alone.
  const webId = `interactive-page-web-${useId()}`;
  const [expanded, setExpanded] = useState(false);
  const live = useLiveFrame(onScreen, expanded, true);
  const [read, setRead] = useState<Read>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  // Until the page says how tall it is. The page itself still starts in a 720-point frame, as
  // preview_page does (`page-host.mts`); this only holds its place, low so a short page doesn't
  // push the bot's words off the screen while it loads (#4885).
  const [height, setHeight] = useState(240);
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const web = useRef<WebView>(null);
  const { artifactId } = file;

  useEffect(() => {
    if (!live || read.status !== "loading") return;
    let visible = true;
    const connection = client.store.get().connection;
    const store = { getState: client.store.get, subscribe: client.store.subscribe };
    const gone = () => !visible || !samePreviewConnection(connection, store.getState().connection);
    void readBotFile(send, store, drawnOn, taskKey, artifactId, gone)
      .then((result) => {
        if (!result || gone()) return;
        setRead(
          result.status === "content"
            ? { status: "shown", source: toBase64(result.bytes) }
            : result.status === "too-large"
              ? { status: "failed", note: "This page is too large to show.", retry: false }
              : { status: "failed", note: result.message, retry: result.retryable },
        );
      })
      .catch(() => {
        if (visible) setRead({ status: "failed", note: "Couldn't read this page.", retry: true });
      });
    return () => {
      visible = false;
    };
  }, [live, read.status, attempt, client, send, drawnOn, taskKey, artifactId]);

  const shown = read.status === "shown" ? read.source : null;
  useEffect(() => {
    if (!ready || shown === null) return;
    setFailure(null);
    web.current?.injectJavaScript(
      `window.page?.open(${JSON.stringify({ source: shown, title })}); true;`,
    );
  }, [ready, shown, title]);
  // After the page opens, and again whenever the theme changes, as the desktop does.
  const colours = `${scheme === "dark"},${JSON.stringify({
    "--background": c.bg,
    "--foreground": c.text,
    "--muted-foreground": c["text-muted"],
    "--primary": c.accent,
  })}`;
  useEffect(() => {
    if (ready) web.current?.injectJavaScript(`window.page?.look(${colours}); true;`);
  }, [ready, colours]);
  // A page says how tall it is once it starts. One that hasn't in ten seconds may only be slow
  // (#4288): it goes on starting under a note that says so, and is shown once it starts.
  useEffect(() => {
    if (!ready || shown === null || failure !== null || started) return;
    const timer = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(timer);
  }, [ready, shown, failure, started]);
  const trouble = failure ?? (slow ? PAGE_WORDS.notYet : null);
  useEffect(() => {
    if (trouble === null) return;
    setExpanded(false);
    AccessibilityInfo.announceForAccessibility(trouble);
  }, [trouble]);

  // Only this shape comes back from the host document; anything else is dropped. The bridge is
  // the top document's alone, and the page's frame runs only the runtime's own hashed script.
  const message = ({ nativeEvent }: WebViewMessageEvent) => {
    if (nativeEvent.url === "about:srcdoc") return;
    let data: { ready?: unknown; height?: unknown; error?: unknown; escape?: unknown };
    try {
      data = JSON.parse(nativeEvent.data);
    } catch {
      return;
    }
    if (data.ready === true) {
      setStarted(false);
      setReady(true);
    } else if (data.error === true) setFailure(PAGE_WORDS.stopped);
    else if (data.escape === true) setExpanded(false);
    else if (typeof data.height === "number" && Number.isFinite(data.height)) {
      setStarted(true);
      setSlow(false);
      setHeight(Math.min(16000, Math.max(80, Math.ceil(data.height))));
    }
  };
  const restart = () => {
    setFailure(null);
    setStarted(false);
    web.current?.injectJavaScript("window.page?.restart(); true;");
  };
  const tryAgain = () => {
    if (read.status === "failed") {
      setRead({ status: "loading" });
      setAttempt((n) => n + 1);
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
        spoken={`Save ${file.name}`}
        hint="Opens the share sheet"
        busy={saving}
        testID="interactive-page-save"
        onPress={onSave}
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
  const fallback =
    read.status === "failed"
      ? { note: read.note, retry: read.retry }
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
          <WebView
            ref={web}
            testID={webId}
            source={source}
            originWhitelist={origins}
            onShouldStartLoadWithRequest={refuseNavigation}
            onMessage={message}
            onError={() => setFailure(PAGE_WORDS.stopped)}
            onContentProcessDidTerminate={() => setFailure(PAGE_WORDS.stopped)}
            javaScriptEnabled
            javaScriptCanOpenWindowsAutomatically={false}
            setSupportMultipleWindows={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            allowsLinkPreview={false}
            allowsBackForwardNavigationGestures={false}
            mediaPlaybackRequiresUserAction
            dataDetectorTypes="none"
            incognito
            cacheEnabled={false}
            // Inline the page is as tall as it is, so the chat takes every vertical swipe.
            scrollEnabled={expanded}
            bounces={false}
            containerStyle={{ backgroundColor: "transparent" }}
            style={{ backgroundColor: "transparent" }}
          />
        </View>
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
