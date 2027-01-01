// An email a bot asks to send, on the engine (#4108): the exact email in one card, and each state
// the engine records for it, at 1440 and at phone width, dark then light. The transcript is the
// engine client's fold of a made-up record (packages/engine-client/src/fold/transcript.ts). Send is
// offered to the owner's own app and to a device the engine says may send, and its press names the
// email the card shows; any other device sees who can send it, with Don't send alone. Every address
// is a stand-in at example.com. An email's files (#4176) are listed under it, each by its whole name
// and size, and open beside the chat while the engine keeps its copy; their bytes are the fixture's
// made-up samples (`MAIL_FILE_TEXTS`).
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type {
  AgentRequest,
  MailSend,
  Message,
  Turn,
  WorkItem,
} from "../packages/engine/src/wire/frames.ts";
import type { TaskRecord } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  openRunActions,
  picture,
  pressRowSettled,
  SIZES,
} from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const AT = NOW.getTime();
const FROM = "desk@example.com";

const MAIL: MailSend = {
  from: FROM,
  to: ["ferry@example.com"],
  cc: ["dock@example.com"],
  bcc: ["keeper@example.com"],
  subject: "Disk report for the week",
  body: "Hi,\n\nThe disks on the rack are at 71% after Tuesday's cleanup. The next check is on Monday.\n\nOtto",
  digest: "5f".repeat(32),
  state: "waiting",
};

type Says = Pick<AgentRequest, "you" | "canAnswer">;

/** Otto's record of one turn that asks to send `mail`, its card as `status` and `state` say. */
function record(
  status: string,
  state: MailSend["state"],
  answer: unknown = null,
  mail: MailSend = MAIL,
  says: Says = {},
): TaskRecord {
  const running = state === "waiting" || state === "sending";
  const turn: Turn = {
    id: "turn-1",
    taskId: TASK,
    messageId: "asked",
    status: running && status !== "closed" ? "running" : "finished",
    canSteer: false,
    stopRequested: false,
    createdAt: AT - 60_000,
    startedAt: AT - 59_000,
    endedAt: running && status !== "closed" ? null : AT - 30_000,
    failureKind: null,
    failureMessage: null,
    resetsAt: null,
    stopReason: null,
    handed: true,
  };
  const asked: Message = {
    id: "asked",
    taskId: TASK,
    role: "person",
    text: "Send this week's disk report to the ferry office.",
    status: "whole",
    turnId: null,
    fromBot: null,
    commandId: null,
    file: null,
    files: [],
    links: [],
    checkInId: null,
    line: null,
    reactions: [],
    createdAt: AT - 60_000,
    ordinal: 1,
  };
  return {
    sequence: 5,
    task: null,
    messages: [asked],
    turns: [turn],
    items: [],
    requests: [
      {
        id: "mail-1",
        taskId: TASK,
        turnId: turn.id,
        kind: "approval",
        prompt: `Send this email from ${FROM}?`,
        options: [
          { id: "send", label: "Send" },
          { id: "decline", label: "Don't send" },
        ],
        status,
        answer,
        createdAt: AT - 50_000,
        action: {
          kind: "access",
          mail: { ...mail, state, ...(state === "sent" && { sentAt: AT - 40_000 }) },
        },
        ...(answer === null ? {} : { answeredAt: AT - 45_000 }),
        ...says,
      },
    ],
    earlier: false,
    live: {},
  };
}

/**
 * The task as the engine folds `held`, on a connection with `scopes`, to an engine on `computer`
 * as the app names it: "this Mac" to its owner, its name to a paired device.
 */
async function show(
  page: Page,
  held: TaskRecord,
  scopes: string[],
  theme: "dark" | "light",
  computer = scopes.includes("owner") ? "this Mac" : "Studio",
) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await fold(page, held, scopes, computer);
  return page.getByTestId("transcript").getByTestId("mail-card");
}

/** The task as the engine folds `held` now, as `show` has it. */
async function fold(page: Page, held: TaskRecord, scopes: string[], computer = "this Mac") {
  const folded = transcriptOf(TASK, { ...held, task: { botId: "otto" } as TaskRecord["task"] }, AT);
  await page.evaluate(
    ({ task, folded, scopes, computer }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: {
          ...state.connection,
          scopes,
          computer,
          canApprove: scopes.includes("operate"),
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
    { task: TASK, folded, scopes, computer },
  );
}

/** An email to more people than one line beside To holds, even at 1440. */
const MANY: MailSend = {
  ...MAIL,
  to: [
    "ferry@example.com",
    "harbour.office@example.com",
    "night.watch@example.com",
    "pier.four@example.com",
    "lock.keeper@example.com",
    "tide.tables@example.com",
    "south.quay@example.com",
    "boat.yard@example.com",
    "signal.tower@example.com",
    "cargo.desk@example.com",
  ],
  cc: ["dock@example.com"],
  bcc: [],
};

/** The files that go with the email: a table, notes under a long name, and an archive with no preview. */
const FILES: NonNullable<MailSend["files"]> = [
  {
    id: "mail-file-racks",
    name: "Disk use by rack.csv",
    type: "text/csv",
    size: 1_240,
    hash: "a1".repeat(32),
  },
  {
    id: "mail-file-notes",
    name: "Notes from Tuesday's cleanup of the racks, with what went to the archive and what comes next.txt",
    type: "text/plain",
    size: 860,
    hash: "b2".repeat(32),
  },
  {
    id: "mail-file-photos",
    name: "Rack photos.zip",
    type: "application/zip",
    size: 3_276_800,
    hash: "c3".repeat(32),
  },
];
const WITH_FILES: MailSend = { ...MAIL, files: FILES };

const OWNER = ["read", "operate", "manage", "owner"];
const DEVICE = ["read", "operate", "manage"];
const MAY_DECLINE = { answer: false, decline: true };

/** The same turn as the engine sends it to anyone but the person whose account the email is from. */
function others(mailState: NonNullable<AgentRequest["mailState"]>): TaskRecord {
  const held = record("answered", mailState, { optionId: "allow_once" });
  const { action: _action, ...request } = held.requests[0]!;
  const prompt = "Noor was asked about an email.";
  const options = [{ id: "decline", label: "Don't send" }];
  return { ...held, requests: [{ ...request, prompt, options, mailState }] };
}

const STATES = [
  {
    name: "waiting",
    held: () => record("open", "waiting"),
    scopes: OWNER,
    title: "Send this email?",
    line: `Otto asks to send it from ${FROM}.`,
  },
  {
    name: "waiting-mine",
    held: () => record("open", "waiting", null, MAIL, { you: { answer: true, decline: true } }),
    scopes: DEVICE,
    title: "Send this email?",
    line: `Otto asks to send it from ${FROM}.`,
  },
  {
    name: "waiting-nobodys",
    held: () => record("open", "waiting", null, MAIL, { you: MAY_DECLINE }),
    scopes: DEVICE,
    title: "Waiting for approval",
    line: `Only the person who connected ${FROM} can send this email. If that's you, use Clawtrate on Studio, or mark this device as yours there.`,
  },
  {
    name: "waiting-someones",
    held: () =>
      record("open", "waiting", null, MAIL, {
        you: MAY_DECLINE,
        canAnswer: [{ name: "Noor", owner: true }],
      }),
    scopes: DEVICE,
    title: "Waiting for approval",
    line: "Only Noor can send this email.",
  },
  // An account from before the engine kept who connected it, on the owner's own device.
  {
    name: "waiting-elsewhere",
    held: () =>
      record("open", "waiting", null, MAIL, {
        you: MAY_DECLINE,
        canAnswer: [{ owner: true, you: true }],
      }),
    scopes: DEVICE,
    title: "Waiting for approval",
    line: `Clawtrate on Studio, where ${FROM} was connected, can send this email.`,
  },
  {
    name: "approved",
    held: () => record("answered", "sending", { optionId: "send" }),
    scopes: OWNER,
    title: "Sending…",
    line: "Waiting for Gmail to confirm it.",
  },
  {
    name: "voided",
    held: () => record("closed", "voided"),
    scopes: OWNER,
    title: "Not sent",
    line: "This email can't be sent any more.",
  },
  {
    name: "sent",
    held: () => record("answered", "sent", { optionId: "send" }),
    scopes: OWNER,
    title: "Sent",
    line: `Gmail confirmed it went from ${FROM}.`,
  },
  {
    name: "not-sent",
    held: () => record("answered", "not-sent", { optionId: "send" }),
    scopes: OWNER,
    title: "Not sent",
    line: `Nothing went from ${FROM}.`,
  },
  {
    name: "unconfirmed",
    held: () => record("answered", "unconfirmed", { optionId: "send" }),
    scopes: OWNER,
    title: "Not confirmed",
    line: "Gmail didn't say whether it went, so check Sent in Gmail before sending it again.",
  },
] as const;

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`An email to approve at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const owner of [true, false]) {
      const reader = owner ? "owner" : "reader";
      test(`#8650: Google access for the ${reader} opens only the named bot for its owner, with no grant`, async ({
        page,
      }) => {
        await openFixture(
          page,
          `${OPEN}&panel=closed&engine=on&connections=reconnect&google=mail,calendar`,
          "dark",
        );
        const held = record("closed", "waiting");
        held.requests = [];
        held.messages = [
          ...held.messages,
          {
            ...held.messages[0]!,
            id: "access",
            role: "system",
            ordinal: 2,
            text: "Otto needs access to Google for this.",
            line: { kind: "google-access", botId: "otto", botSequence: 7 },
          },
        ];
        await fold(page, held, owner ? OWNER : DEVICE);
        await page.evaluate(() => {
          const { clawtrateFixture: f } = window as unknown as { clawtrateFixture: Fixture };
          f.setState((s) => ({
            ...s,
            connection: { ...s.connection, googleAccounts: s.connection.scopes.includes("owner") },
            bots: s.bots.map((b) => (b.id === "otto" ? { ...b, botSequence: 7 } : b)),
          }));
        });
        const card = page.getByTestId("google-access");
        const choose = card.getByRole("button", { name: "Choose account" });
        await expect(card).toBeVisible();
        await expect(choose).toHaveCount(owner ? 1 : 0);
        await expect(card).not.toContainText("@");
        await picture(card, `google-access-${reader}-dark-${size.name}.png`);
        if (!owner) return;
        const commands = () =>
          page.evaluate(() =>
            (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter((c) =>
              /setGoogle|removeGoogle|googleSignIn|answerRequest|resolveApproval/i.test(c.type),
            ),
          );
        await choose.click();
        await expect(page.locator("#b-section-title")).toHaveText("Otto");
        const bot = page.getByTestId("connections-bot");
        await bot.getByRole("button", { name: "Google, desk@example.com", exact: true }).click();
        await expect(
          page.getByRole("heading", { name: "Sign in to desk@example.com again" }),
        ).toBeVisible();
        expect(await commands()).toEqual([]);
        await page.getByRole("button", { name: "Continue with Google" }).click();
        await expect
          .poll(commands)
          .toMatchObject([
            { type: "googleSignIn", ask: { kind: "reconnect", connectionId: "account-desk" } },
          ]);
      });
    }
    test("#8650: an unconfirmed email opens only the sender's Sent folder and offers no resend", async ({
      page,
    }) => {
      const held = record("answered", "unconfirmed", { optionId: "send" });
      const card = await show(page, held, OWNER, "dark");
      await expect(card.getByRole("link", { name: "Open Sent" })).toHaveAttribute(
        "href",
        "https://mail.google.com/mail/?authuser=desk%40example.com#sent",
      );
      await expect(card.getByRole("button")).toHaveCount(0);
      await fold(page, held, DEVICE);
      await expect(card.getByRole("link")).toHaveCount(0);
      await page.evaluate(() => {
        const { clawtrateFixture: f } = window as unknown as { clawtrateFixture: Fixture };
        f.setState((s) => ({ ...s, connection: { ...s.connection, ownersDevice: true } }));
      });
      await expect(card.getByRole("link", { name: "Open Sent" })).toBeVisible();
      await expect(card.getByRole("button")).toHaveCount(0);
    });

    test("#3617: an email someone else has to send waits for them by name, with no bar over a plain message box", async ({
      page,
    }) => {
      const waits = (says: Says): TaskRecord => {
        const held = record("open", "waiting", null, MAIL, says);
        const item: WorkItem = {
          ...{ id: "send", turnId: "turn-1", taskId: TASK, kind: "tool_call", status: "running" },
          ...{ title: "clawtrate: send_gmail", detail: null, engineTool: "send_gmail", ordinal: 2 },
        };
        const requests = held.requests.map((request) => ({ ...request, itemId: item.id }));
        return { ...held, items: [item], requests };
      };
      await openFixture(page, `${OPEN}&commands=show`);
      await onEngine(page);
      const phrase = page.getByTestId("status-phrase");
      const bar = page.getByTestId("needs-you");
      const box = page.getByTestId("composer-input");
      await fold(page, waits({ you: { answer: true, decline: true, team: true } }), DEVICE);
      await expect(phrase).toHaveText("Waiting for you");
      await expect(bar).toBeVisible();
      await expect(box).toHaveAttribute("placeholder", "Answer above, or message Otto");
      const theirs: Says = { you: { ...MAY_DECLINE, team: true }, canAnswer: [{ name: "Robin" }] };
      await fold(page, waits(theirs), DEVICE);
      await expect(phrase).toHaveText("Waiting for Robin");
      await expect(bar).toHaveCount(0);
      await expect(box).toHaveAttribute("placeholder", "Message Otto");
      const chat = page.getByTestId("transcript");
      await expect(chat).not.toContainText("Waiting for you");
      await expect(chat.locator(".request-actions button")).toHaveText(["Don’t send"]);
      await openRunActions(page);
      await picture(chat, `mail-chat-waits-for-another-dark-${size.name}.png`);
    });

    for (const theme of ["dark", "light"] as const) {
      for (const state of STATES) {
        const issue = /mine|nobodys|someones/.test(state.name) ? "#4146" : "#4108";
        test(`${issue}: the email card ${state.name}, in ${theme}`, async ({ page }) => {
          const card = await show(page, state.held(), [...state.scopes], theme);
          await expect(card.getByRole("heading", { level: 2 })).toHaveText(state.title);
          await expect(card.locator(".mail-line")).toHaveText(state.line);
          // The whole email, whatever its state: account, every recipient, subject, text.
          const letter = card.getByRole("article", { name: "The email" });
          for (const words of [FROM, "ferry@example.com", "dock@example.com", "keeper@example.com"])
            await expect(letter).toContainText(words);
          await expect(letter.getByRole("heading", { level: 3 })).toHaveText(MAIL.subject);
          await expect(letter).toContainText("The next check is on Monday.");
          const buttons = card.locator(".request-actions button");
          if (state.name === "waiting" || state.name === "waiting-mine")
            await expect(buttons).toHaveText(["Send", "Don’t send"]);
          else if (state.name.startsWith("waiting-"))
            await expect(buttons).toHaveText(["Don’t send"]);
          else await expect(buttons).toHaveCount(0);
          await picture(card, `mail-card-${state.name}-${theme}-${size.name}.png`);
        });
      }
    }

    for (const theme of ["dark", "light"] as const) {
      for (const [name, held, opens] of [
        ["waiting", () => record("open", "waiting", null, WITH_FILES), true],
        ["sent", () => record("answered", "sent", { optionId: "send" }, WITH_FILES), true],
        [
          "declined",
          () => record("answered", "declined", { optionId: "decline" }, WITH_FILES),
          false,
        ],
      ] as const) {
        test(`#4176: the email card's files ${name}, each by its whole name, in ${theme}`, async ({
          page,
        }) => {
          const card = await show(page, held(), OWNER, theme);
          // Part of the email, as a group of its own.
          const files = card
            .getByRole("article", { name: "The email" })
            .getByRole("group", { name: "Files" });
          for (const { name: whole } of FILES) await expect(files).toContainText(whole);
          const opening = card.getByRole("button", { name: /Open in the Work pane/ });
          if (opens) await expect(opening).toHaveCount(FILES.length);
          else {
            // Gone with the card: each is its name and size, with nothing to open or save.
            await expect(card.locator(".message-files li")).toHaveCount(FILES.length);
            await expect(opening).toHaveCount(0);
            await expect(card.getByRole("button", { name: /^Save/ })).toHaveCount(0);
          }
          // The long name's ending is drawn, inside its row and on screen: never cut.
          const long = card.getByText(FILES[1]!.name, { exact: true });
          await long.scrollIntoViewIfNeeded();
          const ending = await long.evaluate((element) => {
            const text = element.firstChild as Text;
            const range = document.createRange();
            range.setStart(text, text.length - 4);
            range.setEnd(text, text.length);
            const last = range.getBoundingClientRect();
            const holder = element.closest(".bot-file, li")!;
            const row = holder.getBoundingClientRect();
            const hit = document.elementFromPoint(
              last.left + last.width / 2,
              last.top + last.height / 2,
            );
            return {
              inside:
                last.left >= row.left &&
                last.right <= row.right &&
                last.top >= row.top &&
                last.bottom <= row.bottom,
              onScreen: last.right <= window.innerWidth && last.width > 0,
              // Nothing covers it.
              drawn: hit !== null && holder.contains(hit),
            };
          });
          expect(ending).toEqual({ inside: true, onScreen: true, drawn: true });
          await picture(card, `mail-card-files-${name}-${theme}-${size.name}.png`);
        });
      }

      test(`#4176: an email's file opens beside the chat, on a phone over it, and Show in chat goes back to the card, in ${theme}`, async ({
        page,
      }) => {
        const card = await show(page, record("open", "waiting", null, WITH_FILES), OWNER, theme);
        const row = card.getByTestId("bot-file").filter({ hasText: FILES[0]!.name });
        await pressRowSettled(row.locator(".bot-file-open"));
        const reader = page.getByTestId("artifact-reader");
        await expect(reader).toHaveAttribute("data-state", "content");
        await expect(reader.getByRole("heading", { name: FILES[0]!.name })).toBeVisible();
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await picture(page, `mail-card-file-open-${theme}-${size.name}.png`);
        await reader.getByRole("button", { name: "Show in chat" }).click();
        await expect(row.locator(".bot-file-open")).toBeFocused();
      });
    }

    test("#3617: someone else's email says how it ended and who was asked, and nothing of the email", async ({
      page,
    }) => {
      for (const [state, title] of [
        ["sending", "Sending…"],
        ["not-sent", "Not sent"],
        ["unconfirmed", "Not confirmed"],
        ["sent", "Sent"],
      ] as const) {
        const card = await show(page, others(state), DEVICE, "dark");
        await expect(card.getByRole("heading")).toHaveText([title]);
        const more = state === "unconfirmed" ? " Gmail didn't say whether it went." : "";
        await expect(card.locator(".mail-line")).toHaveText(
          `Noor was asked about an email.${more}`,
        );
        await expect(card.getByRole("button")).toHaveCount(0);
        if (state === "sent") await picture(card, `mail-card-others-dark-${size.name}.png`);
      }
    });

    test("#4176: a file with no preview opens to its facts with Save", async ({ page }) => {
      const card = await show(page, record("open", "waiting", null, WITH_FILES), OWNER, "dark");
      const row = card.getByTestId("bot-file").filter({ hasText: FILES[2]!.name });
      await pressRowSettled(row.locator(".bot-file-open"));
      const reader = page.getByTestId("artifact-reader");
      await expect(reader.getByRole("heading", { name: FILES[2]!.name })).toBeVisible();
      await expect(reader.getByRole("button", { name: /^Save/ }).first()).toBeVisible();
      await picture(page, `mail-card-file-no-preview-dark-${size.name}.png`);
    });

    test("#4177: a long list of recipients goes under its label, left-aligned, and a short one stays beside its label", async ({
      page,
    }) => {
      const card = await show(page, record("open", "waiting", null, MANY), OWNER, "dark");
      const letter = card.getByRole("article", { name: "The email" });
      const row = async (label: string) => {
        const each = letter
          .locator(".fields-row")
          .filter({ has: page.locator("dt", { hasText: new RegExp(`^${label}$`) }) });
        const [term, value] = await Promise.all([
          each.locator("dt").boundingBox(),
          each.locator("dd").boundingBox(),
        ]);
        return { term: term!, value: value! };
      };
      const to = await row("To");
      expect(to.value.x).toBe(to.term.x);
      expect(to.value.y).toBeGreaterThanOrEqual(to.term.y + to.term.height);
      for (const label of ["From", "Cc"]) {
        const short = await row(label);
        expect(short.value.x).toBeGreaterThan(short.term.x + short.term.width);
        expect(short.value.y).toBe(short.term.y);
      }
      await expect(letter).toContainText(MANY.to.join(", "));
      await picture(card, `mail-card-many-recipients-dark-${size.name}.png`);
    });

    test("#4177: repeated spaces in a subject show on the card as they arrive", async ({
      page,
    }) => {
      const subject = "Disk  report   for the    week";
      const held = record("open", "waiting", null, { ...MAIL, subject });
      const card = await show(page, held, OWNER, "dark");
      // The words as drawn: spaces the page folds into one are one here too.
      const drawn = card.getByRole("heading", { level: 3 });
      expect(await drawn.innerText()).toBe(subject);
      await picture(card, `mail-card-spaced-subject-dark-${size.name}.png`);
    });

    test("#4177: after a press on Send or Don't send, focus is on the card's result, and a card that changes with no press here takes none", async ({
      page,
    }) => {
      const pressed = () =>
        page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          return clawtrateFixture.sent.filter(
            (command: BridgeCommand) => command.type === "resolveApproval",
          ).length;
        });
      for (const [button, key, ended] of [
        ["Send", "Enter", record("answered", "sending", { optionId: "send" })],
        ["Don’t send", "Space", record("answered", "declined", { optionId: "decline" })],
      ] as const) {
        const card = await show(page, record("open", "waiting"), OWNER, "dark");
        const decision = card.getByRole("button", { name: button, exact: true });
        await expect(decision).toBeEnabled();
        await decision.focus();
        await page.keyboard.press(key);
        await expect.poll(pressed).toBe(1);
        await fold(page, ended, OWNER);
        await expect(card.getByRole("button")).toHaveCount(0);
        await expect(card.locator(".mail-line")).toBeFocused();
      }
      // Answered elsewhere while Send has focus here: the result takes none.
      const card = await show(page, record("open", "waiting"), OWNER, "dark");
      await card.getByRole("button", { name: "Send", exact: true }).focus();
      await fold(page, record("answered", "declined", { optionId: "decline" }), OWNER);
      await expect(card.getByRole("heading", { level: 2 })).toHaveText("Not sent");
      await expect(card.locator(".mail-line")).not.toBeFocused();
    });

    test("#4108: Send names the email the card shows, and Don't send names none", async ({
      page,
    }) => {
      const card = await show(page, record("open", "waiting"), OWNER, "dark");
      const sent = () =>
        page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          return clawtrateFixture.sent.filter(
            (command: BridgeCommand) => command.type === "resolveApproval",
          );
        });
      await card.getByRole("button", { name: "Send", exact: true }).click();
      await expect
        .poll(sent)
        .toEqual([expect.objectContaining({ decision: "allow-once", shownDigest: MAIL.digest })]);
      await card.getByRole("button", { name: "Don’t send" }).click();
      await expect
        .poll(async () => (await sent())[1])
        .toEqual(expect.objectContaining({ decision: "deny", shownDigest: null }));
    });

    test("#4108: on another device Don't send names no email, and with its computer's name unknown the card says this bot's computer", async ({
      page,
    }) => {
      const card = await show(page, record("open", "waiting"), DEVICE, "dark", "this computer");
      await expect(card.locator(".mail-line")).toHaveText(
        `Clawtrate on this bot's computer, where ${FROM} was connected, can send this email.`,
      );
      await expect(card.getByRole("button", { name: "Send", exact: true })).toHaveCount(0);
      await card.getByRole("button", { name: "Don’t send" }).click();
      await expect
        .poll(() =>
          page.evaluate(() => {
            const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
            return clawtrateFixture.sent.filter(
              (command: BridgeCommand) => command.type === "resolveApproval",
            );
          }),
        )
        .toEqual([expect.objectContaining({ decision: "deny", shownDigest: null })]);
    });
  });
}
