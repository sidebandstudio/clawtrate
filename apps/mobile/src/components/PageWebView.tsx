// The WebView a bot's page runs in, in a chat (`InteractivePage.tsx`) and as an app
// (`AppFrame.tsx`): the engine's page runtime inside a document of fixed bytes
// (`scripts/page-host.mts`). It goes nowhere and keeps nothing.

import pageHost from "clawtrate-page-host";
import { requireNativeView } from "expo";
import type { ViewProps } from "react-native";
import type { Ref } from "react";
import WebView, { type WebViewNavigation, type WebViewProps } from "react-native-webview";
import type { useTheme } from "../theme/index.ts";

/** Borrows a mounted WebView by its testID (ClawtratePageSlot.swift). */
export const PageSlot = requireNativeView<ViewProps & { page: string }>("ClawtratePageSlot");

const source = { html: pageHost };
// Every address reaches the handler below, which refuses all but the two documents the page
// itself is. An address outside `originWhitelist` would be handed to the system to open instead.
const origins = ["*"];
/** The host document, and the frame inside it. Nothing else loads, in either. */
export const refuseNavigation = ({ url }: WebViewNavigation) =>
  url === "about:blank" || url === "about:srcdoc";

/** The colours a page is given, as the host's `look` takes them. */
export const pageColours = ({ c, scheme }: ReturnType<typeof useTheme>) =>
  `${scheme === "dark"},${JSON.stringify({
    "--background": c.bg,
    "--foreground": c.text,
    "--muted-foreground": c["text-muted"],
    "--primary": c.accent,
  })}`;

export function PageWebView(
  props: Pick<
    WebViewProps,
    "testID" | "onMessage" | "onError" | "onContentProcessDidTerminate" | "scrollEnabled"
  > & { ref: Ref<WebView> },
) {
  return (
    <WebView
      {...props}
      source={source}
      originWhitelist={origins}
      onShouldStartLoadWithRequest={refuseNavigation}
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
      bounces={false}
      containerStyle={{ backgroundColor: "transparent" }}
      style={{ backgroundColor: "transparent" }}
    />
  );
}
