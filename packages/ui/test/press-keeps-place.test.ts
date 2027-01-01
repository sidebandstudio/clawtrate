// While a pointer is down in a chat, what it pressed stays under it (#5668): whatever is drawn, taken
// away or loads around it, and in a chat that follows its end too. Moved, the pointer would come up
// beside it, and the browser would make no click of the press. The chat is a stand-in laid out by the
// heights given here, which clamps its scroll to its end as a browser does; the hold is the real hook,
// and the word of a bot's page comes from the page's own script and through its real component.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Renderer = { unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown, options?: { createNodeMock(): unknown }): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};
vi.mock("../src/work/page-runtime.ts", () => ({
  pageRuntime: { frame: "<!doctype html><title>frame</title>", worker: "worker" },
}));

/** How tall the chat's view is. */
const VIEW = 200;

class Part extends EventTarget {
  parentElement: Part | null = null;
  readonly parts: Part[] = [];
  readonly style: Record<string, string> = {};
  readonly names: string[];
  own: number;
  /** Fixed over the chat: no scroll and no layout moves it. */
  fixed: number | null = null;
  /** It is a block of text, which can hold the reader's place. */
  words = false;
  constructor(own = 0, ...names: string[]) {
    super();
    this.own = own;
    this.names = names;
  }
  readonly classList = { contains: (name: string) => this.names.includes(name) };
  get children() {
    return this.parts;
  }
  get height(): number {
    return this.own + this.parts.reduce((sum, part) => sum + part.height, 0);
  }
  get isConnected(): boolean {
    return this.parentElement?.isConnected ?? this instanceof Chat;
  }
  add<T extends Part>(part: T, at = this.parts.length): T {
    part.parentElement = this;
    this.parts.splice(at, 0, part);
    return part;
  }
  remove() {
    const { parentElement } = this;
    parentElement?.parts.splice(parentElement.parts.indexOf(this), 1);
    this.parentElement = null;
  }
  checkVisibility() {
    return this.isConnected && this.height > 0;
  }
  getBoundingClientRect() {
    const { parentElement: around, height } = this;
    const at = (top: number) => ({ top, left: 0, height, bottom: top + height });
    if (this.fixed !== null) return at(this.fixed);
    if (!around) return at(0);
    const before = around.parts.slice(0, around.parts.indexOf(this));
    const room = Number.parseFloat(this.style.marginTop ?? "") || 0;
    const from: number =
      around instanceof Chat ? -around.scrollTop : around.getBoundingClientRect().top;
    return at(before.reduce((sum, part) => sum + part.height, from + room));
  }
  contains(part: Part | null): boolean {
    for (let each = part; each; each = each.parentElement) if (each === this) return true;
    return false;
  }
  compareDocumentPosition() {
    return 0;
  }
  matches() {
    return this.words;
  }
  hasAttribute() {
    return false;
  }
  getAttribute() {
    return null;
  }
  closest(selector: string): Part | null {
    const own = this.names.some((name) => selector === `.${name}`);
    return own ? this : (this.parentElement?.closest(selector) ?? null);
  }
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
}

/** The chat: its column of rows, then its floor, which the scroll reaches at least. */
class Chat extends Part {
  readonly column = this.add(new Part());
  readonly floor = this.add(new Part(0, "transcript-floor"));
  readonly clientHeight = VIEW;
  #top = 0;
  get firstElementChild() {
    return this.column;
  }
  get lastElementChild() {
    return this.floor;
  }
  get floorTop() {
    return Number.parseFloat(this.floor.style.top ?? "") || 0;
  }
  get scrollHeight() {
    const room = Number.parseFloat(this.column.style.marginTop ?? "") || 0;
    return Math.max(room + this.column.height, this.floorTop + VIEW);
  }
  get scrollTop() {
    // Read, the chat is laid out, and its scroll is within what there is to scroll.
    this.#top = Math.min(this.#top, this.scrollHeight - VIEW);
    return this.#top;
  }
  set scrollTop(top: number) {
    this.#top = Math.max(0, Math.min(top, this.scrollHeight - VIEW));
  }
}

const seen: (() => void)[] = [];
class Observer {
  constructor(callback: () => void) {
    seen.push(callback);
  }
  observe() {}
  disconnect() {}
}

let frames: (() => void)[] = [];
/** The next frame is drawn. */
const nextFrame = () => {
  const due = frames;
  frames = [];
  for (const each of due) each();
};
/** The browser lays the chat out and says that its size changed, or that rows came or went. */
const laidOut = () => {
  for (const each of seen) each();
};

let focused = true;
const newPage = () =>
  Object.assign(new EventTarget(), {
    hidden: false,
    hasFocus: () => focused,
    documentElement: {},
    getElementById: () => null,
  });
const newHost = () =>
  Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
let page: ReturnType<typeof newPage>;
let host: ReturnType<typeof newHost>;

const POINTER = { button: 0, buttons: 0, pointerType: "mouse" };
/** An event of a pointer on `target` in the chat, or beside the chat with none. */
const pointer = (type: string, target: Part | null = null, more: object = {}) => {
  const event = Object.assign(new Event(type), POINTER, more);
  if (target) Object.defineProperty(event, "target", { value: target });
  host.dispatchEvent(event);
  if (target) chat.dispatchEvent(event);
};

let chat: Chat;
let above: Part;
let card: Part;
let allow: Part;
let working: Part;
let frame: Part;
let tree: Renderer;
let following: { current: boolean };
/** Where the chat ends: as far down as its rows let it scroll. */
const end = () => Math.max(0, chat.column.height - VIEW);
const topOf = (part: Part) => part.getBoundingClientRect().top;

const load = async () => ({
  hold: await import("../src/hold-place.ts"),
  press: await import("../src/press-place.ts"),
  line: await import("../src/reading-line.ts"),
});

/** A chat at its end: rows, a card with Allow in it, a bot's page and the working line. */
async function open() {
  const { hold, press } = await load();
  chat = new Chat();
  above = chat.column.add(new Part(400));
  card = chat.column.add(new Part(60));
  allow = card.add(new Part(30));
  frame = chat.column.add(new Part(50));
  working = chat.column.add(new Part(34));
  following = { current: true };
  const followTop: { current: number | null } = { current: null };
  const held = press.pressPlace();
  // As the transcript follows its end (Conversation.tsx).
  const toEnd = () => {
    if (held.holding()) return;
    press.moveFloor(chat as never, 0);
    chat.scrollTop = chat.scrollHeight;
    followTop.current = chat.scrollTop;
    press.moveFloor(chat as never, chat.scrollTop);
  };
  toEnd();
  const scroller = { current: chat as never };
  function View() {
    hold.useHoldPlace(scroller, following, followTop, toEnd, held);
    return null;
  }
  await act(async () => void (tree = create(createElement(View))));
}

beforeEach(async () => {
  frames = [];
  seen.length = 0;
  focused = true;
  page = newPage();
  host = newHost();
  vi.useFakeTimers();
  vi.stubGlobal("Element", Part);
  vi.stubGlobal("HTMLElement", Part);
  vi.stubGlobal("Node", {
    DOCUMENT_POSITION_PRECEDING: 2,
    DOCUMENT_POSITION_FOLLOWING: 4,
    DOCUMENT_POSITION_CONTAINS: 8,
  });
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("MutationObserver", Observer);
  vi.stubGlobal("getComputedStyle", () => ({
    paddingTop: "0",
    colorScheme: "dark",
    getPropertyValue: () => "",
  }));
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => (frames[id - 1] = () => {}));
  vi.stubGlobal("window", host);
  vi.stubGlobal("document", page);
  await open();
});
afterEach(async () => {
  await act(async () => tree.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a press in a chat that follows its end", () => {
  it("#5668: Allow stays under the pointer as the working line goes, and the chat goes to its end once the pointer is up", () => {
    const at = topOf(allow);
    pointer("pointerdown", allow);
    working.own = 0;
    laidOut();
    expect(topOf(allow)).toBe(at);
    pointer("pointerup", allow);
    // With no click, as where the pointer came up beside it, the next frame ends it.
    expect(topOf(allow)).toBe(at);
    nextFrame();
    expect(chat.scrollTop).toBe(end());
    expect(topOf(allow)).toBe(at + 34);
    // With nothing left of the hold under the last message.
    expect(chat.scrollHeight).toBe(chat.column.height);
  });

  it("#5668: with no pointer down the chat follows its end as before", () => {
    const at = topOf(allow);
    working.own = 0;
    laidOut();
    expect(topOf(allow)).toBe(at + 34);
    above.own += 120;
    laidOut();
    expect(chat.scrollTop).toBe(end());
  });

  it.each([
    ["older messages are put in above it", () => (above.own += 500)],
    ["a card above it closes", () => (above.own -= 90)],
    ["a line of the answer comes under it", () => (working.own += 60)],
    ["all of it at once", () => ((above.own += 70), (working.own = 0))],
  ])("#5668: what is pressed keeps its place when %s", (_, change) => {
    const at = topOf(allow);
    pointer("pointerdown", allow);
    change();
    laidOut();
    expect(topOf(allow)).toBe(at);
    pointer("pointerup", allow);
    nextFrame();
    expect(chat.scrollTop).toBe(end());
  });

  it("#5668: a second change while the pointer is still down keeps the place too", () => {
    const at = topOf(allow);
    pointer("pointerdown", allow);
    for (const change of [-34, 80, -200, 12]) {
      above.own += change;
      laidOut();
      expect(topOf(allow)).toBe(at);
    }
  });

  it("#8912: what is pressed under a bot's page stays as the page grows, before a frame is drawn", async () => {
    const button = chat.column.add(new Part(30));
    working.own = 400;
    chat.scrollTop = 420;
    chat.dispatchEvent(new Event("scroll"));
    const at = topOf(button);
    pointer("pointerdown", button);
    frame.own += 85;
    (await load()).line.resized(frame as never);
    expect(topOf(button)).toBe(at);
  });

  it("#5668: a control that is taken away while pressed leaves its card in place", () => {
    const at = topOf(card);
    pointer("pointerdown", allow);
    allow.remove();
    above.own += 50;
    laidOut();
    expect(topOf(card)).toBe(at);
  });

  it("#5668: a scroll of the reader's while the pointer is down is theirs", () => {
    pointer("pointerdown", allow);
    const { scrollTop } = chat;
    chat.scrollTop = scrollTop - 50;
    chat.dispatchEvent(new Event("scroll"));
    expect(chat.scrollTop).toBe(scrollTop - 50);
    const at = topOf(allow);
    above.own += 40;
    laidOut();
    expect(topOf(allow)).toBe(at);
    following.current = false;
    pointer("pointerup", allow);
    nextFrame();
    expect(topOf(allow)).toBe(at);
  });

  it("#5668: what stays over the chat while it scrolls moves nothing when pressed", () => {
    allow.fixed = 10;
    pointer("pointerdown", allow);
    const { scrollTop } = chat;
    above.own += 40;
    laidOut();
    laidOut();
    expect(chat.scrollTop).toBe(scrollTop);
  });
});

describe("a press in a chat that isn't scrolled", () => {
  /** A chat that fits in its view: a row, the working line, and the card under it. */
  const short = () => {
    above.own = 20;
    frame.own = 0;
    working.remove();
    chat.column.add(working, 1);
    laidOut();
    expect(chat.scrollTop).toBe(0);
  };

  it("#9220: what is pressed stays under the pointer as the working line above it goes, and moves up once the pointer is up", () => {
    short();
    const at = topOf(allow);
    pointer("pointerdown", allow);
    working.own = 0;
    laidOut();
    expect(topOf(allow)).toBe(at);
    pointer("pointerup", allow);
    expect(topOf(allow)).toBe(at);
    nextFrame();
    expect(topOf(allow)).toBe(at - 34);
    expect(chat.scrollHeight).toBe(VIEW);
  });

  it("#9220: it stays there through more that goes and comes while the pointer is down", () => {
    short();
    const at = topOf(allow);
    pointer("pointerdown", allow);
    for (const change of [-34, 20, 300, -290, 4]) {
      working.own += change;
      laidOut();
      expect(topOf(allow)).toBe(at);
    }
    pointer("pointerup", allow);
    nextFrame();
    expect(chat.column.style.marginTop).toBe("");
  });

  it.each([
    ["is let go beside the chat", () => pointer("pointerup")],
    [
      "is let go outside the window and comes back with no button down",
      () => pointer("pointermove"),
    ],
    ["is cancelled", () => pointer("pointercancel", allow)],
    ["leaves with the window", () => ((focused = false), pointer("blur"))],
  ])("#9220: nothing is left of the room once the pointer %s", (_, ends) => {
    short();
    const at = topOf(allow);
    pointer("pointerdown", allow);
    working.own = 0;
    laidOut();
    expect(topOf(allow)).toBe(at);
    ends();
    nextFrame();
    expect(topOf(allow)).toBe(at - 34);
    expect(chat.column.style.marginTop).toBe("");
  });

  it("#9220: in a chat scrolled by less than what goes, it stays too", () => {
    above.own = 80;
    frame.own = 0;
    laidOut();
    expect(chat.scrollTop).toBe(4);
    const at = topOf(allow);
    pointer("pointerdown", allow);
    above.own -= 50;
    laidOut();
    expect(topOf(allow)).toBe(at);
  });
});

/** Whether the chat still keeps what is pressed in place, seen by a row that comes above it. */
const holds = () => {
  const at = topOf(allow);
  above.own += 20;
  working.own += 20;
  laidOut();
  return topOf(allow) === at;
};

describe("the click of a press", () => {
  /** What is pressed is clicked, and `opens` is what that draws, before any frame. */
  const click = (part: Part, opens: () => void = () => {}) => {
    pointer("pointerdown", part);
    pointer("pointerup", part);
    pointer("click", part);
    opens();
  };
  /** The reader scrolls until `part` is at the top of the view, where they read. */
  const readAt = (part: Part) => {
    following.current = false;
    chat.scrollTop += topOf(part);
    chat.dispatchEvent(new Event("scroll"));
    chat.dispatchEvent(new Event("scrollend"));
  };

  it("#5668: the text at the reading line stays, not what was clicked, when that grows, with no frame drawn since", () => {
    working.own = 400;
    working.words = true;
    click(card);
    readAt(working);
    card.own += 85;
    laidOut();
    expect(topOf(working)).toBe(0);
  });

  it("#5668: a working line that was opened is where it belongs at once, and a frame that comes late moves it no more", () => {
    click(working, () => (working.own += 500));
    laidOut();
    const at = topOf(working);
    expect(chat.scrollTop).toBe(end());
    nextFrame();
    laidOut();
    expect(topOf(working)).toBe(at);
  });

  it("#5668: a pane it opens, which breaks the lines anew, leaves the text at the reading line where it is", () => {
    above.own = 380;
    const read = chat.column.add(new Part(20), 1);
    const between = chat.column.add(new Part(40), 2);
    read.words = true;
    working.own = 400;
    readAt(read);
    click(allow, () => {
      above.own += 60;
      between.own += 40;
    });
    nextFrame();
    laidOut();
    expect(topOf(read)).toBe(0);
  });

  it("#5668: the chat is at the end it follows before anything the click opens is drawn", () => {
    pointer("pointerdown", allow);
    working.own += 120;
    laidOut();
    expect(chat.scrollTop).not.toBe(end());
    pointer("pointerup", allow);
    expect(chat.scrollTop).not.toBe(end());
    pointer("click", allow);
    expect(chat.scrollTop).toBe(end());
    expect(holds()).toBe(false);
  });

  it("#5668: leaves no room under the last message in a chat that isn't followed", () => {
    readAt(card);
    // As the transcript puts its floor away from the end (Conversation.tsx).
    chat.floor.style.top = "0px";
    const { scrollTop } = chat;
    pointer("pointerdown", allow);
    working.own = 0;
    laidOut();
    expect(chat.scrollTop).toBe(scrollTop);
    pointer("pointerup", allow);
    pointer("click", allow);
    expect(chat.scrollTop).toBe(end());
    expect(chat.scrollHeight).toBe(chat.column.height);
  });

  it("#5668: one a key or the app makes while a pointer is down ends nothing", () => {
    pointer("pointerdown", allow);
    pointer("click", card);
    expect(holds()).toBe(true);
  });
});

it("#5668: words that slide in a working line while it is pressed move nothing", () => {
  const line = chat.column.add(new Part(0, "status-line"));
  const words = line.add(new Part(34));
  pointer("pointerdown", words);
  const { scrollTop } = chat;
  words.fixed = topOf(words) - 12;
  laidOut();
  expect(chat.scrollTop).toBe(scrollTop);
});

describe("a finger in a chat", () => {
  const FINGER = { pointerType: "touch" };

  it("#9220: what it pressed stays until its click, which comes some frames after the finger is up", () => {
    pointer("pointerdown", allow, FINGER);
    expect(holds()).toBe(true);
    pointer("pointerup", allow, FINGER);
    for (let frame = 0; frame < 3; frame++) {
      vi.advanceTimersByTime(16);
      nextFrame();
      expect(holds()).toBe(true);
    }
    pointer("click", allow, FINGER);
    expect(holds()).toBe(false);
    expect(chat.scrollTop).toBe(end());
  });

  it("#9220: with no click it is let go a moment later, by one timer that asks for no frame", async () => {
    const { TAP_MS } = (await load()).hold;
    pointer("pointerdown", allow, FINGER);
    pointer("pointerup", allow, FINGER);
    vi.advanceTimersByTime(TAP_MS - 1);
    // Another word that it is up starts no second wait.
    pointer("pointerup", allow, FINGER);
    expect(holds()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(holds()).toBe(false);
    expect([frames.length, vi.getTimerCount()]).toEqual([0, 0]);
  });

  it("#9220: a press right after it has a hold of its own, which the first one's wait doesn't end", async () => {
    const { TAP_MS } = (await load()).hold;
    pointer("pointerdown", allow, FINGER);
    pointer("pointerup", allow, FINGER);
    vi.advanceTimersByTime(TAP_MS - 1);
    pointer("pointerdown", card, FINGER);
    vi.advanceTimersByTime(TAP_MS);
    expect(holds()).toBe(true);
  });

  it("#9220: a chat that is closed meanwhile leaves no timer", async () => {
    pointer("pointerdown", allow, FINGER);
    pointer("pointerup", allow, FINGER);
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => tree.unmount());
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#9220: one that starts to scroll is let go at once, and the scroll before the next frame stays", () => {
    pointer("pointerdown", allow, FINGER);
    // The bot writes on while the finger is down.
    working.own += 60;
    laidOut();
    pointer("pointercancel", allow, FINGER);
    expect(chat.scrollTop).toBe(end());
    chat.scrollTop = end() - 50;
    following.current = false;
    chat.dispatchEvent(new Event("scroll"));
    expect(chat.scrollTop).toBe(end() - 50);
    nextFrame();
    expect(chat.scrollTop).toBe(end() - 50);
    working.own += 60;
    laidOut();
    expect(chat.scrollTop).toBe(end() - 110);
  });
});

describe("the end of a press in a chat", () => {
  it.each<[string, () => void]>([
    ["the pointer came up beside what it pressed", () => pointer("pointerup")],
    ["the browser took the pointer", () => pointer("pointercancel")],
    ["a menu opened", () => pointer("contextmenu", allow)],
    ["the pointer moves with no button down", () => pointer("pointermove")],
    [
      "the window lost the focus",
      () => {
        focused = false;
        host.dispatchEvent(new Event("blur"));
      },
    ],
  ])("#5668: the chat follows its end again in the next frame once %s", (_, ends) => {
    pointer("pointerdown", allow);
    expect(holds()).toBe(true);
    ends();
    expect(holds()).toBe(true);
    nextFrame();
    expect(holds()).toBe(false);
    expect(chat.scrollTop).toBe(end());
  });

  it("#5668: a window put out of sight, which draws no frame, ends it at once", () => {
    pointer("pointerdown", allow);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(chat.scrollTop).toBe(end());
    expect(holds()).toBe(false);
  });

  it("#5668: neither a move with the button down nor the focus going from one field to another ends it", () => {
    pointer("pointerdown", allow);
    pointer("pointermove", allow, { buttons: 1 });
    host.dispatchEvent(new Event("blur"));
    nextFrame();
    expect(holds()).toBe(true);
  });

  it("#5668: a press right after another holds what it pressed itself", () => {
    pointer("pointerdown", allow);
    pointer("pointerup", allow);
    pointer("pointerdown", card);
    nextFrame();
    expect(holds()).toBe(true);
    pointer("pointerup", card);
    nextFrame();
    expect(holds()).toBe(false);
  });

  it.each<[string, () => void]>([
    ["another button", () => pointer("pointerdown", allow, { button: 2 })],
    ["the scroll bar", () => pointer("pointerdown", chat)],
  ])("#5668: %s holds nothing", (_, press) => {
    press();
    expect(holds()).toBe(false);
  });
});

describe("a press in a bot's page", () => {
  /** The page's frame says that a pointer went down in it, or came up. */
  const says = async (down: boolean, from = frame) =>
    (await load()).line.pressedIn(from as never, down);

  it("#5668: the page stays in place until its frame says that the pointer is up", async () => {
    const at = topOf(frame);
    await says(true);
    working.own = 0;
    laidOut();
    expect(topOf(frame)).toBe(at);
    await says(false);
    nextFrame();
    expect(chat.scrollTop).toBe(end());
  });

  it("#5668: it holds ten seconds at most, however often it is said, and then not until it ended", async () => {
    const { FRAME_PRESS_MS } = (await load()).hold;
    expect(FRAME_PRESS_MS).toBe(10_000);
    await says(true);
    vi.advanceTimersByTime(FRAME_PRESS_MS - 1);
    await says(true);
    expect(holds()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(chat.scrollTop).toBe(end());
    await says(true);
    expect(holds()).toBe(false);
    await says(false);
    await says(true);
    expect(holds()).toBe(true);
    vi.advanceTimersByTime(FRAME_PRESS_MS);
    expect(holds()).toBe(false);
  });

  it("#5668: any pointer seen in the chat ends it, one that goes down there with its own hold", async () => {
    await says(true);
    pointer("pointermove", card, { buttons: 1 });
    nextFrame();
    expect(holds()).toBe(false);
    await says(true);
    pointer("pointerdown", allow);
    nextFrame();
    expect(holds()).toBe(true);
    pointer("pointerup", allow);
    nextFrame();
    expect(holds()).toBe(false);
  });

  it("#5668: a page that is gone holds nothing any more", async () => {
    await says(true);
    frame.remove();
    laidOut();
    expect(chat.scrollTop).toBe(end());
    expect(holds()).toBe(false);
  });

  it("#5668: the focus going into the page ends nothing, the window losing it does", async () => {
    await says(true);
    host.dispatchEvent(new Event("blur"));
    nextFrame();
    expect(holds()).toBe(true);
    focused = false;
    host.dispatchEvent(new Event("blur"));
    nextFrame();
    expect(holds()).toBe(false);
  });

  it("#5668: a page says nothing of a press in the chat itself", async () => {
    pointer("pointerdown", allow);
    await says(true);
    await says(false);
    nextFrame();
    vi.advanceTimersByTime(20_000);
    expect(holds()).toBe(true);
  });

  it("#5668: only the frame drawn there is heard, and one that starts over has let go", async () => {
    const { PageSurface } = await import("../src/work/InteractivePage.tsx");
    const contentWindow = { postMessage() {} };
    Object.assign(frame, { contentWindow });
    const messages = new Set<(event: object) => void>();
    vi.stubGlobal("window", {
      matchMedia: host.matchMedia,
      addEventListener: (type: string, heard: (event: object) => void) =>
        type === "message" && messages.add(heard),
      removeEventListener: (_: string, heard: (event: object) => void) => messages.delete(heard),
    });
    const heard = (data: object, source: object = contentWindow) => {
      for (const each of messages) each({ source, data: { clawtratePage: true, ...data } });
    };
    let surface!: Renderer;
    await act(async () => {
      surface = create(
        createElement(PageSurface, {
          ...{ source: "<p>Hi</p>", title: "Trail map" },
          ...{ onClose: () => {}, onHeight: () => {} },
        }),
        { createNodeMock: () => frame },
      );
    });
    await act(() => vi.dynamicImportSettled());
    heard({ pressed: true }, {});
    expect(holds()).toBe(false);
    heard({ pressed: "yes" });
    expect(holds()).toBe(false);
    heard({ pressed: true });
    expect(holds()).toBe(true);
    await act(async () => heard({ listening: true }));
    nextFrame();
    expect(holds()).toBe(false);
    await act(async () => surface.unmount());
  });
});

describe("what a bot's page says of a press in it", () => {
  /** The part of the page's own script that tells it, on a window of its own. */
  function display() {
    const script = readFileSync(
      new URL("../../engine/pages/display.js", import.meta.url),
      "utf8",
    ).replaceAll("\r\n", "\n");
    const from = script.indexOf("  let pressed = false;");
    const last = "window.addEventListener(type, tellPressed, true);\n";
    const to = script.indexOf(last, from) + last.length;
    expect(from).toBeGreaterThan(0);
    expect(to).toBeGreaterThan(from);
    const told: object[] = [];
    const listeners = new Map<string, (event: object) => void>();
    const window = {
      addEventListener: (type: string, listener: (event: object) => void) =>
        listeners.set(type, listener),
    };
    // oxlint-disable-next-line typescript/no-implied-eval -- the page's own script, from this repository.
    new Function("window", "tell", script.slice(from, to))(window, (data: object) =>
      told.push(data),
    );
    const on = (type: string, more: object = {}) =>
      listeners.get(type)!({ type, isTrusted: true, target: {}, ...POINTER, ...more });
    return { told, on, window };
  }

  it("#5668: that the pointer went down, and once that it is up, with nothing else", () => {
    const { told, on } = display();
    for (const ends of ["pointerup", "pointercancel", "contextmenu"]) {
      told.length = 0;
      on("pointerdown");
      on(ends);
      on("pointerup");
      expect(told).toEqual([{ pressed: true }, { pressed: false }]);
    }
  });

  it("#5668: a field that loses the focus to what is pressed ends nothing, the window losing it does", () => {
    const { told, on, window } = display();
    on("pointerdown");
    on("blur");
    expect(told).toEqual([{ pressed: true }]);
    on("blur", { target: window });
    expect(told).toEqual([{ pressed: true }, { pressed: false }]);
  });

  it("#5668: nothing of a finger, another button or a press the page made up", () => {
    const { told, on } = display();
    on("pointerdown", { pointerType: "touch" });
    on("pointerdown", { button: 2 });
    on("pointerdown", { isTrusted: false });
    on("pointerup");
    expect(told).toEqual([]);
  });
});
