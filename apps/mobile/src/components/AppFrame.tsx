// An app's own page, live, with the entries that aren't saved above it (#6634). The page never says
// which app it is: what it writes goes to the session of the app drawn here
// (`packages/core/src/app-session.ts`), which every place that draws the app shares. So a page
// that starts again, or in another place, has its records and what was half typed in it.

import { toBase64, utf8Bytes, type AppFrame as Frame, type AppSource } from "@clawtrate/core";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, ActivityIndicator, useWindowDimensions, View } from "react-native";
import type WebView from "react-native-webview";
import type { WebViewMessageEvent } from "react-native-webview";
import type { OpenApp } from "../open-apps.ts";
import { APPS_WORDS as W } from "../presentation/apps.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { pageColours, PageWebView } from "./PageWebView.tsx";
import { Button, Txt } from "./ui.tsx";

const SLOW_MS = 10_000;

type Props = {
  appId: string;
  title: string;
  version: number;
  /** On a copy of the records: a design tried before it is used. */
  trial?: boolean;
  /** In a chat, as tall as its page; else it fills its place and scrolls in it. */
  inline?: boolean;
};

export default function AppFrame({ appId, version, trial = false, ...props }: Props) {
  const { openApps, send, redact, client } = useRuntime();
  const [source, setSource] = useState<AppSource | null>(null);
  const [opened, setOpened] = useState<OpenApp | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [asks, setAsks] = useState(0);
  // The version before it stays drawn until this one is read.
  useEffect(() => {
    let shown = true;
    openApps
      .whenConnected(() => {
        const { gatewayId, target } = client.store.get().connection;
        return send({ type: "readAppSource", appId, n: version, stamp: { gatewayId, target } });
      })
      .then(
        (read) => shown && setSource(read),
        (error: unknown) => shown && setFailed(refusalWords(error, redact)),
      );
    return () => {
      shown = false;
    };
  }, [appId, version, asks, openApps, send, client, redact]);
  const trialOf = trial ? source?.collections : undefined;
  const waits = trial && !trialOf;
  useEffect(() => {
    if (waits) return;
    let shown = true;
    const app = openApps.hold(appId, trialOf);
    app.opened.then(
      (now) => shown && setOpened(now),
      (error: unknown) => shown && setFailed(refusalWords(error, redact)),
    );
    return () => {
      shown = false;
      setOpened(null);
      app.release();
    };
  }, [appId, waits, trialOf, asks, openApps, redact]);
  if (source && opened) return <Page {...props} app={opened} source={source} />;
  return failed === null ? (
    <Opening />
  ) : (
    <Line text={failed}>
      <Button
        small
        label={W.tryAgain}
        testID="app-frame-retry"
        onPress={() => {
          setFailed(null);
          setAsks(asks + 1);
        }}
      />
    </Line>
  );
}

const Opening = () => (
  <View style={{ padding: S["space-6"], alignItems: "center" }}>
    <ActivityIndicator accessibilityLabel={W.opening} />
  </View>
);

function Line({
  text,
  more,
  children,
}: {
  text: string;
  more?: string | null;
  children?: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        gap: S["space-2"],
        paddingHorizontal: S["space-4"],
        paddingVertical: S["space-2"],
        backgroundColor: c["bg-inset"],
      }}
    >
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140 }}>
        <Txt weight="medium">{text}</Txt>
        {more && (
          <Txt size={S["text-sm"]} color="text-muted">
            {more}
          </Txt>
        )}
      </View>
      {children}
    </View>
  );
}

function Page({
  app,
  source,
  title,
  inline = false,
}: Pick<Props, "title" | "inline"> & { app: OpenApp; source: AppSource }) {
  const { session } = app;
  const { redact } = useRuntime();
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  const { status, connected, unsaved, why } = useSyncExternalStore(
    session.subscribe,
    () => session.state,
  );
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [height, setHeight] = useState(240);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [starts, setStarts] = useState(0);
  const web = useRef<WebView>(null);
  const frame = useRef<Frame | null>(null);
  /** The times in a row the page stopped before it drew anything. */
  const misses = useRef(0);
  const lostAt = useRef(0);
  const run = (code: string) => web.current?.injectJavaScript(`window.page?.${code}; true;`);
  // Each start of the page is a version of its own to the host: what one before it says is dropped.
  const version = `${source.n}.${starts}`;

  useEffect(() => {
    if (!ready) return;
    setStarted(false);
    setTrouble(null);
    const input = {
      ...{ source: toBase64(utf8Bytes(source.source)), title, version, fills: !inline },
      ...{ app: { connected: session.state.connected }, kept: app.values() },
    };
    run(`open(${JSON.stringify(input)})`);
    return () => {
      frame.current?.close();
      frame.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new name isn't a new start
  }, [ready, source, version, app, inline]);
  const look = `${pageColours(theme)},${fontScale}`;
  useEffect(() => {
    if (ready) run(`look(${look})`);
  }, [ready, look]);
  useEffect(() => {
    if (!ready || started || trouble !== null) return;
    const timer = setTimeout(() => setTrouble(W.notYet), SLOW_MS);
    return () => clearTimeout(timer);
  }, [ready, started, trouble, version]);
  const notSaved = unsaved > 0 ? W.notSaved(unsaved) : null;
  const said = trouble ?? notSaved;
  useEffect(() => {
    if (said !== null) AccessibilityInfo.announceForAccessibility(said);
  }, [said]);

  // Only this shape comes back from the host document; the session checks what the page wrote.
  const message = ({ nativeEvent }: WebViewMessageEvent) => {
    if (nativeEvent.url === "about:srcdoc") return;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(nativeEvent.data);
    } catch {
      return;
    }
    if (data.ready === true) return setReady(true);
    if (data.version !== version) return;
    if (data.opened === true) {
      frame.current?.close();
      frame.current = session.open((told) =>
        run(`tell(${JSON.stringify(told)}, ${JSON.stringify(version)})`),
      );
    } else if (data.appWrite !== undefined) frame.current?.receive({ appWrite: data.appWrite });
    else if (data.kept !== undefined) {
      app.keep(data.kept);
      frame.current?.receive({ kept: data.kept });
    } else if (data.started === true) {
      misses.current = 0;
      setStarted(true);
      setTrouble(null);
    } else if (data.error === true) {
      // What was half typed can be why it never draws: the third start goes without it.
      if (!started && (misses.current += 1) > 1) app.keep([]);
      setTrouble(W.stopped);
    } else if (typeof data.height === "number" && Number.isFinite(data.height))
      setHeight(Math.min(16000, Math.max(80, Math.ceil(data.height))));
  };
  // iOS ends a page's process to have its memory back, most often with Clawtrate in the background:
  // the page starts again by itself, unless that is what ends it.
  const lost = () => {
    const again = Date.now() - lostAt.current > SLOW_MS;
    lostAt.current = Date.now();
    setReady(false);
    setStarted(false);
    if (again) web.current?.reload();
    else setTrouble(W.stopped);
  };
  const tryAgain = () => {
    setTrouble(null);
    if (ready) setStarts(starts + 1);
    else web.current?.reload();
  };

  return (
    <View style={inline ? undefined : { flex: 1 }}>
      {notSaved !== null ? (
        <View testID="app-unsaved">
          <Line text={notSaved} more={connected ? why && redact(why) : W.notConnected}>
            {connected && (
              <Button
                small
                label={W.tryAgain}
                testID="app-unsaved-retry"
                onPress={() => session.retry()}
              />
            )}
            <Button
              small
              variant="quiet"
              label={W.discard}
              testID="app-unsaved-discard"
              onPress={() => session.discard()}
            />
          </Line>
        </View>
      ) : (
        !connected &&
        status !== "closed" && (
          <Txt
            testID="app-not-connected"
            size={S["text-sm"]}
            color="text-muted"
            style={{ textAlign: "center", paddingVertical: S["space-1"] }}
          >
            {W.notConnected}
          </Txt>
        )
      )}
      {status === "failed" && (
        <Line text={W.notRead}>
          <Button
            small
            label={W.tryAgain}
            testID="app-records-retry"
            onPress={() => session.retry()}
          />
        </Line>
      )}
      {trouble !== null && (
        <Line text={trouble}>
          <Button small label={W.tryAgain} testID="app-page-retry" onPress={tryAgain} />
        </Line>
      )}
      {!started && trouble === null && <Opening />}
      <View
        testID="app-page"
        style={[
          inline ? { height: trouble === W.stopped ? 0 : height, overflow: "hidden" } : { flex: 1 },
          { opacity: started ? 1 : 0 },
        ]}
      >
        <PageWebView
          ref={web}
          testID="app-web"
          onMessage={message}
          onError={() => setTrouble(W.stopped)}
          onContentProcessDidTerminate={lost}
          scrollEnabled={false}
        />
      </View>
    </View>
  );
}
