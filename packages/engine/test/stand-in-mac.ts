import type { ComputerHost } from "../src/computer.ts";
import { macComputer } from "../src/mac/host.ts";
import type { Driver } from "../src/mac/driver.ts";

/**
 * A Mac in memory, with Clawtrate on the left half of its screen and TextEdit on the right. The
 * keyboard starts in Clawtrate. It moves as on a real Mac: a moment after a shortcut, and back to
 * Clawtrate for a moment while Spotlight opens an app.
 */
export function standInMac(png: string, pressed: () => void = () => {}) {
  const mac: {
    focus: string;
    check: "ready" | "locked" | "accessibility" | "dialog";
    /** Runs as each text reaches the driver, with how many have. A throw is the driver failing. */
    typing?: (count: number) => void;
  } = { focus: "Clawtrate", check: "ready" };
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
          if (args.key === "space" && String(args.modifiers) === "cmd") {
            search = "";
            setTimeout(() => (mac.focus = "Spotlight"), 300);
          } else key(String(args.key));
          break;
        case "type_text":
          mac.typing?.(++texts);
          key(String(args.text));
          break;
        default: {
          const app = Number(args.x ?? args.from_x) < 80 ? "Clawtrate" : "TextEdit";
          landed.push([app, name]);
          if (app === "Clawtrate") pressed();
          else mac.focus = app;
        }
      }
      return { details: { effect: "unverifiable" } };
    },
  });
  const session = (viewer: boolean) =>
    macComputer(
      async () => mac.check,
      async (where) => (where === "keyboard" ? mac.focus !== "Clawtrate" : where.x >= 80),
      start,
      undefined,
      viewer,
    );
  const host: ComputerHost = {
    ...session(false),
    controller: () => session(true),
    preview: async () => ({ status: "frame", jpeg: "screen" }),
  };
  return { mac, landed, host };
}
