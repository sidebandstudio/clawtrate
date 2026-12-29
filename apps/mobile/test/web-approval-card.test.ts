// What a request is for, on the iPhone's card. To open a web page or to search the web (#4904): the
// card names the site and shows the address, whole in Details, and keeps it once answered. To run a
// command (#4918): the card shows its start while it waits, under what the bot says it is for (#5255).
// The card is the engine client's own fold of a made-up request.
import { initialState, type ApprovalDecision } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRequest, RequestAction } from "../../../packages/engine/src/wire/frames.ts";
import { approvalCard, optionFor } from "../../../packages/engine-client/src/fold/cards.ts";
import { ApprovalCard } from "../src/components/ApprovalCard.tsx";
import type * as MobileRuntime from "../src/runtime.ts";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

const { runtime } = vi.hoisted(() => ({ runtime: vi.fn() }));
vi.mock("react-native", async () => {
  const { createElement, forwardRef } = await import("react");
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    Pressable: forwardRef<unknown, object>((props, ref) =>
      createElement("Pressable", { ...props, ref }),
    ),
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibilityWithOptions: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("expo-haptics", () => ({
  notificationAsync: async () => {},
  NotificationFeedbackType: { Success: "success", Warning: "warning" },
}));
vi.mock("../src/host/index.ts", () => ({}));
// Only the question card, whose frame these cards share, draws Markdown.
vi.mock("../src/components/Markdown.tsx", () => ({}));
vi.mock("../src/runtime.ts", async (load) => ({
  ...(await load<typeof MobileRuntime>()),
  useRuntime: runtime,
}));

const OPENED = { gatewayId: "engine-1", target: 1 };
const BOT = { id: "wren", name: "Wren" } as Parameters<typeof ApprovalCard>[0]["bot"];

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
});

/** The card for a request of a tool or for another action, and the text of a part by its test id. */
async function drawn(
  asks: string | RequestAction | null,
  prompt: string,
  answered = false,
  redact = (text: string) => text,
  more: Partial<AgentRequest> = {},
) {
  const request: AgentRequest = {
    id: "a1",
    turnId: "turn-1",
    taskId: "t1",
    kind: "approval",
    prompt,
    ...(asks && {
      action: typeof asks === "string" ? { kind: "tool", tool: asks, exact: true } : asks,
    }),
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    status: answered ? "answered" : "open",
    answer: answered ? { optionId: "allow_once" } : null,
    createdAt: 1,
    ...more,
  };
  const sent: (string | undefined)[] = [];
  const installs: (true | undefined)[] = [];
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    ...OPENED,
    engine: true as const,
    canApprove: true,
    canManage: true,
  };
  runtime.mockReturnValue({
    client: {
      store: {
        get: () => ({
          ...initialState,
          connection,
          discovery: { ...initialState.discovery, tasksRead: OPENED },
        }),
      },
    },
    send: async (command: { decision: ApprovalDecision; installClawtrate?: true }) => {
      sent.push(optionFor(request, command.decision));
      installs.push(command.installClawtrate);
    },
    redact,
    redactExcerpt: (text: string) => redact(text).replace(/made-up-\w*$/u, "[hidden]"),
  });
  await act(async () => {
    view = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(ApprovalCard, {
          card: approvalCard(request, "wren"),
          bot: BOT,
          taskKey: "t1",
          opened: OPENED,
          enabled: true,
          connection,
        }),
      ),
    );
  });
  const named = (id: string) =>
    view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
  return {
    text: (id: string) => named(id).map((node) => [node.props.children].flat().join(""))[0],
    /** The lines the system says it drew of a part. */
    laidOut: (id: string, lines: string[]) =>
      act(async () =>
        named(id)[0]!.props.onTextLayout?.({
          nativeEvent: { lines: lines.map((text) => ({ text })) },
        }),
      ),
    most: (id: string) => named(id)[0]?.props.numberOfLines,
    colour: (id: string) => Object.assign({}, ...[named(id)[0]?.props.style].flat()).color,
    /** Which of `ids` the card draws, top to bottom. */
    order: (...ids: string[]) =>
      view!.root
        .findAll((node) => typeof node.type === "string" && ids.includes(node.props.testID))
        .map((node) => node.props.testID as string),
    label: (id: string) => named(id)[0]?.props.accessibilityLabel,
    press: (id: string) => act(async () => named(id)[0]!.props.onPress({ nativeEvent: {} })),
    /** The engine's own option for each answer pressed. */
    sent,
    installs,
    details: () =>
      act(async () => named("approval-details")[0]!.props.onPress({ nativeEvent: {} })),
  };
}

describe("#7173: how long a bot may use the Mac", () => {
  const prompt = "Wren wants to use this Mac";
  const mac: RequestAction = { kind: "access", computer: "consent" };
  const once = { id: "allow_once", label: "Allow for this task" };
  const always = { id: "always_allow", label: "Always allow" };
  const run = { id: "allow_run", label: "Allow for this run" };
  const no = { id: "decline", label: "Don't allow" };
  const BUTTONS = ["approval-run", "approval-approve", "approval-always", "approval-deny"];
  const answered = (optionId: string, more: Partial<AgentRequest> = {}) =>
    drawn(mac, prompt, true, undefined, {
      options: [run, once, always, no],
      answer: { optionId },
      ...more,
    });

  it("#7173: each button says how long the engine's answer lasts", async () => {
    const options = [run, once, always, no];
    const card = await drawn(mac, prompt, false, undefined, { options });
    expect(card.text("approval-title")).toBe("Wren wants to use the computer it runs on");
    expect(card.order(...BUTTONS)).toEqual(BUTTONS);
    for (const [at, { id, label }] of options.entries()) {
      expect(card.label(BUTTONS[at]!)).toBe(label);
      await card.press(BUTTONS[at]!);
      expect(card.sent.at(-1)).toBe(id);
    }
  });

  it("#7173: an engine without an answer for one run offers the task by its name", async () => {
    const options = [once, always, no];
    const card = await drawn(mac, prompt, false, undefined, { options });
    expect(card.order(...BUTTONS)).toEqual(BUTTONS.slice(1));
    expect(card.label("approval-approve")).toBe("Allow for this task");
  });

  it("#7173: a yes that can only last for the run says so", async () => {
    const options = [{ ...once, label: "Allow" }, no];
    const card = await drawn(mac, prompt, false, undefined, { options });
    expect(card.order(...BUTTONS)).toEqual(["approval-approve", "approval-deny"]);
    expect(card.label("approval-approve")).toBe("Allow for this run");
  });

  it("#7173: once answered, the card says how long it was allowed", async () => {
    for (const [id, long] of [
      ["allow_run", "for this run"],
      ["allow_once", "for this task"],
      ["always_allow", "in every task"],
    ] as const) {
      const card = await answered(id);
      expect(card.label("approval-folded")).toBe(
        `Allowed. Wren was allowed in Clawtrate to use the computer it runs on ${long}.`,
      );
    }
  });

  it("#7173: a yes the engine is still checking doesn't read as given", async () => {
    const card = await drawn({ ...mac, macAccess: "checking" }, prompt, true);
    expect(card.label("approval-folded")).toBe(
      "Answered. Wren wants to use the computer it runs on",
    );
  });

  it("#7173: a yes that installs Clawtrate says so first and goes with it, a no without", async () => {
    const options = [run, once, always, no];
    const card = await drawn({ ...mac, installClawtrate: true }, prompt, false, undefined, {
      options,
    });
    expect(card.text("approval-reason")).toBe(
      "Allow installs Clawtrate on the computer it runs on.",
    );
    for (const button of BUTTONS) await card.press(button);
    expect(card.installs).toEqual([true, true, true, undefined]);
  });

  it("#7173: installing again says who has the Mac already, and offers Allow and Stop", async () => {
    const card = await drawn(
      { ...mac, installClawtrate: true, reinstallFor: "Wren" },
      prompt,
      false,
      undefined,
      {
        options: [
          { ...once, label: "Allow" },
          { ...no, label: "Stop" },
        ],
      },
    );
    expect(card.text("approval-reason")).toMatch(/^Wren can already see .* installs Clawtrate/);
    expect(card.label("approval-approve")).toBe("Allow");
    expect(card.label("approval-deny")).toBe("Stop");
    await card.press("approval-approve");
    expect(card.installs).toEqual([true]);
  });

  it("#7173: a blocked Mac offers another look, not a permission", async () => {
    const locked: RequestAction = { kind: "access", macBlocked: "locked" };
    const card = await drawn(locked, "This Mac is locked");
    expect(card.text("approval-title")).toBe("The computer it runs on is locked");
    expect(card.label("approval-approve")).toBe("Check again");
    expect(card.label("approval-deny")).toBe("Not now");
    const then = await drawn(locked, "This Mac is locked", true);
    expect(then.label("approval-folded")).toBe(
      "Checked again. The computer it runs on was locked when Wren asked to use it.",
    );
  });

  it("#7173: a macOS permission is opened in Settings on that computer, not allowed here", async () => {
    const card = await drawn(
      { kind: "access", computer: "recording" },
      "Allow Screen Recording for Clawtrate",
    );
    expect(card.text("approval-title")).toBe("Allow Screen Recording for Clawtrate");
    expect(card.label("approval-approve")).toBe("Open Settings on the computer it runs on");
  });
});

describe("#7166: what a bot asks to send on iPhone", () => {
  const prompt = "Start a new task of its own: Garden";

  it("#7166: a request with only text shows the whole first message before Allow", async () => {
    const text = "Garden\n\nCount the ferns by the pond.";
    const card = await drawn(null, prompt, false, undefined, { text });
    expect(card.text("approval-detail")).toBe(text);
    expect(card.most("approval-detail")).toBeUndefined();
    expect(
      card.order("approval-title", "approval-detail", "approval-details", "approval-approve"),
    ).toEqual(["approval-title", "approval-detail", "approval-approve"]);
  });

  it("#7166: a message sent with files appears once with its original line breaks", async () => {
    const text = "Count the ferns.\nThen the reeds.";
    const card = await drawn(
      null,
      "Message Fern with 1 file: Count the ferns. Then the reeds.",
      false,
      undefined,
      {
        text,
        toBot: {},
        files: [{ name: "notes.txt", size: 12 }],
      },
    );
    expect(card.text("approval-title")).toBe("Message Fern with 1 file");
    expect(card.text("approval-detail")).toBe(text);
    expect(card.order("file-name", "approval-detail")).toEqual(["file-name", "approval-detail"]);
  });

  it("#7166: a long message opens with Details and warns about hidden and cut text before Allow", async () => {
    const hide = (text: string) => text.replaceAll("made-up-key", "[hidden]");
    const text = "Count \u202Eall made-up-key " + "ferns ".repeat(100) + "made-up-key.";
    const card = await drawn(null, prompt, false, hide, {
      text,
      textCut: true,
    });
    expect(card.text("approval-detail")).toMatch(
      /^Count \[U\+202E\]all \[hidden\] (ferns )*\w*…$/u,
    );
    expect(card.text("approval-hidden")).toContain("such as [U+202E]");
    expect(card.text("approval-cut")).toBe("Only its first 20,000 characters are shown.");
    const parts = [
      "approval-detail",
      "approval-hidden",
      "approval-cut",
      "approval-details",
      "approval-approve",
    ];
    expect(card.order(...parts)).toEqual(parts);
    await card.details();
    expect(card.text("approval-detail")).toBe(hide(text).replace("\u202E", "[U+202E]"));
    expect(card.most("approval-detail")).toBeUndefined();
    expect(card.order("approval-details", "approval-detail", "approval-approve")).toEqual([
      "approval-details",
      "approval-detail",
      "approval-approve",
    ]);
  });

  it("#7166: a text cut inside a secret doesn't show the secret's first part", async () => {
    const text = `${"ferns ".repeat(50)}made-up-k`;
    const card = await drawn(null, prompt, false, undefined, { text, textCut: true });
    await card.details();
    expect(card.text("approval-detail")).toBe(`${"ferns ".repeat(50)}[hidden]`);
  });

  it("#7166: a text of only spaces and line breaks says that it is blank", async () => {
    const card = await drawn(null, prompt, false, undefined, { text: " \t\n" });
    expect(card.text("approval-detail")).toBe("The text is blank.");
  });

  it("#7166: the same Details button opens both the call and the message", async () => {
    const text = "Check the beds. ".repeat(100);
    const card = await drawn("Skill", "Skill: water", false, undefined, { text });
    await card.details();
    expect(card.text("approval-detail")).toBe(text);
    expect(card.text("approval-call")).toBe("Skill: water");
    expect(card.order("approval-details")).toEqual(["approval-details"]);
  });
});

describe("#4904: a web request on iPhone", () => {
  const LONG = `https://example.com/${"a".repeat(400)}/end`;
  const CUT = /^https:\/\/example\.com\/a+…a+\/end$/u;

  it("#4904: the card names the site and shows the address, a long one whole in Details", async () => {
    const card = await drawn("WebFetch", `WebFetch: ${LONG}`);
    expect(card.text("approval-title")).toBe("Open example.com");
    expect(card.text("approval-asked")).toMatch(CUT);
    expect(card.text("approval-call")).toBeUndefined();
    await card.details();
    expect(card.text("approval-call")).toBe(LONG);
  });

  it("#4918: a credential this phone holds is hidden before a long address is cut", async () => {
    const key = "made-up-key-".repeat(20);
    const hide = (text: string) => text.replaceAll(key, "[hidden]");
    const address = `https://example.com/${"a".repeat(200)}?key=${key}`;
    const card = await drawn("WebFetch", `WebFetch: ${address}`, false, hide);
    expect(card.text("approval-asked")).toMatch(/^https:\/\/example\.com\/a+…a+\?key=\[hidden\]$/u);
  });

  it("#4904: beside one site's name, Always allow says it allows any", async () => {
    const page = await drawn("WebFetch", "WebFetch: https://example.com");
    expect(page.label("approval-always")).toBe("Always allow any site");
    const search = await drawn("WebSearch", "WebSearch: tall beans");
    expect(search.label("approval-always")).toBe("Always allow");
  });

  it("#4904: once answered it keeps the address", async () => {
    expect((await drawn("WebFetch", `WebFetch: ${LONG}`, true)).text("approval-call")).toMatch(CUT);
  });

  it("#4904: a search shows its words, and any other tool's call stays behind Details", async () => {
    const search = await drawn("WebSearch", "WebSearch: tall beans");
    expect(search.text("approval-title")).toBe("Search the web");
    expect(search.text("approval-asked")).toBe("tall beans");
    const skill = await drawn("Skill", "Skill: water");
    expect(skill.text("approval-asked")).toBeUndefined();
    await skill.details();
    expect(skill.text("approval-call")).toBe("Skill: water");
  });
});

describe("#4918: a command on iPhone", () => {
  const runs = (command: string, reason?: string): RequestAction => ({
    kind: "command",
    command,
    ...(reason && { reason }),
  });

  it("#4918: the card shows the command under the bot's description, three lines at most, and all of it in Details", async () => {
    const command = `sort -u ${"beds.csv ".repeat(200)}`.trim();
    const card = await drawn(runs(command, "Sorts the beds."), command);
    expect(card.text("approval-title")).toBe("Run a command");
    expect(card.text("approval-asked")).toMatch(/^sort -u beds\.csv [^…]*…$/u);
    expect(card.most("approval-asked")).toBe(3);
    expect(card.text("approval-reason")).toBe("Sorts the beds.");
    expect(card.text("approval-call")).toBeUndefined();
    await card.details();
    expect(card.text("approval-call")).toBe(command);
    expect(card.most("approval-call")).toBeUndefined();
  });

  it("#4918: a cut that falls at a line break gets its mark, and a command that fits none", async () => {
    const card = await drawn(runs("sort beds.csv\nuniq\nwc"), "Count the beds");
    await card.laidOut("approval-asked", ["sort ", "beds.csv\n", "uniq\n"]);
    expect(card.text("approval-asked")).toBe("sort beds.csv\nuniq…");
    const short = await drawn(runs("sort beds.csv\nuniq\nwc"), "Count the beds");
    await short.laidOut("approval-asked", ["sort beds.csv\n", "uniq\n", "wc"]);
    expect(short.text("approval-asked")).toBe("sort beds.csv\nuniq\nwc");
  });

  it("#4918: a credential this phone holds is hidden and a character that doesn't show is its code, on the card and in Details", async () => {
    const hide = (text: string) => text.replaceAll("made-up-key", "•••");
    const command = "water --key made-up-key \u202Eall";
    const card = await drawn(runs(command), command, false, hide);
    expect(card.text("approval-asked")).toBe("water --key ••• [U+202E]all");
    await card.details();
    expect(card.text("approval-call")).toBe("water --key ••• [U+202E]all");
  });

  it("#5080: a waiting command keeps its line breaks, and what hides is written out", async () => {
    const command = "sort beds.csv\nuniq \u202Eall";
    const card = await drawn(runs(command), command);
    expect(card.text("approval-asked")).toBe("sort beds.csv\nuniq [U+202E]all");
    await card.details();
    expect(card.text("approval-call")).toBe("sort beds.csv\nuniq [U+202E]all");
  });

  it("#4918: once answered the card is as it was, and a file change shows no command", async () => {
    const command = "sort beds.csv\nuniq \u202Eall";
    const answered = await drawn(runs(command), "Count the beds", true);
    expect(answered.text("approval-asked")).toBeUndefined();
    expect(answered.text("approval-call")).toBe(command);
    const change = await drawn({ kind: "file_change", paths: ["beds.csv"] }, "Write: beds.csv");
    expect(change.text("approval-asked")).toBeUndefined();
  });
});

describe("#5255: what a command is for, on iPhone", () => {
  const COMMAND = "df -h /srv";
  const REASON = "To see how full the disks are.";
  const LONG = `${REASON}${" It goes disk by disk, so nothing is missed.".repeat(20)}`;
  const PARTS = ["approval-title", "approval-reason", "approval-asked", "approval-approve"];
  const runs = (reason?: string): RequestAction => ({
    kind: "command",
    command: COMMAND,
    ...(reason && { reason }),
  });
  const { c } = themeFor("dark");

  it("#5255: a command's card says what it is for first, in the text's own colour, then shows the command", async () => {
    const card = await drawn(runs(REASON), `${REASON}\n${COMMAND}`);
    expect(card.order(...PARTS)).toEqual(PARTS);
    expect(card.colour("approval-reason")).toBe(c.text);
  });

  it("#5255: a website's card and a file change's card keep the reason under what they ask", async () => {
    const address = "https://example.com/beds";
    const web: RequestAction = { kind: "tool", tool: "WebFetch", exact: true, reason: REASON };
    const page = await drawn(web, `WebFetch: ${address}`);
    expect(page.order(...PARTS)).toEqual([
      "approval-title",
      "approval-asked",
      "approval-reason",
      "approval-approve",
    ]);
    expect(page.colour("approval-reason")).toBe(c["text-muted"]);
    const files: RequestAction = { kind: "file_change", paths: ["beds.csv"], reason: REASON };
    const change = await drawn(files, "Write: beds.csv");
    expect(change.order(...PARTS, "approval-details")).toEqual([
      "approval-title",
      "approval-reason",
      "approval-details",
      "approval-approve",
    ]);
    expect(change.colour("approval-reason")).toBe(c["text-muted"]);
    // Only a command's card moves it.
    expect((await drawn(runs(REASON), COMMAND)).order(...PARTS)).toEqual(PARTS);
  });

  it("#5255: a command without a reason shows the command under its title, and Details only the call", async () => {
    const card = await drawn(runs(), COMMAND);
    expect(card.order(...PARTS)).toEqual(["approval-title", "approval-asked", "approval-approve"]);
    await card.details();
    expect(card.text("approval-reason-whole")).toBeUndefined();
    expect(card.text("approval-call")).toBe(COMMAND);
    // With one, the reason leads.
    expect((await drawn(runs(REASON), COMMAND)).order(...PARTS)).toEqual(PARTS);
  });

  it("#5255: a long reason is cut after three lines, and Details has all of it", async () => {
    const card = await drawn(runs(LONG), `${LONG}\n${COMMAND}`);
    expect(card.most("approval-reason")).toBe(3);
    expect(card.text("approval-reason-whole")).toBeUndefined();
    await card.details();
    expect(card.text("approval-reason-whole")).toBe(LONG);
    expect(card.most("approval-reason-whole")).toBeUndefined();
    expect(card.text("approval-call")).toBe(COMMAND);
  });
});

describe("#4187: what a yes does to the person's connected accounts", () => {
  const COMMAND = { kind: "command", command: "ls" } as const;
  const as = (text: string) => text;

  it("#4187: the card says that a yes closes them for the chat, and once they are closed, that they are", async () => {
    const yes = await drawn({ ...COMMAND, closesAccounts: true }, "ls");
    expect(yes.text("approval-ends")).toBe(
      "If you allow this, Wren can't use your accounts in this chat any more.",
    );
    const closed = await drawn(COMMAND, "ls", false, as, { accountsClosed: true });
    expect(closed.text("approval-ends")).toBe("This chat can't use your accounts any more.");
    expect((await drawn(COMMAND, "ls")).text("approval-ends")).toBeUndefined();
  });
});
