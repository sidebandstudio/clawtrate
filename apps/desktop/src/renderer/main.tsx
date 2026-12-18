import {
  App,
  appearanceStore,
  BridgeProvider,
  leaveUndoKeyToMenu,
  runUndoOnOffer,
} from "@clawtrate/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createDesktopBridge } from "./bridge-desktop.ts";
import { createWebBridge } from "./bridge-web.ts";

async function boot() {
  const root = createRoot(document.getElementById("root")!);
  const api = window.clawtrateHost;
  document.documentElement.dataset.host = api ? "desktop" : "web";
  if (api) {
    document.documentElement.dataset.platform = api.platform;
    // A zoom changes the page's width in CSS px, so it always comes with a resize.
    const keepZoom = () =>
      document.documentElement.style.setProperty("--window-zoom", String(api.zoomFactor()));
    keepZoom();
    window.addEventListener("resize", keepZoom);
    api.onMenuShortcut((shortcut) => {
      window.dispatchEvent(new KeyboardEvent("keydown", { ...shortcut, cancelable: true }));
    });
    // Cmd/Ctrl+Z comes as Edit › Undo: the Undo on offer, or else the page's own text undo.
    leaveUndoKeyToMenu();
    api.onMenuUndo(() => {
      if (!runUndoOnOffer()) api.undoInPage();
    });
    // The window opens on the chosen theme's background next time, and shows it while resizing.
    appearanceStore().onBackground((color) => api.setBackground(color));
  }
  try {
    const bridge = api ? await createDesktopBridge(api) : await createWebBridge();
    root.render(
      <StrictMode>
        <BridgeProvider bridge={bridge}>
          <App
            info={bridge.info}
            onUnreadCount={api ? (count) => api.setBadge(count) : undefined}
          />
        </BridgeProvider>
      </StrictMode>,
    );
  } catch (error) {
    root.render(
      <main className="connect">
        <div className="panel" role="alert">
          <h2>Clawtrate could not start</h2>
          <p className="panel-lede">{error instanceof Error ? error.message : String(error)}</p>
        </div>
      </main>,
    );
  }
}

void boot();
