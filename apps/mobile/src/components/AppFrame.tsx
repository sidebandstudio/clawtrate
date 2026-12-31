// An app's own page, live, with the entries that aren't saved under it (#6634). The page never says
// which app it is: what it writes goes to the session of the app drawn here
// (`packages/core/src/app-session.ts`), which every place that draws the app shares. So a page
// that starts again, or in another place, has its records and what was half typed in it.

import {
  PAGE_REFRESH,
  pageValueChanges,
  pageValuesOf,
  toBase64,
  utf8Bytes,
  type AppFrame as Frame,
  type AppSource,
  type PageValues,
} from "@clawtrate/core";
import {
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type ComponentRef,
} from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import type WebView from "react-native-webview";
import type { WebViewMessageEvent } from "react-native-webview";
import { reviewLines } from "../../../../packages/ui/src/apps/words.ts";
import { AppFieldContext } from "../file-links.ts";
import type { OpenApp } from "../open-apps.ts";
import { APPS_WORDS as W } from "../presentation/apps.ts";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { pageColours, PageSlot, PageWebView } from "./PageWebView.tsx";
import { useScreenInsets } from "./ScreenFrame.tsx";
import { Button, Txt } from "./ui.tsx";

const SLOW_MS = 10_000;

type Props = {
  /** Full-screen pages draw their controls in the current slot. Null while offscreen. */
  show?: ((page: ReactNode) => void) | null | undefined;
  onLost?: () => void;
  appId: string;
  title: string;
  version: number;
  /** On a copy of the records: a design tried before it is used. */
  trial?: boolean;
  /** In a chat, as tall as its page; else it fills its place and scrolls in it. */
  inline?: boolean;
  onScreen?: boolean;
};

function Display({ show, children }: Pick<Props, "show"> & { children: ReactNode }) {
  useLayoutEffect(() => show?.(children), [show, children]);
  return show === undefined ? children : null;
}

export default function AppFrame({ appId, version, trial = false, ...props }: Props) {
  const { openApps, send, client } = useRuntime();
  const [source, setSource] = useState<AppSource | null>(null);
  const [opened, setOpened] = useState<OpenApp | null>(null);
  const [failed, setFailed] = useState(false);
  const [asks, setAsks] = useState(0);
  const [reopens, setReopens] = useState(0);
  // The version before it stays drawn until this one is read.
  useEffect(() => {
    const reading = new AbortController();
    setFailed(false);
    openApps
      .whenConnected(reading.signal, () => {
        const { gatewayId, target } = client.store.get().connection;
        return send({ type: "readAppSource", appId, n: version, stamp: { gatewayId, target } });
      })
      .then(
        (read) => !reading.signal.aborted && setSource(read),
        () => !reading.signal.aborted && setFailed(true),
      );
    return () => reading.abort();
  }, [appId, version, asks, openApps, send, client]);
  const trialOf = trial ? source?.collections : undefined;
  const waits = trial && !trialOf;
  useEffect(() => {
    if (waits) return;
    let shown = true;
    const app = openApps.hold(appId, trialOf);
    app.opened.then(
      (now) => shown && setOpened(now),
      () => shown && setFailed(true),
    );
    return () => {
      shown = false;
      setOpened(null);
      app.release();
    };
  }, [appId, waits, trialOf, reopens, openApps]);
  const { show, onLost } = props;
  useLayoutEffect(() => {
    if (failed && show === null) onLost?.();
  }, [failed, show, onLost]);
  const running = source && opened;
  const warning = failed && (
    <Line text={running ? W.versionFailed : W.notLoaded}>
      <Button
        small
        label={W.tryAgain}
        testID="app-frame-retry"
        onPress={() => {
          if (!opened) setReopens(reopens + 1);
          setAsks(asks + 1);
        }}
      />
    </Line>
  );
  return source && opened ? (
    <Page {...props} app={opened} source={source} version={version} warning={warning} />
  ) : (
    <Display show={show}>{warning || <Loading />}</Display>
  );
}

const Loading = () => (
  <View style={{ padding: S["space-6"], alignItems: "center" }}>
    <ActivityIndicator accessibilityLabel={W.loading} />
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

function sameDraft(draft: Map<string, string>, values: PageValues) {
  return draft.size === values.length && values.every(([key, value]) => draft.get(key) === value);
}

function Page({
  app,
  source: latest,
  version: requested,
  title,
  inline = false,
  onScreen = true,
  show,
  onLost,
  warning,
}: Pick<Props, "version" | "title" | "inline" | "onScreen" | "show" | "onLost"> & {
  warning: ReactNode;
  app: OpenApp;
  source: AppSource;
}) {
  const { session } = app;
  const [edited, setEdited] = useState<AppSource | null>(null);
  const source = edited ?? latest;
  const { redact } = useRuntime();
  const theme = useTheme();
  const { fontScale } = useWindowDimensions();
  const state = useSyncExternalStore(session.subscribe, () => session.state);
  const { status, connected, unsaved, why, review } = state;
  const [valuesVersion, setValuesVersion] = useState(0);
  const [refresh, setRefresh] = useState<(() => void) | null>(null);
  const [ready, setReady] = useState(false);
  const [started, setStarted] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [height, setHeight] = useState(240);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [starts, setStarts] = useState(0);
  const webId = useId();
  // A parked page keeps the last slot's size. A resize here would clamp its scroll.
  const [size, setSize] = useState<{ width: number; height: number }>();
  const web = useRef<WebView>(null);
  const frame = useRef<Frame | null>(null);
  const tryEmpty = useRef(false);
  const pending = useRef<{ kept?: PageValues } | null>(null);
  const changes = useRef<ReturnType<typeof pageValueChanges> | null>(null);
  const draft = useRef<Map<string, string> | null>(null);
  const parkedAt = useRef(0);
  const lostAt = useRef(0);
  const run = (code: string) => web.current?.injectJavaScript(`window.page?.${code}; true;`);
  // Each start of the page is a version of its own to the host: what one before it says is dropped.
  const version = `${source.n}.${starts + valuesVersion}`;

  // The other copy may have edited the draft while this one was away.
  useLayoutEffect(() => {
    if (show === null) parkedAt.current = Date.now();
    else if (
      onScreen &&
      !session.keepsValues &&
      draft.current &&
      !sameDraft(draft.current, app.values())
    )
      setStarts((n) => n + 1);
  }, [app, show, onScreen, session.keepsValues]);

  useEffect(() => {
    if (!ready) return;
    if (source.n === requested) setEdited(null);
    setRefresh(null);
    setStarted(false);
    setDrawn(false);
    setTrouble(null);
    const kept = tryEmpty.current ? [] : app.values();
    draft.current = new Map(kept);
    changes.current = pageValueChanges(kept);
    pending.current = {};
    const input = {
      ...{ source: toBase64(utf8Bytes(source.source)), title, version, fills: !inline },
      ...{
        app: {
          connected: session.state.connected,
          keepsValues: session.keepsValues,
          synced: valuesVersion > 0,
        },
        kept,
      },
    };
    run(`open(${JSON.stringify(input)})`);
    return () => {
      frame.current?.close();
      frame.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new name isn't a new start
  }, [ready, source, version, app, inline]);
  const { bottom } = useScreenInsets();
  const typing = useKeyboardState((keyboard) => keyboard.isVisible);
  const below = inline || typing ? 0 : bottom;
  const look = `${pageColours(theme)},${fontScale},${below}`;
  useEffect(() => {
    if (ready) run(`look(${look})`);
  }, [ready, look]);
  useEffect(() => {
    if (!ready || started || trouble !== null) return;
    const timer = setTimeout(() => setTrouble(W.notYet), SLOW_MS);
    return () => clearTimeout(timer);
  }, [ready, started, trouble, version]);
  const waiting = !connected && why === null;
  const notSaved = unsaved > 0 ? W.unsaved(unsaved, waiting) : null;
  const said = trouble ?? notSaved ?? why ?? (refresh ? PAGE_REFRESH.text : null);
  const details = review && !waiting ? reviewLines(source.collections, review) : [];
  useEffect(() => {
    if (show !== null && said !== null) AccessibilityInfo.announceForAccessibility(said);
  }, [said, show]);

  const keep = (pairs: PageValues, full = false) => {
    const kept = session.keepsValues ? pairs : changes.current?.(app.values(), pairs);
    if (!kept) return;
    draft.current = new Map(pairs);
    app.keep(kept);
    frame.current?.receive({ kept, full });
  };
  const page = useRef<ComponentRef<typeof View>>(null);
  const focus = useContext(AppFieldContext);
  const blur = useCallback(() => focus?.({ page, blur: true }), [focus]);
  useLayoutEffect(() => blur, [blur, version, trouble]);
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
    if (inline && data.field !== undefined) {
      if (data.field === null) return blur();
      if (!Array.isArray(data.field) || data.field.length !== 2) return;
      const [top, bottom] = data.field;
      if (
        Number.isFinite(top) &&
        Number.isFinite(bottom) &&
        top >= 0 &&
        top < bottom &&
        bottom <= 16000
      )
        focus?.({ page, top, bottom, tapped: data.tapped === true });
      return;
    }
    const kept = pageValuesOf(data.kept);
    // A message sent before Back can cross it on the way from WebKit.
    const beforeBack = typeof data.sent === "number" && data.sent < parkedAt.current;
    if (show === null && !beforeBack) {
      if (kept && draft.current && sameDraft(draft.current, kept)) return;
      if (kept || data.error === true || data.appWrite !== undefined) return onLost?.();
    }
    if (data.opened === true) {
      frame.current?.close();
      frame.current = session.open(
        (told) => run(`tell(${JSON.stringify(told)}, ${JSON.stringify(version)})`),
        (offer) => {
          setRefresh(() => offer);
          if (!offer) setValuesVersion((n) => n + 1);
        },
        tryEmpty.current ? null : draft.current ? [...draft.current] : undefined,
      );
    } else if (typeof data.editing === "boolean") frame.current?.receive({ editing: data.editing });
    else if (typeof data.edited === "boolean") {
      setEdited(data.edited ? source : null);
      frame.current?.receive({ edited: data.edited });
    } else if (data.appWrite !== undefined) frame.current?.receive({ appWrite: data.appWrite });
    else if (kept) {
      if (pending.current) pending.current.kept = kept;
      else keep(kept, data.full === true);
    } else if (data.started === true) {
      if (pending.current?.kept !== undefined) keep(pending.current.kept);
      pending.current = null;
      tryEmpty.current = false;
      setStarted(true);
      setTrouble(null);
    } else if (data.error === true) {
      // The draft may be why it never drew. Leave it intact for the next opening.
      if (pending.current) tryEmpty.current = true;
      setTrouble(W.stopped);
    } else if (typeof data.height === "number" && Number.isFinite(data.height)) {
      // The display measures a tree it has drawn. Only draft recovery waits for startup to finish.
      setDrawn(true);
      setHeight(Math.min(16000, Math.max(80, Math.ceil(data.height))));
    }
  };
  // iOS ends a page's process to have its memory back, most often with Clawtrate in the background:
  // the page starts again by itself, unless that is what ends it.
  const lost = () => {
    if (show === null) return onLost?.();
    const again = Date.now() - lostAt.current > SLOW_MS;
    lostAt.current = Date.now();
    setReady(false);
    setStarted(false);
    setDrawn(false);
    if (again) web.current?.reload();
    else setTrouble(W.stopped);
  };
  const visible = (started || (drawn && status === "ready")) && trouble === null;
  const tryAgain = () => {
    setTrouble(null);
    if (ready) setStarts(starts + 1);
    else web.current?.reload();
  };

  if (status === "closed")
    return (
      <Txt color="text-muted" style={{ padding: S["space-6"], textAlign: "center" }}>
        {W.closed}
      </Txt>
    );
  const foot =
    notSaved !== null ? (
      <ScrollView key={review?.id} testID="app-unsaved" style={{ maxHeight: 220, flexGrow: 0 }}>
        <Line
          text={notSaved}
          more={waiting ? W.savesWhenOnline : redact([...details, why].filter(Boolean).join("\n"))}
        >
          <Button
            small
            variant="quiet"
            label={W.discard}
            testID="app-unsaved-discard"
            onPress={() => session.discard(state)}
          />
          {connected && (status === "failed" || review?.canRetry) && (
            <Button
              small
              variant="primary"
              label={W.tryAgain}
              testID="app-unsaved-retry"
              onPress={() => session.retry(state)}
            />
          )}
        </Line>
      </ScrollView>
    ) : status === "failed" ? (
      <Line text={W.notRead}>
        <Button
          small
          label={W.tryAgain}
          testID="app-records-retry"
          onPress={() => session.retry(state)}
        />
      </Line>
    ) : why || refresh ? (
      <>
        {why && <Line text={why} />}
        {refresh && (
          <Line text={PAGE_REFRESH.text} more={PAGE_REFRESH.more}>
            <Button small label={PAGE_REFRESH.button} testID="app-refresh" onPress={refresh} />
          </Line>
        )}
      </>
    ) : connected ? null : (
      <Txt
        testID="app-not-connected"
        size={S["text-sm"]}
        color="text-muted"
        style={{ textAlign: "center", paddingVertical: S["space-2"] }}
      >
        {W.notConnected}
      </Txt>
    );
  const view = (
    <PageWebView
      ref={web}
      testID={webId}
      onMessage={message}
      onError={() => (show === null ? onLost?.() : setTrouble(W.stopped))}
      onContentProcessDidTerminate={lost}
      scrollEnabled={false}
    />
  );
  return (
    <>
      {show !== undefined && <View style={size ?? { flex: 1 }}>{view}</View>}
      <Display show={show}>
        {warning}
        {source.n !== latest.n && latest.n === requested && (
          <Line text={W.newDesign}>
            <Button
              small
              label={W.switchDesign}
              testID="app-switch-design"
              onPress={() =>
                Alert.alert(
                  W.switchQuestion,
                  W.switchWarning,
                  [
                    { text: W.keepEditing, style: "cancel" },
                    { text: W.switchDesign, style: "destructive", onPress: () => setEdited(null) },
                  ],
                  { userInterfaceStyle: theme.scheme },
                )
              }
            />
          </Line>
        )}
        <View style={inline ? undefined : { flex: 1 }}>
          {trouble !== null && (
            <Line text={trouble}>
              <Button small label={W.tryAgain} testID="app-page-retry" onPress={tryAgain} />
            </Line>
          )}
          {!visible && trouble === null && <Loading />}
          <View
            ref={page}
            onLayout={inline ? () => focus?.({ page, layout: true }) : undefined}
            testID="app-page"
            style={[
              inline
                ? { height: trouble === W.stopped ? 0 : height, overflow: "hidden" }
                : { flex: 1 },
              { opacity: visible ? 1 : 0 },
            ]}
          >
            {show === undefined
              ? view
              : ready && (
                  <PageSlot
                    page={webId}
                    style={{ flex: 1 }}
                    onLayout={({ nativeEvent }) => {
                      const { width, height } = nativeEvent.layout;
                      setSize({ width, height });
                    }}
                  />
                )}
          </View>
          {foot && (
            <View style={{ paddingBottom: below, backgroundColor: theme.c["bg-inset"] }}>
              {foot}
            </View>
          )}
        </View>
      </Display>
    </>
  );
}
