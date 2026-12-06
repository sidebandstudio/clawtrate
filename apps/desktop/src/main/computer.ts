// This Mac for the bot, in the desktop app (packages/core/src/this-mac.ts decides the rest): the
// helper packaging signs into Contents/Helpers, the app's own processes, macOS's Accessibility
// check and prompt, System Settings' place for a permission, and the pill that says a bot is using
// this computer, with Stop.
//
// The pill is one of this app's windows: every window here is owned by the main process, whose pid
// is in `ownPids`, so the helper leaves it out of every screenshot and refuses any input that would
// land on it. Its page is a fixed one with no script and no preload; its one link is caught here.

import type { ThisMacHost } from "@clawtrate/core";
import { helperHands, type HelperHands } from "@clawtrate/core/node";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** The parts of Electron this uses, so tests give doubles. */
export type ComputerElectron = {
  platform: string;
  packaged: boolean;
  resourcesPath: string;
  mainPid: number;
  appPids(): number[];
  isTrustedAccessibilityClient(prompt: boolean): boolean;
  openExternal(url: string): void;
  /** `shown` is true once the pill is on the screen, false if it closed first. */
  makePill(html: string, onStop: () => void): { close(): void; shown: Promise<boolean> };
};

/** packaging/config.ts `COMPUTER_HELPER`, built and signed with the app. */
export const COMPUTER_HELPER_NAME = "ClawtrateComputer";

/** System Settings at a permission's place: the person grants it there; nothing is granted here. */
export const SETTINGS_PANES = {
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
} as const;

/**
 * The pill's window: small, on top, and never key. A panel that can't take focus, so a press on
 * it never moves focus from what the person is doing; frameless and see-through around its page.
 */
export const PILL_WINDOW = {
  width: 300,
  height: 40,
  type: "panel",
  focusable: false,
  // It never becomes key, so every click on it is a first click: without this, macOS would spend
  // that click on the window and Stop would never be pressed.
  acceptFirstMouse: true,
  frame: false,
  transparent: true,
  resizable: false,
  minimizable: false,
  maximizable: false,
  fullscreenable: false,
  skipTaskbar: true,
  show: false,
  webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
} as const;

/** How the pill leaves: its window fades from the host, in these steps of 35 ms; its page runs nothing. */
export const PILL_FADE = [0.75, 0.5, 0.25, 0];

/** The link the pill's Stop is: never a page, only caught. */
export const PILL_STOP = "clawtrate-pill:stop";

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/** The pill's page: the bot's name, that it is using this computer, and Stop. Dark first. */
export function pillHtml(bot: string | null): string {
  const who = bot ? escape(bot) : "A bot";
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${who} is using this computer</title>
<style>
:root{color-scheme:dark;--ground:#1c1d1f;--line:#34363a;--text:#ececed;--quiet:#a3a6ab;--stop:#e5484d}
@media (prefers-color-scheme:light){:root{color-scheme:light;--ground:#fbfbfb;--line:#dcdde0;--text:#1b1c1e;--quiet:#5d6066;--stop:#cd2b31}}
html,body{margin:0;height:100%;background:transparent;font:500 13px/1 -apple-system,BlinkMacSystemFont,sans-serif;-webkit-user-select:none;overflow:hidden}
main{box-sizing:border-box;height:100%;display:flex;align-items:center;gap:10px;padding:0 6px 0 14px;background:var(--ground);border:1px solid var(--line);border-radius:999px;color:var(--text);
animation:in 180ms cubic-bezier(.2,.8,.2,1) both;-webkit-app-region:drag}
.dot{width:7px;height:7px;border-radius:50%;background:var(--stop)}
p{margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1}
span{color:var(--quiet);font-weight:400}
a{-webkit-app-region:no-drag;text-decoration:none;color:#fff;background:var(--stop);border-radius:999px;padding:7px 12px}
a:focus-visible{outline:2px solid var(--text);outline-offset:2px}
@keyframes in{from{opacity:0;transform:translateY(-6px)}}
@media (prefers-reduced-motion:reduce){main{animation-duration:1ms}}
</style></head><body><main role="status"><i class="dot" aria-hidden="true"></i>
<p>${who} <span>is using this computer</span></p><a href="${PILL_STOP}">Stop</a></main></body></html>`;
}

/** This Mac's host: null where the app can't be the bot's computer (not a Mac). */
export function computerHost(
  electron: ComputerElectron,
  stop: () => void,
): Omit<ThisMacHost, "signer" | "version"> | null {
  if (electron.platform !== "darwin") return null;
  let hands: HelperHands | null = null;
  let pill: { close(): void; shown: Promise<boolean> } | null = null;
  let shownFor: string | null | undefined;
  return {
    // A development build has no helper in its bundle, and the helper serves only the signed app.
    hands: () => {
      if (!electron.packaged || !electron.resourcesPath) return null;
      const helper = join(electron.resourcesPath, "..", "Helpers", COMPUTER_HELPER_NAME);
      if (!existsSync(helper)) return null;
      hands ??= helperHands(helper);
      return hands;
    },
    ownPids: () => [...new Set([electron.mainPid, ...electron.appPids()])],
    accessibility: (prompt) => electron.isTrustedAccessibilityClient(prompt),
    openSettings: (which) => electron.openExternal(SETTINGS_PANES[which]),
    onUse: (use) => {
      if (!use) {
        pill?.close();
        pill = null;
        shownFor = undefined;
        return;
      }
      if (pill && shownFor === use.bot) return;
      pill?.close();
      shownFor = use.bot;
      pill = electron.makePill(pillHtml(use.bot), stop);
      return pill.shown;
    },
  };
}
