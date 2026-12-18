import { App, appearanceStore, BridgeProvider } from "@clawtrate/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { StartupTitleBar } from "../../../../packages/ui/src/TitleBar.tsx";
import { createDesktopBridge } from "./bridge-desktop.ts";
import { createWebBridge } from "./bridge-web.ts";
import { keepCaptionColor } from "./caption-color.ts";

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
    // The window opens on the chosen theme's background next time, and shows it while resizing.
    appearanceStore().onBackground((color) => api.setBackground(color));
    if (api.platform === "win32") {
      keepCaptionColor();
      // In full screen Windows draws no caption buttons, though it still says where they would be.
      api.onFullScreen((full) =>
        document.documentElement.toggleAttribute("data-full-screen", full),
      );
    }
  }
  const windowMenu = api?.platform === "win32" ? { open: api.windowMenu } : undefined;
  const title = windowMenu && <StartupTitleBar menu={windowMenu} />;
  if (title) root.render(<div className="app">{title}</div>);
  try {
    const bridge = api ? await createDesktopBridge(api) : await createWebBridge();
    root.render(
      <StrictMode>
        <BridgeProvider bridge={bridge}>
          <App
            info={bridge.info}
            onUnreadCount={api ? (count) => api.setBadge(count) : undefined}
            windowMenu={windowMenu}
          />
        </BridgeProvider>
      </StrictMode>,
    );
  } catch (error) {
    const failure = (
      <div className="panel" role="alert">
        <h2>Clawtrate could not start</h2>
        <p className="panel-lede">{error instanceof Error ? error.message : String(error)}</p>
      </div>
    );
    root.render(
      title ? (
        <div className="app">
          {title}
          <main className="connect">
            <div className="connect-card">{failure}</div>
          </main>
        </div>
      ) : (
        <main className="connect">{failure}</main>
      ),
    );
  }
}

void boot();
