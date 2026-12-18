// Where focus goes as Settings closes (#3249): back to what opened it while it is still on screen,
// else the chat it covered, never the rail's Search. Stand-ins for the elements: each answers
// whether it is in the page, drawn and behind a cover, and the one selector it is found by.
import { describe, expect, it, vi } from "vitest";
import { returnFocus, settingsReturn } from "../src/settings-close.ts";

type Stand = {
  name: string;
  found?: string;
  connected?: boolean;
  shown?: boolean;
  covered?: boolean;
};

function element({ name, found = "", connected = true, shown = true, covered = false }: Stand) {
  return {
    name,
    found,
    isConnected: connected,
    classList: { contains: (token: string) => found === `.${token}` },
    getClientRects: () => (shown ? [{}] : []),
    closest: (selector: string) => (selector === "[inert]" && covered ? {} : null),
  } as unknown as HTMLElement & { name: string; found: string };
}

/** Where focus returns, by name, with the opener and the page's elements given. */
function returned(opener: Stand | null, page: Stand[] = []) {
  const elements = page.map(element);
  const all = (selector: string) => elements.filter((each) => each.found === selector);
  const to = settingsReturn(opener ? element(opener) : null, all) as
    | (HTMLElement & { name: string })
    | undefined;
  return to?.name;
}

const CHAT = [
  { name: "search", found: ".rail-find" },
  { name: "composer", found: ".composer-input" },
  { name: "heading", found: ".conversation h1" },
];

const TASK = '[data-testid="bot-list"] .task[aria-current="true"]';
const BOT = '[data-testid="bot-list"] :is(.bot, .pin)[aria-current="true"]';

describe("focus as Settings closes", () => {
  it("#3249: goes back to the gear that opened it", () => {
    expect(returned({ name: "gear", found: ".settings-gear" }, CHAT)).toBe("gear");
  });

  it("#3249: goes back to the message field Cmd/Ctrl+, was pressed in", () => {
    expect(returned({ name: "field", found: ".composer-input" }, CHAT)).toBe("field");
  });

  it("#3249: goes to the chat's message field when nothing had focus as it opened", () => {
    expect(returned(null, CHAT)).toBe("composer");
  });

  it("#3249: goes to the chat when what opened it is gone, hidden or behind a cover", () => {
    expect(returned({ name: "link", connected: false }, CHAT)).toBe("composer");
    expect(returned({ name: "row", shown: false }, CHAT)).toBe("composer");
    expect(returned({ name: "pill", covered: true }, CHAT)).toBe("composer");
  });

  it("#3249: goes to the chat's heading when it has no message field shown", () => {
    const readOnly = [CHAT[0]!, { ...CHAT[1]!, shown: false }, CHAT[2]!];
    expect(returned(null, readOnly)).toBe("heading");
  });

  it("#3249: goes to the gateway's button when the update button that opened it is gone", () => {
    const page = [{ name: "gateway", found: ".gateway-pill" }, ...CHAT];
    const update = { name: "update", found: ".update-button", connected: false };
    expect(returned(update, page)).toBe("gateway");
  });

  it("#3249: goes to the open task's row when no chat is shown, as with the bots' list alone", () => {
    const list = [
      CHAT[0]!,
      { ...CHAT[1]!, shown: false },
      { ...CHAT[2]!, shown: false },
      { name: "bot", found: BOT },
      { name: "task", found: TASK },
    ];
    expect(returned(null, list)).toBe("task");
  });

  it("#3249: goes to the open bot's row when no chat is shown and no task is open", () => {
    expect(returned(null, [CHAT[0]!, { name: "bot", found: BOT }])).toBe("bot");
  });

  it("#3249: leaves the choice to the screen when no chat or open row is shown", () => {
    expect(returned(null, [CHAT[0]!, { name: "task", found: TASK, shown: false }])).toBeUndefined();
  });
});

/** An element focus returns to: which selectors it matches, and whether it is in the rail's list. */
function target(matches: string, inRoster: boolean) {
  const focus = vi.fn();
  const scrollIntoView = vi.fn();
  const to = {
    focus,
    scrollIntoView,
    matches: (selector: string) => selector.split(", ").includes(matches),
    closest: (selector: string) => (selector === ".rail-roster" && inRoster ? {} : null),
  } as unknown as HTMLElement;
  returnFocus(to);
  return { focus, scrollIntoView };
}

describe("focus given back as Settings closes", () => {
  it("#3249: brings a task's row of the rail's list into view by the least it takes", () => {
    const { focus, scrollIntoView } = target(".task", true);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("#3249: brings a bot's row of the rail's list into view too", () => {
    expect(target(".bot", true).scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("#3249: leaves the chat where it was read: the message field takes focus without a scroll", () => {
    const { focus, scrollIntoView } = target(".composer-input", false);
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("#3249: scrolls nothing for the gear, though it is in the rail", () => {
    expect(target(".settings-gear", false).scrollIntoView).not.toHaveBeenCalled();
  });
});
