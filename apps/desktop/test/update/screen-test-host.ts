import { DesktopUpdateService, type UpdateServiceOptions } from "../../src/main/update/service.ts";

import type { UpdateInstallRefusal } from "@clawtrate/core";
import type { UpdateInstaller } from "../../src/main/update/install.ts";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { timePhase } from "./screen-test-phases.ts";
import { timeStep } from "./screen-test-steps.ts";

export async function startDesktopUpdates(
  options: Omit<UpdateServiceOptions, "feeds" | "releaseDate" | "loopbackHttpForTests">,
) {
  const port = Number(process.env.UPDATE_SCREEN_TEST_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Missing test feed port");
  const origin = "http://127.0.0.1:" + port;
  const profile = dirname(options.downloadDir);
  const mode = process.env.UPDATE_SCREEN_TEST_INSTALLER;
  const refusal = join(profile, "inspect-refusal");
  // A Linux build as the release makes it (#6985), where a test asks with this file: it reads its
  // own Beta feed alone, signed by the public key the file holds, and installs nothing.
  const linuxKey = join(profile, "linux-feed-key");
  const linux = existsSync(linuxKey) ? readFileSync(linuxKey, "utf8") : null;
  const installer: UpdateInstaller = {
    unavailable: linux ? "linux-package" : mode === "unsigned" ? "build-not-signed" : null,
    ...(mode === "mac" || mode === "mac-unconfirmed" ? { completesOnQuit: true } : {}),
    // Timed, since a refusal comes from here after the read-backs and the watch (#577).
    inspect: () =>
      timeStep(
        profile,
        "inspect",
        async () => {
          while (existsSync(join(profile, "hold-inspect"))) await pause(20);
          return existsSync(refusal)
            ? (readFileSync(refusal, "utf8") as UpdateInstallRefusal)
            : null;
        },
        (reason) => reason ?? "installable",
      ),
    async launch(_file, _signal, handed, submitted) {
      while (existsSync(join(profile, "hold-launch"))) await pause(20);
      if (mode === "manual") return "installer-failed";
      submitted?.();
      if (mode === "mac-unconfirmed") return "installer-failed";
      await handed();
      return null;
    },
  };
  const service = await DesktopUpdateService.start({
    ...options,
    installer,
    quitAfterLaunch: () => {
      throw Error("Unexpected quit in screen test");
    },
    changed(snapshot) {
      if (!existsSync(join(dirname(options.downloadDir), "hold-events"))) options.changed(snapshot);
    },
    store: {
      get: (key) => options.store.get(key),
      // As released: the next start knows whether the app had quit for the update.
      ...(options.store.markQuit && { markQuit: options.store.markQuit }),
      ...(options.store.readQuit && { readQuit: options.store.readQuit }),
      async set(key, value) {
        if (key === "selectedTrack") {
          const profile = dirname(options.downloadDir);
          while (existsSync(join(profile, "hold-choice"))) await pause(20);
          if (existsSync(join(profile, "refuse-choice")))
            throw new Error("Fixture refused the preference write");
        }
        // The fixture's hold and refusal above are not preference writes.
        const save = () => options.store.set(key, value);
        if (options.platform !== "win32") return save();
        const phase =
          key === "selectedTrack"
            ? "save-track"
            : key === "attempt"
              ? "save-attempt"
              : "save-preference";
        await timePhase(profile, phase, save);
      },
    },
    packaged: true,
    // A beta build has only the Beta feed; a test asks for that with this file.
    feeds: linux
      ? { stable: null, nightly: origin + "/linux/feed.json" }
      : {
          stable: existsSync(join(profile, "beta-feed-only")) ? null : origin + "/stable",
          nightly: origin + "/nightly",
        },
    ...(linux && { signedFeedKeys: [linux] }),
    releaseDate: null,
    loopbackHttpForTests: { port },
  });
  // The checks the app makes by itself run only where a test asks with this file, so every
  // other test sees only the checks it presses.
  const checkHourly = service.checkHourly.bind(service);
  service.checkHourly = () => {
    if (existsSync(join(profile, "quiet-checks"))) checkHourly();
  };
  const restart = service.restart.bind(service);
  service.restart = (id, question) => {
    appendFileSync(join(profile, "restart-calls"), JSON.stringify(id) + "\n");
    // Its question can open a native dialog nobody answers here, so a test asks for it with this file.
    return restart(id, existsSync(join(profile, "asks-first")) ? question : undefined);
  };
  // CDP reaches the page alone. In this test build, let the blank page signal when to press
  // the real menu item, and record the native question instead of leaving a dialog on the Mac.
  if (process.platform === "darwin" && existsSync(join(profile, "test-update-menu"))) {
    const { BrowserWindow, Menu, dialog } = await import("electron");
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.on("page-title-updated", (_event, title) => {
        if (title !== "Check from blank window") return;
        const item = Menu.getApplicationMenu()?.items[0]?.submenu?.items.find(
          (entry) => entry.label === "Check for Updates…",
        );
        if (!item) throw Error("Missing update menu item");
        const show = dialog.showMessageBox;
        dialog.showMessageBox = async (...args: unknown[]) => {
          dialog.showMessageBox = show;
          appendFileSync(join(profile, "update-dialog"), JSON.stringify(args.at(-1)));
          return { response: 1, checkboxChecked: false };
        };
        (item.click as () => void)();
      });
    }
  }
  return service;
}
