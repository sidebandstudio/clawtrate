// #637: a system event the gateway woke a task with, in the mounted conversation, fed to the
// fixture as the host's next snapshot would bring it. On a gateway that writes the event as its
// own row (OpenClaw 2026.11.10) the row is the gateway's quiet line, its text one step away, at
// 1440 and phone width in both themes; the bot's answer after it is the bot's. The row has the
// fields a development instance of 2026.11.10 returned; every name and text is invented. The
// gateway's notice that a task changed (#1061) has the fields a development instance of 2026.10.6
// returned.
import { test, type Page } from "@playwright/test";
import { mapHistory, type ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
/** Otto's task the fixture opens. */
const KEY = "agent:otto:disk-space";
const EPOCH = NOW.getTime() - 120_000;
const EVENT =
  "Exec completed (5e1f9a3b, code 0, 41s):\nremoved 1,204 cache files\nfreed 12.4 GB in /var/cache/builds";

const rows = [
  {
    role: "user",
    timestamp: EPOCH,
    content: "Clear the build cache in the background and tell me when it's done.",
    __openclaw: { id: "ask-1" },
  },
  {
    role: "assistant",
    timestamp: EPOCH + 2_000,
    content: [{ type: "text", text: "Started. I'll tell you when it finishes." }],
    api: "openai-completions",
    provider: "scripted",
    model: "dev-1",
    __openclaw: { id: "reply-1", runId: "run-1" },
  },
  // The event as `chat.history` returns it on 2026.11.10.
  {
    role: "user",
    timestamp: EPOCH + 60_000,
    content: EVENT,
    idempotencyKey: "event-key-1",
    provenance: { kind: "internal_system", sourceTool: "exec" },
    __openclaw: {
      senderIsOwner: false,
      transport: { channel: "webchat", messageId: "event-key-1" },
      id: "event-1",
      idempotencyKey: "event-key-1",
      seq: 3,
    },
  },
  {
    role: "assistant",
    timestamp: EPOCH + 62_000,
    content: [{ type: "text", text: "The cache is clear: 12.4 GB freed." }],
    api: "openai-completions",
    provider: "scripted",
    model: "dev-1",
    __openclaw: { id: "reply-2", runId: "run-2" },
  },
];

type Fixture = {
  clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
};

/** The gateway's notice that a task changed, as OpenClaw 2026.10.6 stores it (#1061). */
const NOTICE =
  'Session "agent:otto:backup-check" changed (other actor). Reconcile before acting: session_status sessionKey "agent:otto:backup-check" changesSince 4.';
const noticeRows = [
  ...rows.slice(0, 2),
  {
    role: "user",
    timestamp: EPOCH + 60_000,
    content: NOTICE,
    idempotencyKey: "run-2:user",
    provenance: { kind: "internal_system", sourceTool: "session" },
    __openclaw: {
      senderIsOwner: false,
      transport: { channel: "webchat", messageId: "occurrence-1" },
      id: "notice-1",
      idempotencyKey: "run-2:user",
      seq: 3,
    },
  },
];

/** Otto's task's history as the host's next snapshot would have it. */
async function woken(page: Page, items = mapHistory(rows, { gatewayEvents: true })) {
  await page.evaluate(
    ({ items, key }) => {
      (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: { ...state.transcripts[key]!, items, live: null, runs: [], outbox: [] },
        },
      }));
    },
    { items, key: KEY },
  );
  await settle(page);
}

const line = (page: Page) => page.getByTestId("gateway-event");

for (const size of [WIDE, PHONE]) {
  for (const theme of THEMES) {
    test.describe(`gateway event ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#637: a woken task's system event is the gateway's quiet line with its text one step away, never the person's bubble, and matches its baselines", async ({
        page,
      }) => {
        await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&panel=closed`, theme);
        await woken(page);
        await expect(line(page)).toBeVisible();
        await expect(
          page.getByTestId("transcript").locator(".msg").filter({ hasText: "5e1f9a3b" }),
        ).toHaveCount(0);
        await settle(page);
        await expect(page).toHaveScreenshot(`gateway-event-${theme}-${size.name}.png`);
        await line(page).getByText("Text that came with it").click();
        await expect(line(page).getByText(/^Exec completed \(5e1f9a3b/)).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`gateway-event-open-${theme}-${size.name}.png`);
      });
    });
  }
}

for (const size of [WIDE, PHONE]) {
  for (const theme of THEMES) {
    test.describe(`session notice ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#1061: the gateway's notice that a task changed is its quiet line on 2026.10.6, its words one step away as the gateway's own, never a bubble, and matches its baselines", async ({
        page,
      }) => {
        await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&panel=closed`, theme);
        await woken(page, mapHistory(noticeRows));
        await expect(line(page)).toBeVisible();
        await expect(
          page.getByTestId("transcript").locator(".msg").filter({ hasText: "other actor" }),
        ).toHaveCount(0);
        await line(page).getByText("Text that came with it").click();
        await expect(
          line(page).getByText("OpenClaw's own notice to the bot that another task changed."),
        ).toBeVisible();
        await expect(line(page).getByText(NOTICE)).toBeVisible();
        await settle(page);
        await expect(page).toHaveScreenshot(`session-notice-open-${theme}-${size.name}.png`);
      });
    });
  }
}
