// A key held since before the keyboard reached a button gives no permission and sends nothing out
// (#5578). Here a real browser turns the keydowns into clicks. One check goes through the cards of a
// chat; others cover the shortcut, a key held on from one button to the next, a release that never
// came, and a press by mouse, touch or a screen reader. The cards drawn inside another bot's chat,
// and the questions in dialogs, have theirs in their own specs. Each chat is made up: an engine's
// record as its client folds it (packages/engine-client/src/fold/transcript.ts), or a scene of the
// fixture. Every address is a stand-in at example.com.
import { expect, test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { AgentRequest } from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, NOW, openFixture, OTTO_DISK, repeatsAlone, settle, SIZES } from "./fixture.ts";
import { onEngine, OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

const AT = NOW.getTime();
const DESK = "desk@example.com";

/** Otto's turn waits for the person's answer to `request`, on the owner's own app. */
async function asks(
  page: Page,
  request: Pick<AgentRequest, "prompt" | "options" | "action"> & Partial<AgentRequest>,
): Promise<void> {
  const record: TaskRecord = {
    sequence: 5,
    task: { botId: "otto" } as TaskRecord["task"],
    messages: [],
    turns: [
      {
        id: "turn-1",
        taskId: TASK,
        messageId: "asked",
        status: "running",
        canSteer: false,
        stopRequested: false,
        createdAt: AT - 60_000,
        startedAt: AT - 59_000,
        endedAt: null,
        failureKind: null,
        failureMessage: null,
        resetsAt: null,
        stopReason: null,
        handed: true,
      },
    ],
    items: [],
    requests: [
      {
        id: "ask-1",
        taskId: TASK,
        turnId: "turn-1",
        kind: "approval",
        status: "open",
        answer: null,
        createdAt: AT - 50_000,
        ...request,
      },
    ],
    earlier: false,
    live: {},
  };
  await openFixture(page, OPEN);
  await onEngine(page);
  await page.evaluate(
    ({ task, folded }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: {
          ...state.connection,
          scopes: ["read", "operate", "manage", "owner"],
          canApprove: true,
        },
        transcripts: {
          ...state.transcripts,
          [task]: {
            ...state.transcripts[task]!,
            ...folded,
            sessionKey: task,
            runsOn: state.connection.computer,
          } as Transcript,
        },
      }));
    },
    { task: TASK, folded: transcriptOf(TASK, record, AT) },
  );
}

const scene = (page: Page, name: string) =>
  openFixture(page, `commands=show&scene=${name}`, "light");
const waits = (page: Page, name: string) =>
  openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on&waits=${name}`);

const command = (page: Page) =>
  asks(page, {
    prompt: "df -h /data",
    options: [
      { id: "accept", label: "Allow" },
      { id: "acceptForSession", label: "Always allow" },
      { id: "decline", label: "Decline" },
    ],
    action: { kind: "command", command: "df -h /data", exact: true },
  });
const mac = (page: Page) =>
  asks(page, {
    prompt: "Otto wants to use this Mac",
    options: [
      { id: "allow_once", label: "Allow for this task" },
      { id: "always_allow", label: "Always allow" },
    ],
    action: { kind: "access", computer: "consent" },
  });
const email = (page: Page) =>
  asks(page, {
    id: "mail-1",
    prompt: `Send this email from ${DESK}?`,
    options: [
      { id: "send", label: "Send" },
      { id: "decline", label: "Don't send" },
    ],
    action: {
      kind: "access",
      mail: {
        from: DESK,
        to: ["ferry@example.com"],
        cc: [],
        bcc: [],
        subject: "Disk report",
        body: "The disks are at 71%.",
        digest: "5f".repeat(32),
        state: "waiting",
      },
    },
  });
const draft = (page: Page) =>
  asks(page, {
    prompt: `Save gmail draft: ${DESK}`,
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    action: {
      kind: "access",
      draft: {
        from: DESK,
        to: ["ferry@example.com"],
        cc: [],
        subject: "Berths for Monday",
        body: "The quay is free from nine.",
      },
    },
  });
/** The form of "Always allow…", open. */
const form = async (page: Page) => {
  await scene(page, "approval-pending");
  await press(page, "Always allow…").click();
};
/** A save the gateway refused, with its two ways on. */
const refused = async (page: Page) => {
  await scene(page, "approval-refused");
  await press(page, "Always allow…").click();
  await press(page, "Allow and save").click();
  await expect(press(page, "Try again")).toBeVisible();
};

const press = (page: Page, name: string): Locator =>
  page.getByTestId("transcript").getByRole("button", { name, exact: true });
/** Each decision a card sent. */
const decided = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap((each) =>
      each.type === "resolveApproval" || each.type === "decideServiceWait" ? [each.decision] : [],
    ),
  );

for (const [where, name, open, decision] of [
  ["an approval", "Allow once", (page: Page) => scene(page, "approval-pending"), "allow-once"],
  ["an approval's form", "Allow and save", form, "allow-always"],
  ["a refused approval", "Try again", refused, "allow-always"],
  ["a refused approval", "Allow once instead", refused, "allow-once"],
  ["an engine's approval", "Allow once", command, "allow-once"],
  ["an engine's approval", "Always allow", command, "allow-always"],
  ["access to a Mac", "Allow for this task", mac, "allow-once"],
  ["access to a Mac", "Always allow", mac, "allow-always"],
  ["an email", "Send", email, "allow-once"],
  ["a draft", "Save draft", draft, "allow-once"],
  ["a reply in Slack", "Post", (page: Page) => waits(page, "reply"), "post"],
  ["a reply Slack was too busy for", "Try again", (page: Page) => waits(page, "again"), "again"],
  ["a late message", "Answer", (page: Page) => waits(page, "late"), "answer"],
] as const)
  test(`#5578: a held Enter or Space never presses ${name} on ${where}, and a new press does at once`, async ({
    page,
  }) => {
    await open(page);
    const button = press(page, name);
    await expect(button).toBeEnabled();
    const before = await decided(page);
    for (const key of ["Enter", " "] as const) {
      await button.focus();
      await repeatsAlone(page, key);
      await settle(page);
      expect(await decided(page), `${key === " " ? "Space" : key} held`).toEqual(before);
      await expect(button).toBeFocused();
    }
    await page.keyboard.press("Enter");
    await expect.poll(() => decided(page)).toEqual([...before, decision]);
  });

for (const [where, open, at, decision] of [
  ["an approval", (page: Page) => scene(page, "approval-pending"), "Deny", "allow-once"],
  ["an approval's form", form, "Back", "allow-always"],
  ["a draft", draft, "Don't save", "allow-once"],
] as const)
  test(`#5578: held Cmd/Ctrl+Enter allows nothing on ${where}, and a new one does at once`, async ({
    page,
  }) => {
    await open(page);
    await expect(press(page, at)).toBeEnabled();
    await press(page, at).focus();
    await repeatsAlone(page, "Enter", true);
    await settle(page);
    expect(await decided(page)).toEqual([]);
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect.poll(() => decided(page)).toEqual([decision]);
  });

test("#5578: a held Enter or Space doesn't press Deny either, and a new press does", async ({
  page,
}) => {
  await scene(page, "approval-pending");
  await press(page, "Deny").focus();
  for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
  await settle(page);
  expect(await decided(page)).toEqual([]);
  await page.keyboard.press("Enter");
  await expect.poll(() => decided(page)).toEqual(["deny"]);
});

test("#5578: a held Enter or Space opens no fold, and a new Space does", async ({ page }) => {
  await scene(page, "approval-pending");
  const fold = page.getByTestId("transcript").locator(".request-full");
  const open = () => fold.evaluate((each) => (each as HTMLDetailsElement).open);
  const before = await open();
  await fold.locator(":scope > summary").focus();
  for (const key of ["Enter", " "] as const) {
    await repeatsAlone(page, key);
    await settle(page);
    expect(await open()).toBe(before);
  }
  await page.keyboard.press("Space");
  await expect.poll(open).toBe(!before);
});

test("#5578: Enter held on after Always allow… opened its form doesn't press Allow and save there", async ({
  page,
}) => {
  await scene(page, "approval-pending");
  await press(page, "Always allow…").focus();
  await page.keyboard.down("Enter");
  // The form puts the keyboard on its own yes, with the key still down.
  await expect(press(page, "Allow and save")).toBeFocused();
  for (let count = 0; count < 3; count++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await settle(page);
  expect(await decided(page)).toEqual([]);
  await expect(press(page, "Allow and save")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => decided(page)).toEqual(["allow-always"]);
});

test("#5578: Space that went down elsewhere and is let go on Allow once allows nothing", async ({
  page,
}) => {
  await scene(page, "approval-pending");
  await press(page, "Deny").focus();
  await page.keyboard.down("Space");
  await press(page, "Allow once").focus();
  for (let count = 0; count < 3; count++) await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  await settle(page);
  expect(await decided(page)).toEqual([]);
  await page.keyboard.press("Space");
  await expect.poll(() => decided(page)).toEqual(["allow-once"]);
});

test("#5578: a new Enter allows at once, also when the last one's release was never seen", async ({
  page,
}) => {
  await scene(page, "approval-pending");
  const cdp = await page.context().newCDPSession(page);
  const down = () =>
    cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      text: "\r",
    });
  await page.getByTestId("transcript").focus();
  await down();
  await press(page, "Allow once").focus();
  await down();
  await expect.poll(() => decided(page)).toEqual(["allow-once"]);
});

for (const by of ["mouse", "touch", "screen reader"] as const)
  test(`#5578: with Enter still held on Allow once, a press by ${by} allows at once`, async ({
    page,
  }) => {
    await scene(page, "approval-pending");
    const allow = press(page, "Allow once");
    await page.getByTestId("transcript").focus();
    await page.keyboard.down("Enter");
    await allow.focus();
    for (let count = 0; count < 3; count++) await page.keyboard.down("Enter");
    await settle(page);
    expect(await decided(page)).toEqual([]);
    if (by === "mouse") await allow.click();
    else if (by === "touch") {
      const box = (await allow.boundingBox())!;
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at] });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    // A screen reader presses with a click alone: no pointer or key goes down before it.
    else await allow.dispatchEvent("click");
    await expect.poll(() => decided(page)).toEqual(["allow-once"]);
  });
