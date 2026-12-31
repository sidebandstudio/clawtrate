// The search palette on the engine (#2523): the engine can't search routines yet, so a search there
// asks nothing of routines and draws, counts and says nothing of them. Its placeholder leaves them
// out, and offline it names the machine. A routine's messages in a task are still messages. On a
// gateway, routines are searched as before.
import {
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type MessageHit,
  type MessageSearch,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { SearchPalette } from "../src/search/SearchPalette.tsx";
import {
  announcement,
  asksRoutines,
  GROUP_WORD,
  isDrawn,
  messagesGroup,
  SEARCH_WORDS,
  searchPlace,
  searchStatus,
  type GroupFacts,
  type GroupId,
  type MessagesState,
} from "../src/search/rules.ts";

const ENGINE = { engine: true as const, computer: "this Mac" };
const GATEWAY = "127.0.0.1:1";

function connection(engine: boolean, status: "connected" | "disconnected") {
  return {
    ...initialState.connection,
    status,
    gatewayUrl: `ws://${GATEWAY}/ws`,
    ...(engine ? ENGINE : {}),
  };
}

/** Search groups in palette order. Themes and saved answers are lists of their own. */
const groupsOn = (engine: boolean): GroupId[] =>
  (Object.keys(GROUP_WORD) as GroupId[]).filter(
    (id) =>
      id !== "themes" &&
      id !== "saved" &&
      (id !== "routines" || asksRoutines(connection(engine, "connected"))),
  );

const empty: MessageSearch = {
  hits: [],
  titles: {},
  truncated: false,
  indexing: false,
  archivedExcluded: 0,
};

/** Messages' facts for the state of its search, as the palette draws them. */
function messagesFacts(state: MessagesState): GroupFacts & { searching: boolean } {
  const group = messagesGroup(state, ["ada"], (id) => (id === "ada" ? "Ada" : id));
  const base = { id: "messages" as const, name: "Messages" };
  if (group.drawn === "no")
    return { ...base, count: 0, lines: [], sections: [], actions: [], searching: false };
  if (group.drawn === "searching")
    return { ...base, count: 0, lines: [], sections: [], actions: [], searching: true };
  const { drawn: _drawn, ...facts } = group;
  return { ...base, ...facts };
}

/** Every group of a search that settled with nothing found, Messages as given. */
function settled(engine: boolean, messages = messagesFacts({ status: "idle" })) {
  return groupsOn(engine).map((id) =>
    id === "messages"
      ? messages
      : {
          id,
          name: id,
          count: 0,
          lines: [],
          sections: [],
          actions: [],
          searching: false,
        },
  );
}

/** The status lines and the live region's words for a search's groups. */
function said(
  query: string,
  groups: Array<GroupFacts & { searching: boolean }>,
  engine: boolean,
  connected = true,
) {
  const status = searchStatus({
    query,
    pending: groups.some((group) => group.searching),
    groups,
    firstReply: null,
    discoveryFailed: false,
    connected,
    notSearched: "Messages, files and routines",
    gatewayName: GATEWAY,
    ...(engine ? { where: "this Mac" } : {}),
  });
  return { status, announced: announcement(groups.filter(isDrawn), status) };
}

function drawPalette(engine: boolean): string {
  const state: ClawtrateState = { ...initialState, connection: connection(engine, "connected") };
  const bridge = {
    send: () => Promise.resolve(),
    invoke: () => new Promise(() => {}),
    getState: () => state,
    subscribe: () => () => {},
    info: { readOnly: false },
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(SearchPalette, {
        state,
        mac: true,
        onOpen: () => {},
        onClose: () => {},
      }),
    }),
  );
}

describe("F-033: search on the engine leaves routines out", () => {
  it("makes no routine request: the engine is told by its connection, not by a refusal", () => {
    expect(asksRoutines(connection(true, "connected"))).toBe(false);
    expect(asksRoutines(connection(true, "disconnected"))).toBe(false);
    expect(groupsOn(true)).toEqual([
      "commands",
      "bots",
      "apps",
      "tasks",
      "messages",
      "older",
      "files",
      "links",
      "settings",
    ]);
  });

  it("leaves routines out of the placeholder", () => {
    expect(SEARCH_WORDS.placeholderOnEngine).toBe(
      "Search bots, tasks, messages, files, links and settings",
    );
    expect(drawPalette(true)).toContain(
      'placeholder="Search bots, tasks, messages, files, links and settings"',
    );
  });

  it("finishes an empty result with no spinner left and no routines group", () => {
    const groups = settled(
      true,
      messagesFacts({ status: "done", reply: empty, listed: new Set(), each: null }),
    );
    expect(groups.some((group) => group.searching)).toBe(false);
    expect(groups.map((group) => group.id)).not.toContain("routines");
    const { status, announced } = said("kayak", groups, true);
    expect(status).toEqual(["No results for “kayak”."]);
    expect(announced).toBe("No results for “kayak”.");
  });

  it("keeps a routine's messages among the messages", () => {
    const hit: MessageHit = {
      sessionKey: "agent:ada:cron:inbox",
      sessionId: "s1",
      messageId: "m1",
      botId: "ada",
      role: "assistant",
      timestamp: 1,
      snippet: "Inbox tidied: 4 archived",
    };
    const reply = { ...empty, hits: [hit] };
    const messages = messagesFacts({ status: "done", reply, listed: new Set(), each: null });
    expect(messages.count).toBe(1);
    const { status, announced } = said("inbox", settled(true, messages), true);
    expect(status).toEqual([]);
    expect(announced).toBe("1 result: 1 message.");
  });

  it("offline, names the machine and not its address; reconnected, searches again without routines", () => {
    const offline = settled(true, messagesFacts({ status: "offline" }));
    const { status, announced } = said("kayak", offline, true, false);
    expect(status).toEqual([
      "No results for “kayak”.",
      "Messages and files weren't searched. Clawtrate isn't connected to this Mac.",
    ]);
    expect(announced).not.toContain(GATEWAY);
    expect(announced).not.toMatch(/routine/i);
    expect(SEARCH_WORDS.notConnectedOn("studio-mini")).toBe(
      "Messages and files weren't searched. Clawtrate isn't connected to studio-mini.",
    );

    // Reconnected: the search starts again, still without routines, and settles.
    expect(asksRoutines(connection(true, "connected"))).toBe(false);
    const searching = settled(true, messagesFacts({ status: "searching" }));
    expect(said("kayak", searching, true).status).toEqual([SEARCH_WORDS.searching]);
    const done = settled(
      true,
      messagesFacts({ status: "done", reply: empty, listed: new Set(), each: null }),
    );
    expect(said("kayak", done, true).status).toEqual(["No results for “kayak”."]);
  });

  it("still shows a real failure in another group, with its own Try again", () => {
    const failed = messagesFacts({
      status: "failed",
      error: "this Mac didn't answer in 8 seconds",
    });
    expect(failed.lines).toEqual([
      "Couldn't search messages: this Mac didn't answer in 8 seconds.",
    ]);
    expect(failed.tone).toBe("danger");
    expect(failed.actions).toEqual([
      { kind: "retry", key: "messages:retry", label: SEARCH_WORDS.tryAgain },
    ]);
    const { status, announced } = said("kayak", settled(true, failed), true);
    // Beside a group that failed, "No results" is not said.
    expect(status).toEqual([]);
    expect(announced).toBe("Messages couldn't be searched.");
    expect(announced).not.toMatch(/routine/i);
  });
});

describe("F-033: search on a gateway still searches routines", () => {
  it("asks for routines and keeps them in its placeholder", () => {
    expect(asksRoutines(connection(false, "connected"))).toBe(true);
    expect(groupsOn(false)).toContain("routines");
    expect(drawPalette(false)).toContain(
      'placeholder="Search bots, tasks, messages, files, links, routines and settings"',
    );
  });

  it("waits for routines, and offline names them with the gateway's address", () => {
    const groups = settled(
      false,
      messagesFacts({ status: "done", reply: empty, listed: new Set(), each: null }),
    );
    const routines = groups.find((group) => group.id === "routines")!;
    routines.searching = true;
    expect(said("kayak", groups, false).status).toEqual([SEARCH_WORDS.searching]);
    const offline = settled(false, messagesFacts({ status: "offline" }));
    expect(said("kayak", offline, false, false).status).toEqual([
      "No results for “kayak”.",
      `Messages, files and routines weren't searched: ${GATEWAY} isn't connected.`,
    ]);
  });

  it("F-033: before the engine's first welcome, offline names the machine, never the gateway (#2570)", () => {
    // Still connecting: the engine hasn't said it is one, but the host runs on it.
    const before = { ...initialState.connection, status: "connecting" as const };
    expect(before.engine).toBeUndefined();
    expect(searchPlace(before, true)).toBe("your computer");
    expect(searchPlace({ ...before, computer: "studio-mini" }, true)).toBe("studio-mini");
    // A gateway's host keeps the gateway's line.
    expect(searchPlace(before, false)).toBeUndefined();
    const status = searchStatus({
      query: "kayak",
      pending: false,
      groups: [],
      firstReply: null,
      discoveryFailed: false,
      connected: false,
      notSearched: "Messages and files",
      gatewayName: GATEWAY,
      where: searchPlace(before, true),
    });
    expect(status).toContain(
      "Messages and files weren't searched. Clawtrate isn't connected to your computer.",
    );
    expect(status.join(" ")).not.toContain(GATEWAY);
  });

  it("F-033: a bot's files not searched behind a stuck folder read are said so, with no other claim (#2570)", () => {
    expect(SEARCH_WORDS.filesUnsent("Pip")).toBe(
      "Pip's files weren't searched. Clawtrate was waiting for another folder.",
    );
  });
});
