import { macTime, type ComputerHost } from "../src/computer.ts";
import { macComputer } from "../src/mac/host.ts";
import type { Driver } from "../src/mac/driver.ts";
import { macMenuTracking, type InputUse } from "../src/mac/person.ts";

/**
 * A Mac in memory, with Clawtrate on the left half of its screen and TextEdit on the right. The
 * keyboard starts in Clawtrate. It moves as on a real Mac: a moment after a shortcut, and back to
 * Clawtrate for a moment while Spotlight opens an app.
 */
export function standInMac(
  png: string,
  pressed: () => void = () => {},
  waits: () => boolean = () => true,
) {
  const mac: {
    focus: string;
    check: "ready" | "locked" | "accessibility" | "dialog";
    /**
     * Runs as each text reaches the driver, with how many have. A throw is the driver failing. The
     * driver takes as long over the text as a promise it gives back.
     */
    typing?: (count: number) => unknown;
    clicking?: () => void;
    /** Runs as each check of the Mac does, as between two pieces of a text. It can take time too. */
    checking?: () => unknown;
    /** The helper doesn't say how much the keyboard and mouse were used. */
    silent?: true;
    /** Open screen sharing sessions. Undefined where the helper can't tell. */
    sessions?: number | undefined;
  } = { focus: "Clawtrate", check: "ready" };
  // What macOS counts, as measured with the real driver: its own input counts as a person's does.
  const counts = { key: 0, left: 0, right: 0, other: 0, scroll: 0, move: 0 };
  let usedAt = 0;
  /** One key, press or scroll of the person's, or with nothing named a pointer move. */
  function use(kind: keyof typeof counts = "move", times = 1) {
    counts[kind] += times;
    usedAt = macTime();
  }
  const read = async (): Promise<InputUse | undefined> =>
    mac.silent ? undefined : { ...counts, idle: macTime() - usedAt, sessions: mac.sessions };
  let texts = 0;
  /** Every input that landed somewhere, with the app that got it. */
  const landed: [app: string, input: unknown][] = [];
  let search = "";
  function key(value: string) {
    landed.push([mac.focus, value]);
    if (mac.focus === "Clawtrate") return pressed();
    if (mac.focus !== "Spotlight") return;
    if (value !== "enter" && value !== "\n") {
      search += value;
      return;
    }
    mac.focus = "Clawtrate";
    const app = search;
    setTimeout(() => (mac.focus = app), 300);
  }
  const start = async (): Promise<Driver> => ({
    close() {},
    async call(name, args) {
      switch (name) {
        case "get_desktop_state":
          return {
            details: {
              screenshot_width: 160,
              screenshot_height: 90,
              screen_width: 160,
              screen_height: 90,
              scale_factor: 1,
            },
            png,
          };
        case "get_screen_size":
          return { details: { width: 160, height: 90, scale_factor: 1 } };
        case "press_key":
          use("key");
          if (args.key === "space" && String(args.modifiers) === "cmd") {
            search = "";
            setTimeout(() => (mac.focus = "Spotlight"), 300);
          } else key(String(args.key));
          break;
        case "type_text": {
          use("key", [...String(args.text)].length);
          const takes = mac.typing?.(++texts);
          key(String(args.text));
          if (takes instanceof Promise) await takes;
          break;
        }
        default: {
          if (name === "click") mac.clicking?.();
          const app = Number(args.x ?? args.from_x) < 80 ? "Clawtrate" : "TextEdit";
          landed.push([app, name]);
          // Each of these moves the pointer there first.
          use("move", 2);
          if (name === "click") use(args.button === "right" ? "right" : "left", Number(args.count));
          else if (name === "scroll") use("scroll", Number(args.amount));
          else use(name === "drag" ? "left" : undefined);
          if (app === "Clawtrate") pressed();
          else mac.focus = app;
        }
      }
      return { details: { effect: "unverifiable" } };
    },
  });
  const menu = macMenuTracking();
  const session = (viewer: boolean) =>
    macComputer(
      async () => {
        const takes = mac.checking?.();
        if (takes instanceof Promise) await takes;
        return mac.check;
      },
      async (where) => (where === "keyboard" ? mac.focus !== "Clawtrate" : where.x >= 80),
      start,
      undefined,
      viewer,
      undefined,
      viewer ? undefined : async () => (waits() ? read() : undefined),
      viewer ? undefined : menu,
    );
  const host: ComputerHost = {
    ...session(false),
    controller: () => session(true),
    preview: async () => ({ status: "frame", jpeg: "screen" }),
  };
  return { mac, landed, host, use, menu };
}
