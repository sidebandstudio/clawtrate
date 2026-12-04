import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import WebView, { type WebViewMessageEvent } from "react-native-webview";
import html from "../../build/desktop-view.js";
import { useRuntime } from "../runtime.ts";

const source = { html };
const origins = ["*"];

export type DesktopKeys = { key: (keysym: number) => void };

export default function DesktopPicture({
  n,
  watching,
  control,
  onFrame,
  onEnd,
  keys,
}: {
  n: number;
  watching: boolean;
  control: boolean;
  onFrame: (n: number) => void;
  onEnd: () => void;
  keys: Ref<DesktopKeys>;
}) {
  const { send } = useRuntime();
  const web = useRef<WebView>(null);
  const current = useRef(0);
  const reading = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const inject = useCallback((expression: string) => {
    web.current?.injectJavaScript(`window.desktop?.${expression}; true;`);
  }, []);

  useLayoutEffect(() => {
    if (!ready) return;
    current.current = n;
    inject(`start(${n})`);
    return () => {
      current.current = 0;
    };
  }, [inject, n, ready]);

  useLayoutEffect(() => {
    if (ready) inject(`mode(${watching},${control})`);
  }, [control, inject, n, ready, watching]);

  useEffect(() => {
    if (ready) return;
    const timeout = setTimeout(onEnd, 15_000);
    return () => clearTimeout(timeout);
  }, [onEnd, ready]);

  useImperativeHandle(keys, () => ({ key: (keysym) => inject(`key(${keysym})`) }), [inject]);

  const message = async ({ nativeEvent }: WebViewMessageEvent) => {
    let received: { type?: string; n?: number; data?: string };
    try {
      received = JSON.parse(nativeEvent.data);
    } catch {
      return;
    }
    if (received?.type === "ready") {
      setReady(true);
      return;
    }
    if (received?.n !== n || current.current !== n) return;
    if (received.type === "write" && typeof received.data === "string") {
      await send({ type: "desktopWrite", n, data: received.data }).catch(() => {});
    } else if (received.type === "read" && reading.current !== n) {
      // One chunk at a time. The page asks for another only after consuming this one.
      reading.current = n;
      try {
        let read;
        do {
          read = await send({ type: "desktopRead", n });
          if (current.current !== n) return;
        } while (read === null);
        if ("end" in read) onEnd();
        else inject(`receive(${n},${JSON.stringify(read.data)})`);
      } catch {
        if (current.current === n) onEnd();
      } finally {
        if (reading.current === n) reading.current = null;
      }
    } else if (received.type === "frame") {
      onFrame(n);
    } else if (received.type === "ended") {
      onEnd();
    }
  };

  return (
    <WebView
      ref={web}
      source={source}
      originWhitelist={origins}
      onShouldStartLoadWithRequest={({ url }) => url === "about:blank"}
      onMessage={(event) => void message(event)}
      onError={onEnd}
      onContentProcessDidTerminate={onEnd}
      incognito
      allowsLinkPreview={false}
      scrollEnabled={false}
      bounces={false}
      dataDetectorTypes="none"
      containerStyle={{ backgroundColor: "transparent" }}
      style={{ backgroundColor: "transparent" }}
    />
  );
}
