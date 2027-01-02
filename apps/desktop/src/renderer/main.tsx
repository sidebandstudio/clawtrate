import {
  App,
  appearanceStore,
  askLastChatAhead,
  BridgeProvider,
  draftCopy,
  followCopied,
  followStorageWrites,
  followUnsent,
  leaveUndoKeyToMenu,
  runUndoOnOffer,
  SendAskOffered,
  undoJoins,
} from "@clawtrate/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DraftReturn, draftReturn } from "../../../../packages/ui/src/draft-return.ts";
import { StartupTitleBar } from "../../../../packages/ui/src/TitleBar.tsx";
import { drawsOwnTitleRow, OWN_TITLE_ROW } from "../title-row.ts";
import { createDesktopBridge } from "./bridge-desktop.ts";
import { createWebBridge } from "./bridge-web.ts";
import { keepCaptionColor } from "./caption-color.ts";
import { followComputerKeys } from "./computer-keys.ts";
import { dispatchMenuShortcut } from "./menu-shortcut.ts";

async function boot() {
  const root = createRoot(document.getElementById("root")!);
  const api = window.clawtrateHost;
  let copy: ReturnType<typeof draftCopy> | undefined;
  // Windows and Linux: the page's own title row, with the system's caption buttons over it.
  const ownRow = !!api && drawsOwnTitleRow(api.platform);
  document.documentElement.dataset.host = api ? "desktop" : "web";
  if (api) {
    document.documentElement.dataset.platform = api.platform;
    // A zoom changes the page's width in CSS px, so it always comes with a resize.
    const keepZoom = () =>
      document.documentElement.style.setProperty("--window-zoom", String(api.zoomFactor()));
    keepZoom();
    window.addEventListener("resize", keepZoom);
    api.onMenuShortcut(dispatchMenuShortcut);
    // Cmd/Ctrl+Z comes as Edit › Undo: the Undo on offer, or else the page's own text undo.
    leaveUndoKeyToMenu();
    api.onMenuUndo(() => {
      if (!runUndoOnOffer()) api.undoInPage();
    });
    // What is typed here is on the disk soon after, also when the app ends without a quit.
    copy = draftCopy(api);
    followStorageWrites(api.storageWritten, copy.changed);
    // A quit asks about what is unsent here, and an update that installs by itself waits for it.
    if (api.setUnsent) followUnsent(api.setUnsent);
    if (api.platform === "darwin")
      api.onDifferentiateColor((on) =>
        document.documentElement.toggleAttribute("data-differentiate-color", on),
      );
    if (ownRow) {
      document.documentElement.toggleAttribute(OWN_TITLE_ROW, true);
      keepCaptionColor();
      followComputerKeys(api.computerKeys);
      // In full screen no caption buttons are drawn, though Windows still says where they would be.
      api.onFullScreen((full) =>
        document.documentElement.toggleAttribute("data-full-screen", full),
      );
    }
  }
  const windowMenu = api && ownRow ? { open: api.windowMenu } : undefined;
  const title = windowMenu && <StartupTitleBar />;
  if (title) root.render(<div className="app">{title}</div>);
  try {
    // Asked for together. Only what follows reads a draft or a theme, once both are here.
    const [bridge] = await Promise.all([
      api ? createDesktopBridge(api, window) : createWebBridge(),
      copy ? copy.start() : undoJoins(),
    ]);
    // Before the page hears of the chats, and so before it reads a draft of one.
    followCopied(bridge);
    askLastChatAhead(bridge);
    // The host can receive the theme's background once it has answered hello.
    if (api) appearanceStore().onBackground((color) => api.setBackground(color));
    const onUnreadCount = api
      ? (count: number) => api.setBadge(count)
      : import.meta.env.MODE === "engine-test"
        ? (window as Window & { clawtrateTestBadge?: (count: number) => void }).clawtrateTestBadge
        : undefined;
    const page = (
      <App
        onRestartWarning={api?.onRestartWarning}
        info={bridge.info}
        onUnreadCount={onUnreadCount}
        windowMenu={windowMenu}
      />
    );
    const app =
      bridge.info.draftReturn && api?.draftPlace ? (
        <DraftReturn.Provider value={draftReturn(api.draftPlace)}>{page}</DraftReturn.Provider>
      ) : (
        page
      );
    // An end-to-end check that opens its page with `clawtrateTestSendAsk` true gets the choice of
    // whether a bot may ask to send email. Only that build reads it: every other keeps its own.
    const sendAsk =
      import.meta.env.MODE === "engine-test" &&
      (window as Window & { clawtrateTestSendAsk?: boolean }).clawtrateTestSendAsk === true;
    root.render(
      <StrictMode>
        <BridgeProvider bridge={bridge}>
          {sendAsk ? <SendAskOffered value={true}>{app}</SendAskOffered> : app}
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
