import { macTime, type ComputerHost } from "../src/computer.ts";
import { macComputer } from "../src/mac/host.ts";
import { NotInFront, type Driver } from "../src/mac/driver.ts";
import { frontWindows, type keyboardOf } from "../src/mac/own-window.ts";
import type { InputUse } from "../src/mac/person.ts";

/**
 * A Mac in memory, with Clawtrate on the left half of its screen and TextEdit on the right. The
 * keyboard starts in Clawtrate. It moves as on a real Mac: a moment after a shortcut, and back to
 * Clawtrate for a moment while Spotlight opens an app.
 */
export function standInMac(
  png: string,
  pressed: () => void = () => {},
  keyboard?: ReturnType<typeof keyboardOf>,
) {
  const mac: {
    focus: string;
    display?: number;
    closed?: () => void;
    check: "ready" | "locked" | "accessibility" | "dialog";
    /**
     * Runs as each text reaches the driver, with how many have. A throw is the driver failing. The
     * driver takes as long over the text as a promise it gives back.
     */
    typing?: ((count: number) => unknown) | undefined;
    /** Runs as each check of the Mac does, as between two pieces of a text. It can take time too. */
    checking?: (() => unknown) | undefined;
    /** The helper doesn't say how much the keyboard and mouse were used. */
    silent?: true;
    /** Runs once it is said where an input would land, before the last question. */
    landing?: (() => void) | undefined;
    /** Runs while a picture is taken. */
    looking?: (() => void) | undefined;
    /** Which of the front app's windows is in front. */
    window: number;
    /** A dialog over it. */
    dialog?: number;
    /** Its app has several and doesn't say where that one is. */
    mute?: boolean;
    /** It is on another display, which no picture shows. */
    elsewhere?: boolean;
    /**
     * A window that took no keyboard, over the points from `x` on. `through`: it lets a press by.
     * `high`: a menu or a banner, above every ordinary window. `app`: whose it is, TextEdit's at first.
     */
    over?: { id: number; x: number; through?: true; high?: true; app?: string } | undefined;
    /** The window on the right, which TextEdit's is at first. */
    right: number;
    /** Runs after the driver's own look, right before a press, a drag or a scroll. */
    pressing?: (() => void) | undefined;
    /** Runs while the last answer before an input is on its way. */
    answering?: (() => void) | undefined;
    /** The driver says that only this many characters of a piece went in. */
    partly?: number | undefined;
    /** The helper gives no answer to what is in front, is from before the question, or sees it change. */
    blind?: true | "old" | "moving" | undefined;
    /** Open screen sharing sessions. Undefined where the helper can't tell. */
    sessions?: number | undefined;
  } = { focus: "Clawtrate", check: "ready", window: 1, right: 71 };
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
  /** Every key, text and pointer input the driver was asked for, with what it was given. */
  const asked: { name: string; args: Record<string, unknown> }[] = [];
  /** Whose window gets a press there. */
  function under(x: number) {
    const { over } = mac;
    if (over && !over.through && x >= over.x) return over.app ?? "TextEdit";
    return x < 80 ? "Clawtrate" : "TextEdit";
  }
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
    close: () => mac.closed?.(),
    async call(name, args) {
      if (args.target) asked.push({ name, args });
      switch (name) {
        case "get_desktop_state":
          mac.looking?.();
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
          const { partly } = mac;
          key(String(args.text).slice(0, partly));
          if (takes instanceof Promise) await takes;
          if (partly !== undefined)
            return { details: { effect: "partial", delivered_chars: partly } };
          break;
        }
        default: {
          // As the real one: it sends nothing to an app that isn't in front, and looks no more after that.
          const ends = name === "drag" ? [args.from_x, args.to_x] : [args.x];
          if (ends.some((x) => under(Number(x)) !== mac.focus)) throw new NotInFront();
          mac.pressing?.();
          const app = under(Number(args.x ?? args.from_x));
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
  const apps: string[] = [];
  /** What the helper says: Clawtrate's window on the left, TextEdit's on the right. */
  function front() {
    if (!apps.includes(mac.focus)) apps.push(mac.focus);
    const { over } = mac;
    const told = !mac.mute && mac.focus !== "Clawtrate";
    return [
      `${501 + apps.indexOf(mac.focus)} ${told ? mac.window : -1} 0 ${mac.dialog ?? 0}${mac.display ? " " + mac.display : ""}`,
      // Beside everything the tests press.
      ...(mac.elsewhere ? [] : [`${mac.window} 150 80 5 5 1`]),
      ...(over ? [`${over.id} ${over.x} 0 160 90 ${over.high ? 0 : 1}`] : []),
      "70 0 0 80 90 1",
      `${mac.right} 80 0 80 90 1`,
    ].join(";");
  }
  /** The window a press goes to. 0 for Clawtrate's own, as the helper says it. */
  function hit(x: number) {
    const { over } = mac;
    if (under(x) === "Clawtrate") return 0;
    return over && !over.through && x >= over.x ? over.id : mac.right;
  }
  const session = (viewer: boolean) =>
    macComputer(
      async () => {
        const takes = mac.checking?.();
        if (takes instanceof Promise) await takes;
        return mac.check;
      },
      async (where) => {
        const clear = where === "keyboard" ? mac.focus !== "Clawtrate" : hit(where.x) !== 0;
        mac.landing?.();
        return clear;
      },
      start,
      undefined,
      viewer,
      viewer ? undefined : keyboard,
      viewer ? undefined : read,
      viewer
        ? undefined
        : async (points) => {
            if (mac.blind) return mac.blind === true ? undefined : mac.blind;
            const windows = frontWindows(front())!;
            const use = await read();
            const hits = points.map(({ x }) => hit(x));
            mac.answering?.();
            return { windows, hits, use };
          },
    );
  const host: ComputerHost & { displayChanged(): void } = {
    ...session(false),
    controller: () => session(true),
    preview: async () => ({ status: "frame", jpeg: "screen" }),
  };
  return { mac, landed, asked, host, use };
}
