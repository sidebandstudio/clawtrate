// Clawtrate links into a bot's chat in the fixture mode (docs/design/links.md, F-248). A check
// hands the fixture a raw link, which the core validates and numbers as the desktop's main process
// does, and drives the interface as a person does. What these prove is the interface: the gateway
// identity a link names is the `gateway.identity.get` deviceId (its form is checked against a
// development gateway in e2e/preview.spec.ts), and the system's registration of the scheme is
// checked on the packaged app (e2e-packaged/launch.spec.ts). No screenshot is compared here; the
// last check keeps pictures of each state for review.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { contextFor, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

type Command = { type: string; [key: string]: unknown };
type Fixture = {
  deliverLink(raw: string): void;
  getState(): { connection: { gatewayId: string | null } };
  setState(change: (state: Record<string, unknown>) => Record<string, unknown>): void;
  send(command: Command): Promise<void>;
  invoke(command: Command): Promise<unknown>;
};

const ADDED = "Link text added to your draft. Nothing was sent.";
const TEXT = "Review the intro <b>now</b> **please** /stop https://example.com";

const field = (page: Page) => page.getByTestId("composer-input");
const line = (page: Page) => page.getByTestId("link-line");
const card = (page: Page) => page.getByRole("alertdialog", { name: "Can't open link" });
const pill = (page: Page) => page.locator(".conversation .title-pill");

/** A value as a link carries it: unreserved characters and UTF-8 escapes, nothing else. */
const encode = (text: string) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
const linkTo = (gateway: string, bot: string, text = TEXT) =>
  `clawtrate://chat?bot=${bot}&gateway=${gateway}&text=${encode(text)}`;

/** The fixture gateway's identity, as the connection confirmed it; null before it is read. */
const gatewayOf = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.getState().connection
        .gatewayId,
  );

/** The system hands the app a link. */
const deliver = (page: Page, raw: string) =>
  page.evaluate(
    (link) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.deliverLink(link),
    raw,
  );

/** A link to `bot` on the fixture gateway. */
async function linkFor(page: Page, bot: string, text = TEXT): Promise<string> {
  return linkTo((await gatewayOf(page))!, bot, text);
}

/**
 * Every command that would send words, recorded as the interface asks for it: the fixture can fail
 * a send after it was asked, and that is still a send.
 */
async function watchSends(page: Page): Promise<() => Promise<Command[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: Fixture; linkSends: Command[] };
    w.linkSends = [];
    const sending = new Set(["sendMessage", "createTask", "sendQueuedNow", "retryMessage"]);
    for (const name of ["send", "invoke"] as const) {
      const original = w.clawtrateFixture[name].bind(w.clawtrateFixture);
      w.clawtrateFixture[name] = ((command: Command) => {
        if (sending.has(command.type)) w.linkSends.push(command);
        return original(command);
      }) as never;
    }
  });
  return () => page.evaluate(() => (window as unknown as { linkSends: Command[] }).linkSends);
}

/** Otto's disk-space chat, on a connection that may write. */
async function openOtto(page: Page, extra = "") {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&access=write${extra}`, "light");
  await expect(field(page)).toBeVisible();
}

/** Otto's chat in the scene whose composer sends and lists skills, on a connection that writes. */
async function openComposer(page: Page) {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`, "light");
  await expect(field(page)).toBeVisible();
}

/** "Replace your draft?": the choice a link brings to a draft that holds anything. */
const choice = (page: Page) => page.getByRole("alertdialog", { name: "Replace your draft?" });
const fileChip = (page: Page) => page.locator(".composer .attachments li.chip");

/** A file in the composer, held by the host. */
async function addFile(page: Page) {
  await page.locator(".composer input[type=file]").setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("plain notes"),
  });
  await expect(fileChip(page)).toContainText("notes.txt");
  await expect(fileChip(page)).not.toHaveAttribute("aria-busy", "true");
}

/** The /weather skill chosen from the "/" menu: a chip sent before the words. */
async function addSkill(page: Page) {
  await field(page).click();
  await page.keyboard.type("/");
  await page.getByRole("option", { name: /\/weather/ }).click();
  await expect(page.getByTestId("token-chip")).toHaveCount(1);
  await expect(field(page)).toHaveValue("");
}

/** Every file the composer lets go of on the host, recorded as it asks. */
async function watchReleases(page: Page): Promise<() => Promise<Command[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { clawtrateFixture: Fixture; released: Command[] };
    w.released = [];
    const send = w.clawtrateFixture.send.bind(w.clawtrateFixture);
    w.clawtrateFixture.send = (command) => {
      if (command.type === "releaseAttachments") w.released.push(command);
      return send(command);
    };
  });
  return () => page.evaluate(() => (window as unknown as { released: Command[] }).released);
}

/** The mouse pressed on a control, and held. */
async function pressOn(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

test.describe("F-248: a link puts its text in a chat's draft", () => {
  test("F-248: opens the bot's chat from another bot, fills the empty draft focused at its end, and sends nothing", async ({
    page,
  }) => {
    await openOtto(page);
    // With no link there is no line, and no empty live region beside the composer.
    await expect(line(page)).toHaveCount(0);
    const sends = await watchSends(page);
    await deliver(page, await linkFor(page, "pip"));
    await expect(pill(page)).toHaveAccessibleName(/^Pip, /);
    await expect(field(page)).toHaveValue(TEXT);
    await expect(field(page)).toBeFocused();
    expect(
      await field(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]),
    ).toEqual([TEXT.length, TEXT.length]);
    await expect(line(page)).toHaveText(ADDED);
    await expect(line(page)).toHaveAttribute("role", "status");
    // Plain text: none of it became markup, a command or a message.
    await expect(page.locator(".composer b")).toHaveCount(0);
    await settle(page);
    expect(await sends()).toEqual([]);
    await expect(page.getByTestId("shelf-row")).toHaveCount(0);
    // An edit drops the line.
    await field(page).press("End");
    await field(page).pressSequentially("!");
    await expect(line(page)).toHaveCount(0);
    expect(await sends()).toEqual([]);
  });

  test("F-248: only the chat a link opens takes its text: another chat's draft stays as it was", async ({
    page,
  }) => {
    await openOtto(page);
    await field(page).fill("Otto's own draft");
    await deliver(page, await linkFor(page, "pip"));
    await expect(pill(page)).toHaveAccessibleName(/^Pip, /);
    await expect(field(page)).toHaveValue(TEXT);
    await expect(line(page)).toHaveText(ADDED);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Otto\b/ })
      .click();
    await expect(field(page)).toHaveValue("Otto's own draft");
    await expect(line(page)).toHaveCount(0);
  });
});

test.describe("F-248: a link asks before it replaces a draft", () => {
  test("F-248: a draft with words, spaces too, is asked about first, and Keep draft or Escape leaves it exactly as it was", async ({
    page,
  }) => {
    for (const earlier of ["  Keep this\n  second line  ", "   "]) {
      for (const keep of ["Keep draft", "Escape"] as const) {
        await openOtto(page);
        const sends = await watchSends(page);
        await field(page).fill(earlier);
        await deliver(page, await linkFor(page, "otto"));
        const asked = choice(page);
        await expect(asked).toBeVisible();
        await expect(asked).toHaveAccessibleDescription(
          "You already have a draft in this chat with Otto. Replacing it puts the link's text in place of its words.",
        );
        // The safe choice first, and Tab stays between the two.
        await expect(asked.getByRole("button", { name: "Keep draft" })).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(asked.getByRole("button", { name: "Replace draft" })).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(asked.getByRole("button", { name: "Keep draft" })).toBeFocused();
        // While asked, the draft is as it was, and the send keys don't reach it.
        await expect(field(page)).toHaveValue(earlier);
        // The window's send shortcut, outside the choice's own buttons.
        await page.evaluate(() =>
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Enter",
              ctrlKey: true,
              metaKey: true,
              bubbles: true,
            }),
          ),
        );
        await expect(asked).toBeVisible();
        expect(await sends()).toEqual([]);
        if (keep === "Escape") await page.keyboard.press("Escape");
        else await page.keyboard.press("Enter");
        await expect(asked).toHaveCount(0);
        await expect(field(page)).toHaveValue(earlier);
        await expect(field(page)).toBeFocused();
        await expect(line(page)).toHaveCount(0);
        // The link is let go: it doesn't ask again.
        await settle(page);
        await expect(choice(page)).toHaveCount(0);
        await expect(field(page)).toHaveValue(earlier);
        expect(await sends()).toEqual([]);
      }
    }
  });

  test("F-248: a draft of only a file, or only a skill, is asked about too, and kept whole", async ({
    page,
  }) => {
    await openComposer(page);
    const released = await watchReleases(page);
    await addFile(page);
    await deliver(page, await linkFor(page, "otto"));
    await expect(choice(page)).toHaveAccessibleDescription(
      "You already have a draft in this chat with Otto. Replacing it puts the link's text in place of its words. Its attached file stays.",
    );
    await choice(page).getByRole("button", { name: "Keep draft" }).click();
    await expect(choice(page)).toHaveCount(0);
    await expect(fileChip(page)).toContainText("notes.txt");
    await expect(field(page)).toHaveValue("");
    await expect(line(page)).toHaveCount(0);
    expect(await released()).toEqual([]);

    await openComposer(page);
    await addSkill(page);
    await deliver(page, await linkFor(page, "otto"));
    await expect(choice(page)).toHaveAccessibleDescription(
      "You already have a draft in this chat with Otto. Replacing it puts the link's text in place of its words. Its skill or command stays.",
    );
    await page.keyboard.press("Escape");
    await expect(choice(page)).toHaveCount(0);
    await expect(page.getByTestId("token-chip")).toHaveText(/\/weather/);
    await expect(field(page)).toHaveValue("");
  });

  test("F-248: Replace draft, from the keyboard, puts the link's text in place of the words; its file and skill stay and nothing is sent", async ({
    page,
  }) => {
    await openComposer(page);
    const sends = await watchSends(page);
    const released = await watchReleases(page);
    await addSkill(page);
    await addFile(page);
    await field(page).fill("My own words");
    await deliver(page, await linkFor(page, "otto"));
    await expect(choice(page)).toHaveAccessibleDescription(
      "You already have a draft in this chat with Otto. Replacing it puts the link's text in place of its words. Its attached file and its skill or command stay.",
    );
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(choice(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue(TEXT);
    await expect(field(page)).toBeFocused();
    expect(
      await field(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]),
    ).toEqual([TEXT.length, TEXT.length]);
    await expect(line(page)).toHaveText(ADDED);
    await expect(fileChip(page)).toContainText("notes.txt");
    await expect(page.getByTestId("token-chip")).toHaveText(/\/weather/);
    await settle(page);
    expect(await sends()).toEqual([]);
    expect(await released()).toEqual([]);
  });

  test("F-248: a link into a draft that holds an earlier link's text asks too, and the choice takes the latest link", async ({
    page,
  }) => {
    await openOtto(page);
    await deliver(page, await linkFor(page, "otto", "First link"));
    await expect(field(page)).toHaveValue("First link");
    await deliver(page, await linkFor(page, "otto", "Second link"));
    await expect(choice(page)).toBeVisible();
    await expect(field(page)).toHaveValue("First link");
    // A later link while asked: the same choice, for its own text.
    await deliver(page, await linkFor(page, "otto", "Third link"));
    await expect(choice(page)).toBeVisible();
    await choice(page).getByRole("button", { name: "Replace draft" }).click();
    await expect(field(page)).toHaveValue("Third link");
    await expect(field(page)).toBeFocused();
  });

  test("F-248: the choice goes with its link: a later link that can't open, or a lost connection, shows its card and the draft stays", async ({
    page,
  }) => {
    await openOtto(page);
    const sends = await watchSends(page);
    await field(page).fill("Still mine");
    await deliver(page, await linkFor(page, "otto"));
    await expect(choice(page)).toBeVisible();
    await deliver(page, linkTo("0".repeat(64), "otto"));
    await expect(card(page)).toHaveAccessibleDescription(
      "This link is for a different gateway. Connect to that gateway, then open the link again.",
    );
    await expect(choice(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(card(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue("Still mine");

    await deliver(page, await linkFor(page, "otto"));
    await expect(choice(page)).toBeVisible();
    await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...(state.connection as object), status: "disconnected" },
      })),
    );
    await expect(card(page)).toHaveAccessibleDescription(
      "Clawtrate isn't connected to a gateway. Connect to the right gateway, then open the link again.",
    );
    await expect(choice(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(field(page)).toHaveValue("Still mine");
    await expect(line(page)).toHaveCount(0);
    expect(await sends()).toEqual([]);
  });
});

test.describe("F-248: only an activation of its own sends a link's text", () => {
  test("F-248: Send held from before the link, then a key pressed meanwhile, sends nothing on release; a new click sends", async ({
    page,
  }) => {
    await openOtto(page);
    const sends = await watchSends(page);
    const send = page.getByTestId("send");
    // An empty draft: Send is off, and a press on it still goes on.
    await expect(send).toBeDisabled();
    await pressOn(page, send);
    await deliver(page, await linkFor(page, "otto"));
    await expect(field(page)).toHaveValue(TEXT);
    await expect(send).toBeEnabled();
    // Something unrelated the person does now is not the held press.
    await page.keyboard.press("Shift");
    await page.mouse.up();
    await settle(page);
    expect(await sends()).toEqual([]);
    await expect(field(page)).toHaveValue(TEXT);
    // A press begun now is the person's own.
    await send.click();
    await expect
      .poll(sends)
      .toEqual([expect.objectContaining({ type: "sendMessage", text: TEXT })]);
  });

  test("F-248: Send held across the choice, then Replace draft from the keyboard: the release sends nothing, files and skill included; a new click sends them once", async ({
    page,
  }) => {
    await openComposer(page);
    const sends = await watchSends(page);
    const released = await watchReleases(page);
    await addSkill(page);
    await addFile(page);
    await field(page).fill("My own words");
    const send = page.getByTestId("send");
    await expect(send).toBeEnabled();
    await pressOn(page, send);
    await deliver(page, await linkFor(page, "otto"));
    await expect(choice(page)).toBeVisible();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(field(page)).toHaveValue(TEXT);
    await page.keyboard.press("Shift");
    await page.mouse.up();
    await settle(page);
    expect(await sends()).toEqual([]);
    expect(await released()).toEqual([]);
    await expect(fileChip(page)).toContainText("notes.txt");
    await expect(page.getByTestId("token-chip")).toHaveText(/\/weather/);
    await send.click();
    await expect.poll(sends).toEqual([
      expect.objectContaining({
        type: "sendMessage",
        text: `/weather ${TEXT}`,
        attachmentIds: [expect.any(String)],
      }),
    ]);
    await settle(page);
    expect(await sends()).toHaveLength(1);
  });

  test("F-248: Enter held in the field from before sends nothing as it repeats; a new Enter sends", async ({
    page,
  }) => {
    await openOtto(page);
    const sends = await watchSends(page);
    await field(page).focus();
    await page.keyboard.down("Enter");
    await deliver(page, await linkFor(page, "otto"));
    await expect(field(page)).toHaveValue(TEXT);
    // The key still down repeats.
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await settle(page);
    expect(await sends()).toEqual([]);
    await expect(field(page)).toHaveValue(TEXT);
    await page.keyboard.press("Enter");
    await expect
      .poll(sends)
      .toEqual([expect.objectContaining({ type: "sendMessage", text: TEXT })]);
  });

  test("F-248: Enter or Space on Send, pressed after the link, sends", async ({ page }) => {
    for (const key of ["Enter", "Space"]) {
      await openOtto(page);
      const sends = await watchSends(page);
      await deliver(page, await linkFor(page, "otto"));
      await expect(field(page)).toHaveValue(TEXT);
      await page.getByTestId("send").focus();
      await page.keyboard.press(key);
      await expect
        .poll(sends)
        .toEqual([expect.objectContaining({ type: "sendMessage", text: TEXT })]);
    }
  });

  test("F-248: a click no press or key led to, as a screen reader gives, sends", async ({
    page,
  }) => {
    await openOtto(page);
    const sends = await watchSends(page);
    await deliver(page, await linkFor(page, "otto"));
    await expect(field(page)).toHaveValue(TEXT);
    await page.getByTestId("send").evaluate((el: HTMLButtonElement) => el.click());
    await expect
      .poll(sends)
      .toEqual([expect.objectContaining({ type: "sendMessage", text: TEXT })]);
  });
});

test.describe("F-248: where a link opens", () => {
  test("F-248: Routines gives way to the chat", async ({ page }) => {
    await openOtto(page);
    await page.locator('.rail button[aria-label="Routines"]').click();
    await expect(field(page)).toHaveCount(0);
    await deliver(page, await linkFor(page, "pip"));
    await expect(field(page)).toHaveValue(TEXT);
    await expect(field(page)).toBeFocused();
    await expect(pill(page)).toHaveAccessibleName(/^Pip, /);
  });

  test("F-248: Work as a drawer closes so the chat can take the text", async ({ browser }) => {
    const context = await browser.newContext(contextFor(SIZES.find((s) => s.name === "800")!));
    const page = await context.newPage();
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=open&access=write`, "light");
    await expect(page.locator(".work-panel")).toBeVisible();
    await deliver(page, await linkFor(page, "pip"));
    await expect(field(page)).toHaveValue(TEXT);
    await expect(field(page)).toBeFocused();
    await expect(page.locator(".work-panel")).toHaveCount(0);
    await context.close();
  });

  test("F-248: while Settings is open the link waits, and the chat opens once Settings closes", async ({
    page,
  }) => {
    await openOtto(page);
    await page.keyboard.press("Control+,");
    const close = page.getByRole("button", { name: "Close settings" });
    await expect(close).toBeVisible();
    await deliver(page, await linkFor(page, "pip"));
    await settle(page);
    await expect(close).toBeVisible();
    await expect(field(page)).toHaveValue("");
    await close.click();
    await expect(field(page)).toHaveValue(TEXT);
    await expect(pill(page)).toHaveAccessibleName(/^Pip, /);
  });

  test("F-248: at phone width the chat takes the pane from the list, the line above the composer", async ({
    browser,
  }) => {
    const context = await browser.newContext(contextFor(SIZES.find((s) => s.phone)!));
    const page = await context.newPage();
    await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&access=write`, "light");
    await page.getByRole("button", { name: "Back to bots" }).click();
    await expect(page.locator(".shell")).toHaveAttribute("data-view", "list");
    await deliver(page, await linkFor(page, "pip"));
    await expect(page.locator(".shell")).toHaveAttribute("data-view", "detail");
    await expect(field(page)).toHaveValue(TEXT);
    await expect(field(page)).toBeFocused();
    await expect(line(page)).toHaveText(ADDED);
    const [lineBox, composerBox] = await Promise.all([
      line(page).boundingBox(),
      page.locator(".composer-box").boundingBox(),
    ]);
    expect(lineBox!.y + lineBox!.height).toBeLessThanOrEqual(composerBox!.y + 1);
    expect(lineBox!.width).toBeLessThanOrEqual(390);
    await context.close();
  });

  test("F-248: waits while a connection's try and its lists are under way, then opens", async ({
    page,
  }) => {
    await openOtto(page);
    const raw = await linkFor(page, "pip");
    // The connection drops and tries again: its outcome is still to come.
    await page.evaluate(() => {
      const f = (window as unknown as { clawtrateFixture: Fixture; saved: unknown })
        .clawtrateFixture;
      (window as unknown as { saved: unknown }).saved = f.getState();
      f.setState((state) => ({
        ...state,
        connection: {
          ...(state.connection as object),
          status: "reconnecting",
          error: null,
          retryAt: null,
        },
      }));
    });
    await deliver(page, raw);
    await settle(page);
    await expect(card(page)).toHaveCount(0);
    await expect(pill(page)).toHaveAccessibleName(/^Otto, /);
    // Connected again, its lists not read yet on this connection: still waiting.
    await page.evaluate(() => {
      const w = window as unknown as { clawtrateFixture: Fixture; saved: Record<string, unknown> };
      const saved = w.saved as { connection: Record<string, unknown> };
      w.clawtrateFixture.setState(() => ({
        ...w.saved,
        connection: { ...saved.connection, connectedAt: Number(saved.connection.connectedAt) + 5 },
      }));
    });
    await settle(page);
    await expect(card(page)).toHaveCount(0);
    await expect(pill(page)).toHaveAccessibleName(/^Otto, /);
    // Read: it opens.
    await page.evaluate(() => {
      const w = window as unknown as { clawtrateFixture: Fixture; saved: Record<string, unknown> };
      w.clawtrateFixture.setState(() => w.saved);
    });
    await expect(field(page)).toHaveValue(TEXT);
    await expect(pill(page)).toHaveAccessibleName(/^Pip, /);
  });
});

test.describe("F-248: a link that can't open says why, and changes nothing", () => {
  const OTHER_GATEWAY = "0123456789abcdef".repeat(4);
  const cases: {
    name: string;
    query: string;
    link: (gateway: string) => string;
    reason: string;
    draft?: boolean;
  }[] = [
    {
      name: "an invalid link",
      query: "scene=main&access=write",
      link: (gateway) => `${linkTo(gateway, "pip")}&send=1`,
      reason: "This Clawtrate link is invalid. Ask for a new link.",
    },
    {
      name: "no gateway connected",
      query: "scene=disconnected&access=write",
      link: (gateway) => linkTo(gateway, "pip"),
      reason:
        "Clawtrate isn't connected to a gateway. Connect to the right gateway, then open the link again.",
    },
    {
      name: "the gateway's bots and chats unavailable",
      query: "scene=discovery-error&access=write",
      link: (gateway) => linkTo(gateway, "pip"),
      reason:
        "Clawtrate couldn't verify the gateway or load its bots and chats. Open the link again when they're available.",
    },
    {
      name: "a different gateway",
      query: "scene=main&access=write",
      link: () => linkTo(OTHER_GATEWAY, "pip"),
      reason:
        "This link is for a different gateway. Connect to that gateway, then open the link again.",
    },
    {
      name: "an unknown bot",
      query: "scene=main&access=write",
      link: (gateway) => linkTo(gateway, "nobody"),
      reason: "This bot isn't on the connected gateway. Check the link or ask for a new one.",
    },
    {
      name: "a bot with no chat",
      query: "scene=zero-tasks&access=write",
      link: (gateway) => linkTo(gateway, "marlow"),
      reason: "This bot has no chat to open.",
    },
    {
      name: "a connection that only reads",
      query: "scene=main",
      link: (gateway) => linkTo(gateway, "pip"),
      reason: "This device can read this chat. It can't edit the draft.",
      draft: false,
    },
  ];
  for (const each of cases) {
    test(`F-248: ${each.name}: the card says so, Escape closes it, focus and drafts stay`, async ({
      page,
    }) => {
      await openFixture(page, `${each.query}&${OTTO_DISK}&panel=closed`, "light");
      const sends = await watchSends(page);
      // The gateway the scene names, so only the case's own reason applies.
      const gateway = (await gatewayOf(page)) ?? "f".repeat(64);
      let before: Locator;
      if (each.draft === false) {
        before = pill(page);
        await before.focus();
      } else {
        before = field(page);
        await field(page).fill("Keep this draft");
      }
      await deliver(page, each.link(gateway));
      const dialog = card(page);
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAccessibleDescription(each.reason);
      await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
      // The one control keeps Tab.
      await page.keyboard.press("Tab");
      await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await expect(before).toBeFocused();
      await expect(pill(page)).toHaveAccessibleName(/^Otto, /);
      if (each.draft !== false) await expect(field(page)).toHaveValue("Keep this draft");
      await expect(line(page)).toHaveCount(0);
      await settle(page);
      expect(await sends()).toEqual([]);
    });
  }

  test("F-248: Enter on Close closes the card too", async ({ page }) => {
    await openOtto(page);
    await field(page).focus();
    await deliver(page, linkTo("0".repeat(64), "pip"));
    await expect(card(page)).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(card(page)).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("");
  });

  test("F-248: opened by a link it can't open, the app gives focus to the screen's heading when the card closes", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=main&${OTTO_DISK}&panel=closed&access=write&link=${encodeURIComponent(linkTo("0".repeat(64), "pip"))}`,
      "light",
    );
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toHaveAccessibleDescription(
      "This link is for a different gateway. Connect to that gateway, then open the link again.",
    );
    await page.keyboard.press("Escape");
    await expect(card(page)).toHaveCount(0);
    await expect(page.locator(".conversation h1")).toBeFocused();
  });

  test("F-248: on the connection screen the card shows too, and closing it focuses the screen's heading", async ({
    page,
  }) => {
    await openFixture(page, "scene=connect", "light");
    // As the app has just opened: nothing has focus.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await deliver(page, linkTo("0".repeat(64), "pip"));
    await expect(card(page)).toHaveAccessibleDescription(
      "Clawtrate isn't connected to a gateway. Connect to the right gateway, then open the link again.",
    );
    await page.keyboard.press("Enter");
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeFocused();
  });

  test("F-248: a later link closes the card and opens its own chat", async ({ page }) => {
    await openOtto(page);
    await deliver(page, linkTo("0".repeat(64), "pip"));
    await expect(card(page)).toBeVisible();
    await deliver(page, await linkFor(page, "pip"));
    await expect(card(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue(TEXT);
    await expect(field(page)).toBeFocused();
    await expect(pill(page)).toHaveAccessibleName(/^Pip, /);
  });

  test("F-248: a later link into the chat on screen keeps the field focused after the card hands focus back", async ({
    page,
  }) => {
    await openOtto(page);
    // The card's focus goes back to the title, then the link's text takes it.
    await pill(page).focus();
    await deliver(page, linkTo("0".repeat(64), "otto"));
    await expect(card(page)).toBeVisible();
    await deliver(page, await linkFor(page, "otto"));
    await expect(card(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue(TEXT);
    await settle(page);
    await expect(field(page)).toBeFocused();
  });
});

// Pictures of each state for a reviewer, written to the test's output folder, which CI keeps with
// the visual run's results. Nothing compares them: the checks above say what each state does.
test.describe("F-248: the link's states, drawn for review", () => {
  for (const size of [SIZES.find((s) => s.name === "1440")!, SIZES.find((s) => s.phone)!]) {
    test(`F-248: at ${size.name}, a draft before a link, the choice, the draft kept and replaced, an empty draft filled and a refusal`, async ({
      browser,
    }) => {
      const context = await browser.newContext(contextFor(size, "light"));
      const page = await context.newPage();
      const shot = async (name: string) => {
        await settle(page);
        await page.screenshot({
          path: test.info().outputPath(`f248-${size.name}-${name}.png`),
          animations: "disabled",
          caret: "hide",
          scale: "css",
        });
      };
      await openComposer(page);
      await addSkill(page);
      await addFile(page);
      await field(page).fill("My own words");
      await page.locator(".conversation h1").first().focus();
      await shot("1-draft-before-link");
      await deliver(page, await linkFor(page, "otto", "Review the intro"));
      await expect(choice(page)).toBeVisible();
      await shot("2-asked");
      await choice(page).getByRole("button", { name: "Keep draft" }).click();
      await expect(field(page)).toHaveValue("My own words");
      await shot("3-kept");
      await deliver(page, await linkFor(page, "otto", "Review the intro"));
      await choice(page).getByRole("button", { name: "Replace draft" }).click();
      await expect(line(page)).toHaveText(ADDED);
      await shot("4-replaced");
      await openOtto(page);
      await deliver(page, await linkFor(page, "pip", "Review the intro"));
      await expect(line(page)).toHaveText(ADDED);
      await shot("5-empty-draft-filled");
      await deliver(page, linkTo("0".repeat(64), "pip"));
      await expect(card(page)).toBeVisible();
      await shot("6-refused");
      await context.close();
    });
  }
});
