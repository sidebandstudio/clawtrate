// The app on Linux calls its computer "this computer", the name of its own row in Settings ›
// Computers, as the engine does: on the first screen, in New bot's line where this computer may not
// make bots, in Settings › Notifications, and where nobody can say yes to a code for this
// computer's own address. Where to get a code leads to Settings › Computers. On a Mac and on Windows the
// words stay "this Mac" and "this PC".
import {
  initialState,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { engineWaitLine } from "../src/bots/words.ts";
import { ConnectScreen } from "../src/ConnectScreen.tsx";
import { atStart } from "../src/format.ts";
import { systemName } from "../src/help-prompt.ts";
import {
  NOTIFICATIONS_DEVICE_LABELS,
  notificationsDeviceHeading,
  notificationsDeviceLabel,
  notificationsOffLine,
  onDevice,
} from "../src/notify.ts";
import { connectProblem } from "../src/OtherComputer.tsx";
import { machinesOf } from "../src/setup/MachinesSection.tsx";
import { whereToMakeCode } from "../src/setup/machine-words.ts";

/** Each system's browser, as its user agent starts. */
const AGENTS = {
  linux: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko)",
  darwin: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)",
  win32: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)",
} as const;
type Platform = keyof typeof AGENTS;
const PLATFORMS = Object.keys(AGENTS) as Platform[];

/** This computer's row in Settings › Computers on `platform`, before its engine has named it. */
const row = (platform: Platform) =>
  atStart(machinesOf(initialState.connection, [], platform)[0]!.name);

afterEach(() => void vi.unstubAllGlobals());

/**
 * The first screen's line while this computer's engine starts, in a browser that says `agent`, on
 * a host that says `platform` (the desktop app) or none (the web preview).
 */
function starting(agent: string, platform?: Platform, said: Partial<ConnectionState> = {}) {
  vi.stubGlobal("navigator", { userAgent: agent });
  const connection: ConnectionState = {
    ...initialState.connection,
    status: "connecting",
    ...said,
  };
  const info: HostInfo = {
    kind: platform === undefined ? "web" : "desktop",
    version: "1.0.0",
    engine: true,
    ...(platform && { setup: { platform } }),
  };
  const bridge = {
    info,
    getState: () => ({ ...initialState, connection }),
    subscribe: () => () => {},
    send: async () => {},
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ConnectScreen, { connection }),
    }),
  );
  return /<h2 role="status">([^<]*)<\/h2>/.exec(html)?.[1];
}

describe("the first screen, while this computer's engine starts", () => {
  it("#6985: the Linux app says Starting Clawtrate on this computer, as its row in Settings › Computers is named", () => {
    expect(row("linux")).toBe("This computer");
    for (const agent of Object.values(AGENTS))
      expect(starting(agent, "linux")).toBe("Starting Clawtrate on this computer…");
  });

  it("#6985: the Mac and Windows apps say this Mac and this PC by the host's system, whatever the browser says", () => {
    for (const agent of Object.values(AGENTS)) {
      expect(starting(agent, "darwin")).toBe("Starting Clawtrate on this Mac…");
      expect(starting(agent, "win32")).toBe("Starting Clawtrate on this PC…");
    }
  });

  it("#6985: in a browser, whose host says no system, it goes by the user agent: Linux's is this computer", () => {
    expect(starting(AGENTS.linux)).toBe("Starting Clawtrate on this computer…");
    expect(starting(AGENTS.darwin)).toBe("Starting Clawtrate on this Mac…");
    expect(starting(AGENTS.win32)).toBe("Starting Clawtrate on this PC…");
    // A system it can't tell is this computer too, as everywhere else in the app.
    expect(starting("Node.js/26")).toBe("Starting Clawtrate on this computer…");
  });

  it("#6985: once the engine has named this computer, Linux's is this computer as well", () => {
    const named = { linux: "this computer", darwin: "this Mac", win32: "this PC" } as const;
    for (const platform of PLATFORMS)
      expect(starting(AGENTS[platform], platform, { computer: named[platform] })).toBe(
        `Starting Clawtrate on ${named[platform]}…`,
      );
    // Another computer in use: this one, as the app said it before it went there.
    const other = { name: "studio", host: "studio.example.net", current: true };
    expect(
      starting(AGENTS.linux, "linux", {
        computer: "studio",
        otherComputer: { ...other, here: "this computer" },
      }),
    ).toBe("Starting Clawtrate on this computer…");
  });
});

describe("where to get a setup code", () => {
  const settings =
    "On that computer, open Clawtrate, choose that computer in Settings › Computers and click Make a code. For a team, an Owner can do this.";

  it("#6985: from a Linux computer, leads to Settings › Computers and Make a code, which every system has", () => {
    expect(whereToMakeCode("this computer")).toBe(settings);
    expect(whereToMakeCode("this computer")).not.toMatch(/tray|menu bar|Connect a device/);
    // Where a turned-down code sends the person for a new one, too.
    const used = { kind: "not-let-in", ended: "declined" } as const;
    expect(connectProblem(used, "this computer").reason).toBe(`That code is used up. ${settings}`);
  });

  it("#6985: from a Mac or a PC, the menu bar and the tray stay", () => {
    expect(whereToMakeCode("this Mac")).toBe(
      "On that computer, click Clawtrate in the menu bar, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
    );
    expect(whereToMakeCode("this PC")).toBe(
      "On that computer, click Clawtrate in the tray, then Connect a device. For a team, an Owner can choose that computer in Settings › Computers and click Make a code.",
    );
  });
});

describe("New bot, where this computer may not make bots", () => {
  const line = (platform: string | null) =>
    engineWaitLine("no-manage", "studio", platform).split(" can't make bots on studio.")[0];

  it("#6985: on Linux it says This computer can't make bots there, as Settings › Computers names it", () => {
    for (const nav of [{ platform: "Linux x86_64" }, { userAgentData: { platform: "Linux" } }])
      expect(line(systemName(nav))).toBe(row("linux"));
    expect(engineWaitLine("no-manage", "studio", "Linux")).toBe(
      "This computer can't make bots on studio. To change that, add it again there with a new setup code.",
    );
  });

  it("#6985: a Mac and a PC keep their names, and a phone or a system it can't tell is a device", () => {
    expect(line(systemName({ platform: "MacIntel" }))).toBe("This Mac");
    expect(line(systemName({ platform: "Win32" }))).toBe("This PC");
    expect(line(systemName({ platform: "iPhone" }))).toBe("This device");
    expect(line(systemName({ userAgentData: { platform: "Android" } }))).toBe("This device");
    // Firefox on Android names only Linux as its platform; its user agent says Android.
    const firefox = "Mozilla/5.0 (Android 14; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0";
    expect(systemName({ platform: "Linux aarch64", userAgent: firefox })).toBe("Android");
    expect(line(systemName({ platform: "Linux aarch64", userAgent: firefox }))).toBe("This device");
    expect(line(null)).toBe("This device");
  });
});

describe("Settings › Notifications", () => {
  it("#6985: on Linux it names this computer's switch as Settings › Computers names its row", () => {
    // The desktop host passes every system but macOS and Windows as `other`.
    expect(notificationsDeviceHeading("other")).toBe(row("linux"));
    expect(notificationsDeviceLabel("other")).toBe("Notifications on this computer");
    expect(notificationsOffLine("other")).toBe("Notifications are off on this computer.");
    expect(onDevice("other")).toBe("on this computer");
    // Settings' search finds the switch by its name there too.
    expect(NOTIFICATIONS_DEVICE_LABELS).toContain("Notifications on this computer");
  });

  it("#6985: on a Mac and on Windows its switch keeps the names This Mac and This PC", () => {
    expect(notificationsDeviceHeading("darwin")).toBe(row("darwin"));
    expect(notificationsDeviceHeading("win32")).toBe(row("win32"));
    expect(NOTIFICATIONS_DEVICE_LABELS).toEqual([
      "Notifications on this Mac",
      "Notifications on this PC",
      "Notifications on this computer",
    ]);
  });
});

describe("a code for this computer's own address that nobody can say yes to", () => {
  const nobody = { kind: "not-let-in", ended: "nobody" } as const;
  const said = (here: string) =>
    `It needs a yes on another device, and there isn't one. An administrator of ${here} can make your account an administrator too. Then press Connect again. Your account can be changed back afterwards.`;

  const yesOnly = "It needs a yes on another device, and there isn't one.";

  it("#6985: on a Mac, says an administrator of this Mac can make the account an administrator too", () => {
    expect(connectProblem(nobody, "this Mac", undefined, null, "127.0.0.1:4790", "darwin")).toEqual(
      {
        line: "This app can't be let back in yet.",
        reason: said("this Mac"),
      },
    );
  });

  it("#6985: on Linux, Windows or a system it doesn't know, says only that it needs a yes on another device", () => {
    for (const [here, platform] of [
      ["this computer", "linux"],
      ["this PC", "win32"],
      ["this computer", undefined],
    ] as const)
      expect(connectProblem(nobody, here, undefined, null, "127.0.0.1:4790", platform)).toEqual({
        line: "This app can't be let back in yet.",
        reason: yesOnly,
      });
  });

  it("#6985: This Mac's own background engine is always this Mac, whatever the app calls this computer", () => {
    const own = { homeId: "background", name: "Studio", listed: "Studio", thisMac: true } as const;
    for (const here of ["this computer", "Studio"])
      expect(connectProblem(nobody, here, own).reason).toBe(said("this Mac"));
  });
});
