// How the cards behave in the fixture mode (conversation.md sections 9 to 13):
// decisions and answers go through the bridge to the engine's reducers, and
// the cards show only what the engine's state establishes.
// These checks are the cards themselves, Raw included: they open with "Show commands" on
// (docs/design/conversation.md, 7.11); visual/quiet.visual.spec.ts checks the cards without it.
import { expect, test, type Page } from "@playwright/test";
import {
  bareButtons,
  contextFor,
  hold,
  holdClock,
  NOW,
  openFixture,
  passes,
  release,
  repeatsAlone,
  settle,
  SIZES,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

/** The gateway's id for the fixture's question: run `run_7f3a91c2`, call `call_ask` (`askUserQuestionId`). */
const QUESTION_ID = "ask_26e18573cf5e61d9e5d65618d22de594";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;

/** Record every command the interface sends through the bridge. */
async function recordCommands(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as {
      clawtrateFixture: Record<string, (command: unknown) => Promise<unknown>>;
      sent: unknown[];
    };
    w.sent = [];
    const fixture = w.clawtrateFixture;
    const invoke = fixture.invoke!.bind(fixture);
    const send = fixture.send!.bind(fixture);
    fixture.invoke = (command) => (w.sent.push(command), invoke(command));
    fixture.send = (command) => (w.sent.push(command), send(command));
  });
}

const sent = (page: Page) =>
  page.evaluate(() => (window as unknown as { sent: Array<Record<string, unknown>> }).sent);

/** The live state of the fixture's card task. */
const transcript = (page: Page, key = "agent:otto:transcode-cache") =>
  page.evaluate(
    (task) =>
      (
        window as unknown as {
          clawtrateFixture: {
            getState(): { transcripts: Record<string, Record<string, unknown>> };
          };
        }
      ).clawtrateFixture.getState().transcripts[task] as {
        runs: Array<{ state: string }>;
        approvals: Array<{ decisionDigest: string; status: string }>;
      },
    key,
  );

const approvalCard = (page: Page) => page.getByTestId("approval-card");
const questionCard = (page: Page) => page.getByTestId("question-card");

test.describe("approval cards", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-163 F-171 F-329 F-155: a pending approval names the bot, says what runs where, shows its warnings, and offers only the request's decisions, its refusal labelled Deny", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    const card = page.getByRole("region", { name: "Otto wants to run a command. Needs approval." });
    await expect(card.getByRole("heading", { name: "Otto wants to run a command" })).toBeVisible();
    await expect(card.locator(".tag")).toHaveText("Needs approval");
    await expect(card.locator(".request-summary")).toHaveText(
      "Run mv /srv/media/transcode-cache /srv/scratch/transcode-cache on media-box.",
    );
    await expect(card.locator(".request-summary b")).toHaveText("media-box");
    await expect(card.locator(".request-warnings li")).toHaveText(["This can't be undone"]);
    const actions = card.locator('.request-actions[data-row="main"] button');
    await expect(actions).toHaveText(["Allow once", "Always allow…", "Deny"]);
    // A refusal is always called Deny; there is no Skip or Not now.
    await expect(card.getByRole("button", { name: /Skip|Not now|Never/ })).toHaveCount(0);

    await openFixture(page, "commands=show&scene=approval-allow-only", "light");
    await expect(approvalCard(page).locator('.request-actions[data-row="main"] button')).toHaveText(
      ["Allow", "Deny"],
    );
  });

  test("F-163: keyboard order is Show full request, Allow once, Always allow…, Deny, Raw", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    const card = approvalCard(page);
    await card.locator(".request-full > summary").focus();
    const order: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      order.push(
        await page.evaluate(() => {
          const active = document.activeElement as HTMLElement;
          return active.tagName === "SUMMARY"
            ? "Show full request"
            : (active.textContent ?? "").trim();
        }),
      );
      await page.keyboard.press("Tab");
    }
    expect(order).toEqual(["Show full request", "Allow once", "Always allow…", "Deny", "Raw"]);
    // Focus is drawn where the keyboard put it.
    await page.keyboard.press("Shift+Tab");
    const raw = card.getByRole("button", { name: "Raw" });
    await expect(raw).toBeFocused();
    expect(await raw.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    expect(
      await raw.evaluate((element) => {
        const style = getComputedStyle(element);
        return style.outlineStyle !== "none" || style.boxShadow !== "none";
      }),
    ).toBe(true);
  });

  test("F-163: Deny is there in every pending state, and last at full width on a phone", async ({
    browser,
  }) => {
    for (const size of [WIDE, PHONE]) {
      const context = await browser.newContext(contextFor(size, "light"));
      const page = await context.newPage();
      for (const scene of [
        "approval-pending",
        "approval-sending",
        "approval-refused",
        "approval-unknown",
        "approval-cut",
        "approval-run-ended",
      ]) {
        await openFixture(page, `commands=show&scene=${scene}`, "light");
        const row = approvalCard(page).locator(".request-actions").first();
        const buttons = row.locator("button");
        await expect(buttons.last(), `${scene} ${size.name}`).toHaveText("Deny");
        if (size.phone) {
          const [rowBox, denyBox] = await Promise.all([
            row.boundingBox(),
            buttons.last().boundingBox(),
          ]);
          expect(Math.round(denyBox!.width), scene).toBe(Math.round(rowBox!.width));
          expect(denyBox!.height, scene).toBe(48);
        }
      }
      // With the form open too.
      await openFixture(page, "commands=show&scene=approval-pending", "light");
      await approvalCard(page).getByRole("button", { name: "Always allow…" }).click();
      await expect(
        approvalCard(page).getByRole("group", { name: "Always allow" }).locator("button").last(),
      ).toHaveText("Deny");
      await context.close();
    }
  });

  test("F-164: Show full request opens the exact command with a copy button, and reads Hide full request", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    const card = approvalCard(page);
    await card.getByText("Show full request").click();
    await expect(card.locator(".command-line code")).toHaveText(
      "mv /srv/media/transcode-cache /srv/scratch/transcode-cache",
    );
    await expect(card.locator(".command-line code")).toHaveCSS("font-family", /Mono/);
    await expect(card.getByRole("button", { name: "Copy command" })).toBeVisible();
    await expect(card.locator(".request-inset dt")).toHaveText([
      "Runs on",
      "Folder",
      "Asked by",
      "Warning",
    ]);
    await expect(card.locator(".request-full > summary .when-open")).toBeVisible();
    await expect(card.locator(".request-full > summary .when-open")).toHaveText(
      "Hide full request",
    );
    await expect(card.locator(".request-full > summary .when-closed")).toBeHidden();
    await card.getByText("Hide full request").click();
    await expect(card.locator(".request-inset")).toBeHidden();
  });

  async function twoApprovals(page: Page) {
    await page.setViewportSize({ width: 1440, height: 1500 });
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    await recordCommands(page);
    const above = (answered: boolean) =>
      page.evaluate((answered) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const key = "agent:otto:transcode-cache";
          const chat = state.transcripts[key]!;
          const first = chat.approvals[0]!;
          const next = { ...first, id: "later", stepId: null, toolCallId: null };
          const approvals = [
            answered ? { ...first, status: "denied" as const, decision: "deny" as const } : first,
            next,
          ];
          return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, approvals } } };
        });
      }, answered);
    await above(false);
    const buttons = approvalCard(page).getByRole("button", { name: "Allow once" });
    await expect(buttons).toHaveCount(2);
    await expect(buttons.first()).toBeEnabled();
    await expect(buttons.last()).toBeEnabled();
    await holdClock(page);
    await expect(approvalCard(page).last()).toHaveAttribute("id", "card-approval-later");
    return { above, buttons };
  }

  test("#7286: double-clicking Back cannot approve the next request when it slides into place", async ({
    page,
  }) => {
    await twoApprovals(page);
    const first = approvalCard(page).first();
    const later = approvalCard(page).last().getByRole("button", { name: "Allow once" });
    const spot = (await later.boundingBox())!;
    const point = { x: spot.x + spot.width / 2, y: spot.y + spot.height / 2 };
    await first.getByRole("button", { name: "Always allow…" }).click();
    const back = first.getByRole("button", { name: "Back" });
    // Align Back with the place Allow returns to when the form folds, regardless of font metrics.
    await back.evaluate((button, { x, y }) => {
      const box = button.getBoundingClientRect();
      button.style.transform = `translate(${x - box.x - box.width / 2}px, ${y - box.y - box.height / 2}px)`;
    }, point);
    await passes(page, 501);
    await expect(later).toBeEnabled();
    await later.evaluate((button) => {
      button.addEventListener("click", () => button.setAttribute("data-hit", ""), { once: true });
    });
    await page.mouse.dblclick(point.x, point.y);
    await expect(back).toBeHidden();
    expect(await sent(page)).toEqual([]);
    await expect(later).toHaveAttribute("data-hit", "");
    await expect(later).toBeDisabled();
    await expect(later).toHaveAttribute("data-arriving", "");
    await expect(first.getByRole("button", { name: "Allow once" })).toBeEnabled();
    await passes(page, 501);
    await expect(later).toBeEnabled();
    await later.click();
    expect((await sent(page)).map((command) => command.decision)).toEqual(["allow-once"]);
  });

  test("#7286: when the approval above is answered elsewhere, its replacement ignores the first click", async ({
    page,
  }) => {
    const { above, buttons } = await twoApprovals(page);
    const spot = (await buttons.first().boundingBox())!;
    await above(true);
    await expect(buttons).toHaveCount(1);
    // Place the surviving button exactly under the pointer, independent of the folded line's height.
    await buttons.evaluate((button, top) => {
      button.style.transform = `translateY(${top - button.getBoundingClientRect().top}px)`;
    }, spot.y);
    const point = { x: spot.x + spot.width / 2, y: spot.y + spot.height / 2 };
    expect(
      await buttons.evaluate(
        (button, { x, y }) => button.contains(document.elementFromPoint(x, y)),
        point,
      ),
    ).toBe(true);
    await page.mouse.click(point.x, point.y);
    await expect(buttons).toBeDisabled();
    await expect(buttons).toHaveAttribute("data-arriving", "");
    expect(await bareButtons(approvalCard(page).last(), "Moving approval")).toEqual([]);
    expect(await sent(page)).toEqual([]);
    await passes(page, 501);
    await expect(buttons).toBeEnabled();
    await buttons.click();
    await expect(approvalCard(page).last()).toHaveAttribute("data-state", "allowed");
    expect((await sent(page)).map((command) => command.decision)).toEqual(["allow-once"]);
  });

  test("F-163 F-325: Allow once goes through the engine: Sending…, then Allowed once, with focus on the resolved line", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    await recordCommands(page);
    // The gateway's answer is held until the check has seen the decision on its way: that state
    // lasts only until the answer, so a fixed delay is never long enough on a loaded machine.
    await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: { hold(): void } }).clawtrateFixture.hold(),
    );
    const card = approvalCard(page);
    await card.getByRole("button", { name: "Allow once" }).focus();
    await page.keyboard.press("Enter");
    const chosen = card.getByRole("button", { name: "Sending…" });
    await expect(chosen).toHaveAttribute("aria-disabled", "true");
    await expect(chosen).toBeFocused();
    await expect(card.getByText("Sending your decision…")).toBeVisible();
    await expect(card.getByRole("button", { name: "Deny" })).toBeEnabled();
    await page.evaluate(() =>
      (window as unknown as { clawtrateFixture: { release(): void } }).clawtrateFixture.release(),
    );
    await expect(card.locator(".tag")).toHaveText("Allowed once");
    await expect(card).toHaveAttribute("data-state", "allowed");
    await expect(page.locator(":focus")).toHaveText(/Allowed once/);
    await card.locator("summary").first().click();
    await expect(
      card.getByText("Allowed once. The command can run now. Otto will ask again next time."),
    ).toBeVisible();
    expect(await sent(page)).toContainEqual({
      type: "resolveApproval",
      key: "agent:otto:transcode-cache",
      approvalId: "apr_5d2a",
      decision: "allow-once",
      expiresInDays: null,
      shownDigest: null,
    });
  });

  test("F-163: Deny works while an earlier decision is on its way; a second allow is not offered", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-sending", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    await expect(card.getByText("Sending your decision…")).toBeVisible();
    await expect(card.getByRole("button", { name: "Always allow…" })).toHaveCount(0);
    await card.getByRole("button", { name: "Allow once" }).click({ force: true });
    await card.getByRole("button", { name: "Deny" }).click();
    await expect(card.locator(".tag")).toHaveText("Denied");
    expect((await sent(page)).map((command) => command.decision)).toEqual(["deny"]);
  });

  test("F-163: while a decision is on its way, Allow once keeps its disabled colours under the pointer", async ({
    browser,
  }) => {
    for (const theme of ["light", "dark"] as const) {
      const context = await browser.newContext(contextFor(WIDE, theme));
      const page = await context.newPage();
      await openFixture(page, "commands=show&scene=approval-sending", theme);
      const allow = approvalCard(page).getByRole("button", { name: "Allow once" });
      await expect(allow).toHaveAttribute("aria-disabled", "true");
      const colours = () =>
        allow.evaluate((element) => {
          const style = getComputedStyle(element);
          return { fill: style.backgroundColor, label: style.color };
        });
      await page.mouse.move(0, 0);
      const rest = await colours();
      await allow.hover({ force: true });
      expect(await colours(), theme).toEqual(rest);
      await context.close();
    }
  });

  test("F-165: Deny sends deny, the buttons go, and the card says the command was not run", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    await card.getByRole("button", { name: "Deny" }).click();
    await expect(card.locator(".tag")).toHaveText("Denied");
    await expect(card.getByRole("button", { name: /Allow|Deny/ })).toHaveCount(0);
    await card.locator("summary").first().click();
    await expect(card.getByText("Denied. The command was not run.")).toBeVisible();
    expect((await sent(page)).at(-1)).toMatchObject({ decision: "deny" });
  });

  test("F-167 F-155: Always allow… shows the request's own fields and what is kept, with focus on Allow and save; Escape returns; saving sends allow-always", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    const always = card.getByRole("button", { name: "Always allow…" });
    await always.click();
    const form = card.getByRole("group", { name: "Always allow" });
    await expect(form.locator("dt")).toHaveText([
      "Command",
      "Arguments",
      "Folder",
      "Runs on",
      "Bot",
    ]);
    await expect(form.locator("dd").last()).toHaveText("Otto");
    await expect(form.locator(".standing-outcome")).toHaveText(
      "The gateway will add this to media-box's allowlist, so Otto is not asked again for commands it matches. The gateway decides what that covers; it can be wider than this exact command.",
    );
    await expect(form.getByLabel("Number of days")).toHaveCount(0);
    await expect(form.getByRole("button", { name: "Allow and save" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(form).toBeHidden();
    await expect(always).toBeFocused();
    await always.click();
    await form.getByRole("button", { name: "Back" }).click();
    await expect(always).toBeFocused();
    await always.click();
    await form.getByRole("button", { name: "Allow and save" }).click();
    await expect(card.locator(".tag")).toHaveText("Always allowed");
    await card.locator("summary").first().click();
    await expect(
      card.getByText(
        "Added to media-box's allowlist. The gateway decides what it covers. Seeing that list needs admin access.",
      ),
    ).toBeVisible();
    expect((await sent(page)).at(-1)).toMatchObject({
      decision: "allow-always",
      expiresInDays: null,
    });
  });

  test("#103: Cmd/Ctrl+Enter an input method takes in the days field allows nothing", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-routine", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    await card.getByRole("button", { name: "Always allow…" }).click();
    const days = card.getByRole("group", { name: "Always allow" }).getByLabel("Number of days");
    await days.fill("");
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "3", selectionStart: 1, selectionEnd: 1 });
    for (const windowsVirtualKeyCode of [229, 13])
      await cdp.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: "Enter",
        code: "Enter",
        windowsVirtualKeyCode,
        modifiers: mac ? 4 : 2,
      });
    await settle(page);
    expect(await sent(page)).toEqual([]);
    await expect(days).toBeFocused();
    await cdp.send("Input.insertText", { text: "3" });
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(card.locator(".tag")).toHaveText("Always allowed");
    expect((await sent(page)).at(-1)).toMatchObject({ decision: "allow-always", expiresInDays: 3 });
  });

  test("F-167: a routine's grant takes whole days from 1 to 3650", async ({ page }) => {
    await openFixture(page, "commands=show&scene=approval-routine", "light");
    await recordCommands(page);
    // Opening the form and correcting the days must not start a new wait for the pointer.
    await holdClock(page);
    const card = approvalCard(page);
    await card.getByRole("button", { name: "Always allow…" }).click();
    const form = card.getByRole("group", { name: "Always allow" });
    await expect(form.locator("dt").last()).toHaveText("For");
    await expect(form.locator(".standing-outcome")).toHaveText(
      "The routine Weekly cleanup may run this command without asking.",
    );
    const days = form.getByLabel("Number of days");
    // It starts from the lifetime the gateway gives the grant (`scope.expiresInDays`).
    await expect(days).toHaveValue("7");
    for (const bad of ["0", "3651", "1.5"]) {
      await days.fill(bad);
      await expect(form.getByText("Between 1 and 3650 days.")).toBeVisible();
      await expect(form.getByRole("button", { name: "Allow and save" })).toBeDisabled();
    }
    await days.fill("30");
    await expect(form.getByText("Between 1 and 3650 days.")).toBeHidden();
    await form.getByRole("button", { name: "Allow and save" }).click();
    await expect(card.locator(".tag")).toHaveText("Always allowed");
    expect((await sent(page)).at(-1)).toMatchObject({
      decision: "allow-always",
      expiresInDays: 30,
    });
  });

  test("F-167: a routine's grant left as it starts lasts the gateway's default", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-routine", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    await card.getByRole("button", { name: "Always allow…" }).click();
    const form = card.getByRole("group", { name: "Always allow" });
    await expect(form.getByLabel("Number of days")).toHaveValue("7");
    await form.getByRole("button", { name: "Allow and save" }).click();
    await expect(card.locator(".tag")).toHaveText("Always allowed");
    expect((await sent(page)).at(-1)).toMatchObject({
      decision: "allow-always",
      expiresInDays: 7,
    });
  });

  test("F-163: ⌘↵ in the card allows once, or allows and saves with the form open; Deny has no shortcut", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    await card.getByRole("button", { name: "Always allow…" }).click();
    await expect(card.getByRole("button", { name: "Allow and save" })).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(card.locator(".tag")).toHaveText("Always allowed");
    expect((await sent(page)).at(-1)).toMatchObject({ decision: "allow-always" });

    await openFixture(page, "commands=show&scene=approval-pending", "light");
    await recordCommands(page);
    await approvalCard(page).getByRole("button", { name: "Deny" }).focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(approvalCard(page).locator(".tag")).toHaveText("Allowed once");
    expect((await sent(page)).map((command) => command.decision)).toEqual(["allow-once"]);
  });

  test("F-163: a refused save says why, offers Try again, Allow once instead, Back and Deny, and says the request is open only once read back", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-refused", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    // Opened already refused: the reason, and the choices beside it.
    await expect(card.getByRole("alert")).toHaveText(
      "The gateway refused this decision. allow-always is unavailable for this command The request is still open.",
    );
    await card.getByRole("button", { name: "Always allow…" }).click();
    await card.getByRole("button", { name: "Allow and save" }).click();
    const alert = card.getByRole("alert");
    await expect(alert).toContainText("The gateway refused this decision.");
    await expect(alert).toContainText("The request is still open.");
    await expect(
      card.getByRole("group", { name: "Always allow" }).locator(".request-actions button"),
    ).toHaveText(["Try again", "Allow once instead", "Back", "Deny"]);
    await card.getByRole("button", { name: "Allow once instead" }).click();
    expect((await sent(page)).map((command) => command.decision)).toEqual([
      "allow-always",
      "allow-once",
    ]);
    await expect(card.getByRole("alert")).toContainText("refused");
  });

  test("F-163: with no answer, the outcome is unknown: only Check again and Deny until the request is read back, then the choices return", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-unknown", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    await expect(card.getByRole("status")).toHaveText(
      "No answer from the gateway says what happened. Your decision may or may not have been applied.",
    );
    await expect(card.locator('.request-actions[data-row="main"] button')).toHaveText([
      "Check again",
      "Deny",
    ]);
    await card.getByRole("button", { name: "Check again" }).click();
    await expect(card.locator('.request-actions[data-row="main"] button')).toHaveText([
      "Allow once",
      "Always allow…",
      "Deny",
    ]);
    expect(await sent(page)).toContainEqual({
      type: "checkApproval",
      key: "agent:otto:transcode-cache",
      approvalId: "apr_5d2a",
    });
  });

  test("F-163: a request whose text the engine cut offers only Deny until it is read whole; the allow then names the whole text's digest", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-cut", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    await expect(card.locator('.request-actions[data-row="main"] button')).toHaveText(["Deny"]);
    await card.getByText("Show full request").click();
    const before = (await card.locator(".command-line code").first().textContent())!.length;
    await card.getByRole("button", { name: "Read the whole request" }).click();
    await expect(card.getByRole("button", { name: "Allow once" })).toBeVisible();
    expect(
      (await card.locator(".command-line code").first().textContent())!.length,
    ).toBeGreaterThan(before);
    await card.getByRole("button", { name: "Allow once" }).click();
    await expect(card.locator(".tag")).toHaveText("Allowed once");
    const digest = (await sent(page)).find(
      (command) => command.type === "resolveApproval",
    )!.shownDigest;
    expect(digest).toBeTruthy();
    expect((await sent(page)).map((command) => command.type)).toEqual([
      "readApprovalText",
      "resolveApproval",
    ]);
  });

  test("F-163: Allow is offered only while the whole text read through the engine is on screen, its fields kept apart", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-cut", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    // Read without opening the full request first: reading opens it.
    await card.getByRole("button", { name: "Read the whole request" }).click();
    const inset = card.locator('.request-inset[data-whole="true"]');
    await expect(inset).toBeVisible();
    await expect(card.locator(".request-full")).toHaveAttribute("open", "");
    await expect(inset.locator(".code-label")).toHaveText(["Command", "Folder"]);
    await expect(inset.locator(".command-line code").last()).toHaveText("/srv/media");
    expect((await inset.locator(".command-line code").first().textContent())!).not.toContain(
      "\n/srv/media",
    );
    await expect(card.getByRole("button", { name: "Allow once" })).toBeVisible();
    // Hidden again, it is no longer shown: Allow goes with it.
    await card.getByText("Hide full request").click();
    await expect(card.getByRole("button", { name: "Allow once" })).toHaveCount(0);
    await expect(card.locator('.request-actions[data-row="main"] button')).toHaveText(["Deny"]);
    await card.getByText("Show full request").click();
    await expect(card.getByRole("button", { name: "Allow once" })).toBeVisible();
  });

  test("F-163: a long command keeps the card compact; the summary shows its start, the full request the rest", async ({
    browser,
  }) => {
    for (const size of [WIDE, PHONE]) {
      const context = await browser.newContext(contextFor(size, "light"));
      const page = await context.newPage();
      await openFixture(page, "commands=show&scene=approval-cut", "light");
      const card = approvalCard(page);
      const code = card.locator(".request-summary code");
      await expect(code).toHaveText(/…$/);
      expect((await code.textContent())!.length).toBeLessThanOrEqual(73);
      const box = await card.boundingBox();
      expect(box!.height, size.name).toBeLessThan(size.phone ? 760 : 520);
      await context.close();
    }
  });

  test("F-167: the Always allow form shows the command exactly and each argument on its own", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    const card = approvalCard(page);
    await card.getByRole("button", { name: "Always allow…" }).click();
    const form = card.getByRole("group", { name: "Always allow" });
    await expect(form.locator("dt")).toHaveText([
      "Command",
      "Arguments",
      "Folder",
      "Runs on",
      "Bot",
    ]);
    await expect(form.locator("dd").first()).toHaveText(
      "mv /srv/media/transcode-cache /srv/scratch/transcode-cache",
    );
    await expect(form.getByRole("list", { name: "Arguments" }).locator("li")).toHaveText([
      "mv",
      "/srv/media/transcode-cache",
      "/srv/scratch/transcode-cache",
    ]);
  });

  test("F-168: a pending card says when it expires; an expired one says the command was not run", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    await expect(approvalCard(page).locator(".request-foot")).toHaveText(
      "Expires in 28 minutes; the command is not run if it does.",
    );
    await openFixture(page, "commands=show&scene=approval-expired", "light");
    const card = approvalCard(page);
    await expect(card.locator(".tag")).toHaveText("Expired");
    await card.locator("summary").first().click();
    await expect(card.locator(".request-resolved-body > p").first()).toHaveText(
      /^Expired at \d+:\d\d [AP]M without an answer\. The command was not run\.$/,
    );
  });

  test("F-169 F-418: Stop's cancellation, a closed request, and one still open after its run ended say exactly that", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-cancelled", "light");
    await expect(approvalCard(page).locator(".tag")).toHaveText("Cancelled");
    await approvalCard(page).locator("summary").first().click();
    await expect(
      approvalCard(page).getByText(
        "You stopped the run before answering. The command was not run.",
      ),
    ).toBeVisible();
    await openFixture(page, "commands=show&scene=approval-closed-ended", "light");
    await expect(approvalCard(page).locator(".tag")).toHaveText("Closed: the run ended");
    await openFixture(page, "commands=show&scene=approval-run-ended", "light");
    await expect(
      approvalCard(page).getByText(
        "Otto's run has ended. This request is still open, and you can still answer it.",
      ),
    ).toBeVisible();
    await expect(approvalCard(page).getByRole("button", { name: "Allow once" })).toBeVisible();
  });

  test("F-163: Raw shows the request as the gateway sent it; Escape closes it and returns focus to Raw", async ({
    page,
  }) => {
    await openFixture(page, "gateway=on&commands=show&scene=approval-pending", "light");
    const card = approvalCard(page);
    const raw = card.getByRole("button", { name: "Raw" });
    await raw.click();
    await expect(raw).toHaveAttribute("aria-expanded", "true");
    const panel = card.getByRole("region", { name: "What the gateway sent" });
    await expect(panel.locator(".code-label").first()).toHaveText(
      "The request record, as the gateway sent it (exec.approval.requested or exec.approval.list)",
    );
    await expect(panel.locator("pre").first()).toContainText('"allowedDecisions"');
    await expect(panel.getByRole("button", { name: "Copy approval id" })).toBeVisible();
    await panel.locator("pre").first().focus();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(raw).toBeFocused();
  });

  test("F-163 F-113: Raw shows the request, the record that settled it and what this app sent, each labelled, and says what it does not have", async ({
    page,
  }) => {
    const REQUEST =
      "The request record, as the gateway sent it (exec.approval.requested or exec.approval.list)";
    // Settled elsewhere: the gateway's event, and a line that this app sent nothing.
    await openFixture(page, "gateway=on&commands=show&scene=approval-denied", "light");
    let card = approvalCard(page);
    await card.locator("summary").first().click();
    await card.getByRole("button", { name: "Raw" }).click();
    let panel = card.getByRole("region", { name: "What the gateway sent" });
    await expect(panel.locator(".code-label")).toHaveText([
      REQUEST,
      "The event that settled it, as the gateway sent it (exec.approval.resolved)",
      "Identifiers",
    ]);
    await expect(panel.locator("pre").nth(1)).toContainText('"decision": "deny"');
    await expect(panel).toContainText("This app sent nothing to settle it.");
    await expect(panel).not.toContainText("did not receive");

    // No record of how it ended reached the engine: it says so, and shows nothing in its place.
    await openFixture(page, "gateway=on&commands=show&scene=approval-expired", "light");
    card = approvalCard(page);
    await card.locator("summary").first().click();
    await card.getByRole("button", { name: "Raw" }).click();
    panel = card.getByRole("region", { name: "What the gateway sent" });
    await expect(panel).toContainText(
      "This app did not receive the gateway's record of how it was settled.",
    );
    await expect(panel.locator("pre")).toHaveCount(1);

    // Decided here: the parameters sent, the gateway's reply and its event.
    await openFixture(page, "gateway=on&commands=show&scene=approval-pending", "light");
    card = approvalCard(page);
    await card.getByRole("button", { name: "Allow once" }).click();
    await expect(card.locator(".tag")).toHaveText("Allowed once");
    await card.locator("summary").first().click();
    await card.getByRole("button", { name: "Raw" }).click();
    panel = card.getByRole("region", { name: "What the gateway sent" });
    await expect(panel.locator(".code-label")).toHaveText([
      REQUEST,
      "The gateway's reply to this app's request, as sent (exec.approval.resolve)",
      "The event that settled it, as the gateway sent it (exec.approval.resolved)",
      "What this app sent (exec.approval.resolve)",
      "Identifiers",
    ]);
    await expect(panel.locator("pre").nth(3)).toContainText('"decision": "allow-once"');
    await expect(panel.locator("pre").nth(3)).toContainText('"id": "apr_5d2a"');
    await expect(panel).not.toContainText("did not receive");
    await expect(panel).not.toContainText("sent nothing");

    // A question answered here: the same, with the answer as sent.
    await openFixture(page, "gateway=on&commands=show&scene=question-single", "light");
    card = questionCard(page);
    await card.getByRole("button", { name: /A week/ }).click();
    await expect(card).toHaveAttribute("data-state", "answered");
    await card.getByRole("button", { name: "Raw" }).click();
    panel = card.getByRole("region", { name: "What the gateway sent" });
    await expect(panel.locator(".code-label")).toHaveText([
      "The question record, as the gateway sent it (question.requested or question.list)",
      "The gateway's reply to this app's request, as sent (question.resolve)",
      "The event that settled it, as the gateway sent it (question.resolved)",
      "What this app sent (question.resolve)",
      "Identifiers",
    ]);
    await expect(panel.locator("pre").nth(2)).toContainText('"status": "answered"');
    await expect(panel.locator("pre").nth(3)).toContainText('"A week"');

    // Dismissed elsewhere: its event, and nothing sent from here.
    await openFixture(page, "gateway=on&commands=show&scene=question-dismissed", "light");
    card = questionCard(page);
    await card.getByRole("button", { name: "Raw" }).click();
    panel = card.getByRole("region", { name: "What the gateway sent" });
    await expect(panel.locator(".code-label").nth(1)).toHaveText(
      "The event that settled it, as the gateway sent it (question.resolved)",
    );
    await expect(panel).toContainText("This app sent nothing to settle it.");

    await openFixture(page, "gateway=on&commands=show&scene=incoming-line", "light");
    const line = page.getByTestId("incoming-line");
    await line.locator("summary").click();
    await line.getByRole("button", { name: "Raw" }).click();
    panel = line.getByRole("region", { name: "What the gateway sent" });
    await expect(panel).toContainText(
      "This app does not keep the history row this message came from",
    );
    // Its text is kept, so Raw has it to the letter.
    await expect(panel.locator("pre")).toHaveText(/^Nov 16/);
  });

  test("F-163: a request this device can read but not answer has no decisions", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-readonly", "light");
    const card = approvalCard(page);
    await expect(
      card.getByText("You can read this request but not answer it from this device."),
    ).toBeVisible();
    await expect(card.getByRole("button", { name: /Allow|Deny/ })).toHaveCount(0);
  });

  test("F-163: on a connection without approval access neither the shortcut nor anything else sends a decision", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=approval-readonly", "light");
    await recordCommands(page);
    const card = approvalCard(page);
    await card.getByRole("button", { name: "Raw" }).focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await card.getByText("Show full request").click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await settle(page);
    expect(await sent(page)).toEqual([]);
    await expect(card).toHaveAttribute("data-state", "pending");
  });

  test("F-292: ⌘J on an approval focuses Allow once the whole request shows, and Show full request while it is cut", async ({
    page,
  }) => {
    const jump = async () => {
      // The card has arrived and is the task's pending one, and the page has focus, before the
      // key: the app's handler, attached before the first paint, reads the transcript then.
      await expect(approvalCard(page)).toBeVisible();
      await expect(approvalCard(page)).toHaveAttribute("data-pending", "true");
      // The page takes focus from a click on the transcript's corner, away from every control:
      // the middle of the page is the card's Always allow…, whose form takes focus a frame later.
      await page.getByTestId("transcript").click({ position: { x: 4, y: 4 } });
      await expect.poll(() => page.evaluate(() => document.hasFocus())).toBe(true);
      await expect(approvalCard(page)).not.toBeFocused();
      await page.keyboard.press("ControlOrMeta+j");
    };
    await openFixture(page, "commands=show&scene=approval-pending", "light");
    await jump();
    await expect(approvalCard(page).getByRole("button", { name: "Allow once" })).toBeFocused();

    await openFixture(page, "commands=show&scene=approval-cut", "light");
    await jump();
    await expect(approvalCard(page).locator(".request-full summary")).toBeFocused();
    // Read whole and on screen, the request lets ⌘J go to Allow.
    await approvalCard(page).getByRole("button", { name: "Read the whole request" }).click();
    await expect(approvalCard(page).getByRole("button", { name: "Allow once" })).toBeVisible();
    await jump();
    await expect(approvalCard(page).getByRole("button", { name: "Allow once" })).toBeFocused();
  });
});

test.describe("question cards", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-112: a question shows its text, Dismiss, lettered options with their descriptions, and the own-answer field", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-single", "light");
    const card = page.getByRole("region", {
      name: "Otto asks: How long should I keep the cache in /srv/scratch before deleting it?",
    });
    await expect(card.getByRole("button", { name: "Dismiss Otto's question" })).toBeVisible();
    const options = card.getByRole("group").getByRole("button");
    await expect(options.locator(".option-key")).toHaveText(["A", "B", "C", "D"]);
    await expect(options.nth(0)).toContainText("A weekDelete it next Monday");
    await expect(options.nth(1).locator(".option-sub")).toHaveCount(0);
    await expect(card.getByPlaceholder("Type your own answer")).toBeVisible();
  });

  test("#8426: choices that send are buttons under the question and arrows only move focus", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-single", "light");
    const card = questionCard(page);
    const choices = card.getByRole("group", { name: /How long should I keep/ }).getByRole("button");
    await expect(choices).toHaveCount(4);
    await choices.first().press("ArrowDown");
    await expect(choices.nth(1)).toBeFocused();
    await expect(choices.nth(1)).toBeEnabled();
    await hold(page);
    await page.keyboard.press("a");
    await expect(choices.first()).toHaveAttribute("aria-pressed", "true");
    await release(page);
    await expect(card.locator(".answer")).toHaveText("AA week");
  });

  test("F-113: choosing an option answers at once; the card keeps the title and shrinks to the answer with a check", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-single", "light");
    await recordCommands(page);
    const card = questionCard(page);
    await card.getByRole("button", { name: /A week/ }).click();
    await expect(card).toHaveAttribute("data-state", "answered");
    await expect(card.locator(".request-title")).toHaveText(
      "How long should I keep the cache in /srv/scratch before deleting it?",
    );
    await expect(card.locator(".answer")).toHaveText(["AA week"]);
    await expect(card.locator(".answer .glyph[data-state=check]")).toHaveCount(1);
    expect(await sent(page)).toEqual([
      {
        type: "answerQuestion",
        key: "agent:otto:transcode-cache",
        questionId: QUESTION_ID,
        answers: { keep_cache: [{ option: 0 }] },
        // The bot waits for it: an answer that comes after a Stop starts no other run (#6447).
        liveOnly: true,
        // Where the card was drawn (#1255).
        stamp: { gatewayId: expect.any(String), target: 0 },
      },
    ]);
  });

  test("F-113: once answered, the question is not repeated as a message, also after history brings the run's later rows", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-single", "light");
    const card = questionCard(page);
    await card.getByRole("button", { name: /A week/ }).click();
    await expect(card).toHaveAttribute("data-state", "answered");
    // History then holds the ask_user call and the bot's next reply, as the gateway records them.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState(change: (state: Record<string, unknown>) => unknown): void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const transcripts = state.transcripts as Record<string, { items: unknown[] }>;
        const key = "agent:otto:transcode-cache";
        const transcript = transcripts[key]!;
        const question = "How long should I keep the cache in /srv/scratch before deleting it?";
        return {
          ...state,
          transcripts: {
            ...transcripts,
            [key]: {
              ...transcript,
              items: [
                ...transcript.items,
                {
                  id: "h-ask:1",
                  role: "assistant",
                  timestamp: Date.now(),
                  model: null,
                  blocks: [
                    {
                      kind: "tool-call",
                      callId: "call_ask",
                      name: "ask_user",
                      argumentsText: JSON.stringify({ questions: [{ question }] }, null, 2),
                      result: { isError: false, text: JSON.stringify({ status: "answered" }) },
                    },
                  ],
                },
                {
                  id: "h-reply:2",
                  role: "assistant",
                  timestamp: Date.now(),
                  model: null,
                  blocks: [{ kind: "text", text: "Keeping it for a week, then deleting it." }],
                },
              ],
            },
          },
        };
      });
    });
    await expect(page.getByText("Keeping it for a week, then deleting it.")).toBeVisible();
    await expect(
      page.locator(".bubble", { hasText: "How long should I keep the cache" }),
    ).toHaveCount(0);
    await expect(card.locator(".request-title")).toHaveText(
      "How long should I keep the cache in /srv/scratch before deleting it?",
    );
  });

  test("F-114: several answers: Choose all that apply, two chosen, Send answer, both answered", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-multi", "light");
    await recordCommands(page);
    const card = questionCard(page);
    await expect(card.getByText("Choose all that apply.")).toBeVisible();
    const send = card.getByRole("button", { name: "Send answer" });
    await expect(send).toBeDisabled();
    await card.getByRole("checkbox", { name: /media-box/ }).click();
    await card.getByRole("checkbox", { name: /attic-nas/ }).click();
    await expect(card.getByText("2 chosen")).toBeVisible();
    await send.click();
    await expect(card.locator(".answer")).toHaveText(["Amedia-box", "Cattic-nas"]);
    expect((await sent(page)).at(-1)).toMatchObject({
      answers: { machines: [{ option: 0 }, { option: 2 }] },
    });
  });

  test("F-303: a typed answer is sent as typed and shown answered; typing clears chosen options and choosing clears the text", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-three", "light");
    const card = questionCard(page);
    const first = card.locator(".question").first();
    await first.getByRole("radio", { name: /A month/ }).click();
    await first.getByPlaceholder("Type your own answer").fill("Two weeks");
    await expect(first.getByRole("radio", { name: /A month/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await first.getByRole("radio", { name: /A month/ }).click();
    await expect(first.getByPlaceholder("Type your own answer")).toHaveValue("");

    await openFixture(page, "commands=show&scene=question-single", "light");
    await recordCommands(page);
    const single = questionCard(page);
    await single.getByPlaceholder("Type your own answer").fill("Two weeks, then ask me");
    await single.getByPlaceholder("Type your own answer").press("Enter");
    await expect(single.locator(".answer")).toHaveText(["Two weeks, then ask me"]);
    expect((await sent(page)).at(-1)).toMatchObject({
      answers: { keep_cache: ["Two weeks, then ask me"] },
    });
  });

  test("F-302: Dismiss sends no answer, folds the card to Dismissed, and the run is running again", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-single", "light");
    await recordCommands(page);
    expect((await transcript(page)).runs[0]!.state).toBe("waiting");
    await questionCard(page).getByRole("button", { name: "Dismiss Otto's question" }).click();
    await expect(questionCard(page).locator(".answer")).toHaveText(["Dismissed"]);
    expect((await sent(page)).at(-1)).toEqual({
      type: "dismissQuestion",
      key: "agent:otto:transcode-cache",
      questionId: QUESTION_ID,
      stamp: { gatewayId: expect.any(String), target: 0 },
    });
    expect((await transcript(page)).runs[0]!.state).toBe("running");
  });

  test("F-112 F-303: keyboard: one tab stop, arrows move, letters choose; Escape clears a draft, then dismisses; ⌘↵ sends from the typed field", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-multi", "light");
    await recordCommands(page);
    const card = questionCard(page);
    await card.getByRole("checkbox").first().focus();
    await page.keyboard.press("ArrowDown");
    await expect(card.getByRole("checkbox").nth(1)).toBeFocused();
    await page.keyboard.press("c");
    await expect(card.getByRole("checkbox").nth(2)).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Space");
    await expect(card.getByRole("checkbox").nth(2)).toHaveAttribute("aria-checked", "false");
    // Only one option takes Tab: the next stop is the typed field.
    await page.keyboard.press("Tab");
    await expect(card.getByPlaceholder("Type your own answer")).toBeFocused();
    await page.keyboard.type("All three");
    await page.keyboard.press("Escape");
    await expect(card.getByPlaceholder("Type your own answer")).toHaveValue("");
    await expect(card).toHaveAttribute("data-state", "pending");
    await page.keyboard.type("All three");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(card.locator(".answer")).toHaveText(["All three"]);

    await openFixture(page, "commands=show&scene=question-single", "light");
    await recordCommands(page);
    await questionCard(page).getByRole("group").getByRole("button").first().focus();
    await page.keyboard.press("Escape");
    await expect(questionCard(page).locator(".answer")).toHaveText(["Dismissed"]);
  });

  test("F-112 F-303 F-302: after a typed answer, its send button or Dismiss, focus is on the settled card", async ({
    page,
  }) => {
    const settledFocused = () =>
      page.evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        return active?.dataset.testid === "question-card" && active.dataset.state !== "pending";
      });
    await openFixture(page, "gateway=on&commands=show&scene=question-single", "light");
    const field = questionCard(page).getByPlaceholder("Type your own answer");
    await field.fill("Two weeks");
    await field.press("Enter");
    await expect(questionCard(page)).toHaveAttribute("data-state", "answered");
    expect(await settledFocused()).toBe(true);

    await openFixture(page, "gateway=on&commands=show&scene=question-single", "light");
    await questionCard(page).getByPlaceholder("Type your own answer").fill("Two weeks");
    await questionCard(page).getByRole("button", { name: "Send this answer" }).click();
    await expect(questionCard(page)).toHaveAttribute("data-state", "answered");
    expect(await settledFocused()).toBe(true);

    await openFixture(page, "gateway=on&commands=show&scene=question-single", "light");
    await questionCard(page).getByRole("button", { name: "Dismiss Otto's question" }).click();
    await expect(questionCard(page)).toHaveAttribute("data-state", "dismissed");
    expect(await settledFocused()).toBe(true);

    await openFixture(page, "gateway=on&commands=show&scene=question-three", "light");
    const card = questionCard(page);
    await card.locator(".question").nth(0).getByRole("radio").first().click();
    await card.locator(".question").nth(1).getByRole("checkbox").first().click();
    await card.locator(".question").nth(2).getByRole("radio").first().click();
    await card.getByRole("button", { name: "Send answers" }).click();
    await expect(card).toHaveAttribute("data-state", "answered");
    expect(await settledFocused()).toBe(true);
  });

  test("F-729: a typed answer and a chosen option not yet sent stay while another bot is open; the next question starts empty", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-three", "light");
    const card = questionCard(page);
    const field = card.locator(".question").nth(0).getByPlaceholder("Type your own answer");
    const attic = card
      .locator(".question")
      .nth(1)
      .getByRole("checkbox", { name: /attic-nas/ });
    await field.fill("Two weeks");
    await attic.click();

    const bots = page.getByTestId("bot-list");
    await bots.getByRole("button", { name: /^Pip(,|$)/ }).click();
    await expect(card).toHaveCount(0);
    await bots.getByRole("button", { name: /^Otto(,|$)/ }).click();
    await page
      .getByTestId("task-list")
      .getByRole("button", { name: /transcode/i })
      .first()
      .click();

    await expect(field).toHaveValue("Two weeks");
    await expect(attic).toHaveAttribute("aria-checked", "true");
    await expect(card.getByText("2 of 3 answered")).toBeVisible();
    await card.locator(".question").nth(2).getByRole("radio").first().click();
    await card.getByRole("button", { name: "Send answers" }).click();
    await expect(card).toHaveAttribute("data-state", "answered");

    // The bot asks the same questions again, as a new question.
    await page.evaluate((key) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[key]!;
        const asked = transcript.questions[0]!;
        const again = {
          ...asked,
          id: "ask_again",
          status: "pending" as const,
          answers: null,
          sent: null,
        };
        const questions = [...transcript.questions, again];
        return {
          ...state,
          transcripts: { ...state.transcripts, [key]: { ...transcript, questions } },
        };
      });
    }, "agent:otto:transcode-cache");
    const next = page.locator('[data-testid="question-card"][data-state="pending"]');
    await expect(next.getByPlaceholder("Type your own answer").first()).toHaveValue("");
    await expect(next.getByRole("checkbox", { name: /attic-nas/ })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(next.getByText("0 of 3 answered")).toBeVisible();
  });

  test("#4281: a typed answer to a late question stays while another bot is open, and goes once it is sent", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=late-question-needs", "light");
    const card = page.getByTestId("late-question-card");
    const field = card.getByPlaceholder("Type your own answer");
    const bots = page.getByTestId("bot-list");
    const awayAndBack = async () => {
      await bots.getByRole("button", { name: /^Pip(,|$)/ }).click();
      await expect(card).toHaveCount(0);
      await bots.getByRole("button", { name: /^Otto(,|$)/ }).click();
      await page
        .getByTestId("task-list")
        .getByRole("button", { name: /transcode/i })
        .first()
        .click();
    };
    await field.fill("Ten days");
    await awayAndBack();
    await expect(field).toHaveValue("Ten days");

    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
      };
      const { invoke } = clawtrateFixture;
      clawtrateFixture.invoke = async (command) =>
        command.type === "answerLateQuestion" ? { messageId: "m-late" } : invoke(command);
    });
    await card.getByRole("button", { name: "Send this answer" }).click();
    await expect(card).not.toHaveAttribute("aria-busy", "true");
    await awayAndBack();
    await expect(field).toHaveValue("");
  });

  test("#5578: a held key sends no answer to a question, from an option, the typed field or the shortcut, and a new press does", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-single", "light");
    await recordCommands(page);
    const answers = async () =>
      (await sent(page)).filter((command) => command.type === "answerQuestion");
    await questionCard(page).getByRole("group").getByRole("button").first().focus();
    for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
    const field = questionCard(page).getByPlaceholder("Type your own answer");
    await field.fill("Two weeks");
    await repeatsAlone(page, "Enter");
    await repeatsAlone(page, "Enter", true);
    await settle(page);
    expect(await answers()).toEqual([]);
    await expect(field).toHaveValue("Two weeks");
    await field.press("Enter");
    await expect.poll(answers).toHaveLength(1);
  });

  test("#5578: a held Enter sends no answer to a late question, and a new one does", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=late-question-needs", "light");
    await recordCommands(page);
    const answers = async () =>
      (await sent(page)).filter((command) => command.type === "answerLateQuestion");
    const card = page.getByTestId("late-question-card");
    await card.getByRole("group").getByRole("button").first().focus();
    for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
    const field = card.getByPlaceholder("Type your own answer");
    await field.fill("Ten days");
    await repeatsAlone(page, "Enter");
    await settle(page);
    expect(await answers()).toEqual([]);
    await expect(field).toHaveValue("Ten days");
    await field.press("Enter");
    await expect.poll(answers).toHaveLength(1);
  });

  test("F-303: ⌘↵ in a single question's typed field sends the answer once", async ({ page }) => {
    await openFixture(page, "commands=show&scene=question-single", "light");
    await recordCommands(page);
    const field = questionCard(page).getByPlaceholder("Type your own answer");
    await field.fill("Two weeks");
    await field.press("ControlOrMeta+Enter");
    await expect(questionCard(page)).toHaveAttribute("data-state", "answered");
    expect((await sent(page)).filter((command) => command.type === "answerQuestion")).toHaveLength(
      1,
    );
  });

  test("F-303: Enter or Escape that ends a text composition in the typed field keeps the words and sends nothing", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-single", "light");
    await recordCommands(page);
    const field = questionCard(page).getByPlaceholder("Type your own answer");
    await field.fill("二週間");
    for (const key of ["Enter", "Escape"]) {
      await field.dispatchEvent("keydown", { key, isComposing: true, bubbles: true });
      await expect(field).toHaveValue("二週間");
    }
    await expect(questionCard(page)).toHaveAttribute("data-state", "pending");
    expect((await sent(page)).filter((command) => command.type === "answerQuestion")).toEqual([]);
    await field.press("Enter");
    await expect(questionCard(page).locator(".answer")).toHaveText(["二週間"]);
  });

  test("F-112: with three questions nothing is sent until each has an answer", async ({ page }) => {
    await openFixture(page, "commands=show&scene=question-three", "light");
    await recordCommands(page);
    const card = questionCard(page);
    await expect(card.getByRole("heading", { name: "Otto has 3 questions" })).toBeVisible();
    await expect(card.locator(".question-title > span:first-child")).toHaveText([
      "1 of 3",
      "2 of 3",
      "3 of 3",
    ]);
    const send = card.getByRole("button", { name: "Send answers" });
    await card.locator(".question").nth(0).getByRole("radio").first().click();
    await card.locator(".question").nth(1).getByRole("checkbox").first().click();
    await expect(card.getByText("2 of 3 answered")).toBeVisible();
    await expect(send).toBeDisabled();
    expect(await sent(page)).toEqual([]);
    await card.locator(".question").nth(2).getByRole("radio").last().click();
    await send.click();
    await expect(card).toHaveAttribute("data-state", "answered");
    expect((await sent(page)).at(-1)).toMatchObject({
      answers: { keep_cache: [{ option: 0 }], machines: [{ option: 0 }], when: [{ option: 1 }] },
    });
  });

  test("F-112: a question record outside the ordinary subset is readable, with Raw, and cannot be answered", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=question-unanswerable", "light");
    const card = questionCard(page);
    await expect(
      card.getByRole("heading", { name: "Otto asked something this app can't answer yet" }),
    ).toBeVisible();
    await expect(card.getByText("Sign in to the backup provider, then confirm.")).toBeVisible();
    await expect(card.getByRole("radio")).toHaveCount(0);
    await expect(card.getByRole("textbox")).toHaveCount(0);
    await expect(card.getByRole("button", { name: /Dismiss/ })).toHaveCount(0);
    await card.getByRole("button", { name: "Raw" }).click();
    await expect(card.getByRole("region", { name: "What this Mac sent" })).toContainText(
      '"presentation": "form"',
    );
  });
});

test.describe("Messaged cards", () => {
  test.use(contextFor(WIDE, "light"));

  test("F-119 F-122: the folded line shows the recipient's avatar, Messaged and its name, the first line and the state", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=messaged-working", "light");
    const card = page.getByTestId("messaged-card");
    const line = card.locator("summary");
    await expect(line).toHaveAccessibleName(
      "Messaged Marlow: Write a two-line entry for the house log: the weekly backup finished, 41 GB across three machines. Working.",
    );
    await expect(line.locator(".peer-line-verb")).toHaveText("Messaged");
    await expect(line.locator(".peer-line-who")).toHaveText("Marlow");
    await expect(line.locator(".peer-line-first")).toHaveText(/^Write a two-line entry/);
    await expect(line.locator(":scope > .avatar")).toBeVisible();
    await expect(line.locator(".state")).toHaveText("Working");
    // It sits under the message that started its run.
    const user = page.locator('.msg[data-role="user"]').first();
    const [userBox, cardBox] = await Promise.all([user.boundingBox(), card.boundingBox()]);
    expect(cardBox!.y).toBeGreaterThan(userBox!.y + userBox!.height - 1);
  });

  test("F-119 F-122: while the message is in flight the recipient works and a sweep crosses the line; once confirmed, both stop", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=messaged-started", "light");
    const started = page.getByTestId("messaged-card");
    const line = started.locator(":scope > summary");
    // Only the call's start is known: a short verb, and no word that claims more.
    await expect(line.locator(".peer-line-verb")).toHaveText("Messaging");
    await expect(line.locator(".state")).toHaveCount(0);
    await expect(line).toHaveAccessibleName(/^Messaging Marlow: .* Call started\.$/);
    await expect(started).toHaveAttribute("data-live", "");
    await expect(line.locator(":scope > .avatar .creature")).toHaveAttribute(
      "data-state",
      "working",
    );
    expect(
      await line.evaluate((element) => getComputedStyle(element, "::after").animationName),
    ).toBe("peer-line-sweep");
    for (const [scene, live] of [
      ["messaged-working", true],
      ["messaged-replied", false],
      ["messaged-approval", false],
    ] as const) {
      await openFixture(page, `commands=show&scene=${scene}`, "light");
      const card = page.getByTestId("messaged-card").last();
      await expect(card.locator(":scope > summary > .peer-line-verb"), scene).toHaveText(
        "Messaged",
      );
      if (live) await expect(card, scene).toHaveAttribute("data-live", "");
      else await expect(card, scene).not.toHaveAttribute("data-live");
      await expect(card.locator(":scope > summary > .avatar .creature"), scene).toHaveAttribute(
        "data-state",
        live ? "working" : "idle",
      );
    }
    // A state that needs the person reads on the folded line.
    await expect(
      page.getByTestId("messaged-card").last().locator(":scope > summary > .state"),
    ).toHaveText("Waiting for approval");
  });

  test("F-122: when the recipient's run confirms its outcome, the working recipient lands once and the line settles", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=messaged-working", "light");
    const card = page.getByTestId("messaged-card");
    await expect(card).toHaveAttribute("data-live", "");
    await expect(card).not.toHaveAttribute("data-landed");
    // Marlow's run ends, as its own events would say.
    await page.evaluate((key) => {
      type Run = { state: string; endedAt: number | null };
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState(
              change: (s: {
                transcripts: Record<string, { linkedRuns: Record<string, Run> }>;
              }) => unknown,
            ): void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((s) => {
        const t = s.transcripts[key]!;
        const linkedRuns = Object.fromEntries(
          Object.entries(t.linkedRuns).map(([id, run]) => [
            id,
            { ...run, state: "stopped", endedAt: Date.now() },
          ]),
        );
        return { ...s, transcripts: { ...s.transcripts, [key]: { ...t, linkedRuns } } };
      });
    }, "agent:otto:transcode-cache");
    await expect(card).toHaveAttribute("data-landed", "");
    await expect(card).toHaveAttribute("data-state", "recipient-stopped");
    await expect(card).not.toHaveAttribute("data-live");
    await expect(card.locator(":scope > summary > .state")).toHaveText("Recipient stopped");
    await expect(card.locator(":scope > summary > .avatar .creature")).toHaveAttribute(
      "data-state",
      "idle",
    );
    // The landing plays once, then the line is still.
    await expect(card).not.toHaveAttribute("data-landed", { timeout: 3_000 });
  });

  test("F-121: the card opens in place and folds again; nothing above it moves", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=messaged-replied", "light");
    const card = page.getByTestId("messaged-card").last();
    const above = page.locator('.msg[data-role="user"]').first();
    const before = await above.boundingBox();
    await card.locator("summary").click();
    await expect(card).toHaveAttribute("open", "");
    expect(await above.boundingBox()).toEqual(before);
    await card.locator("summary").click();
    await expect(card).not.toHaveAttribute("open", "");
    expect(await above.boundingBox()).toEqual(before);
  });

  test("F-123: open, the card shows the exact text sent and the reply, each with its time", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=messaged-replied", "light");
    const card = page.getByTestId("messaged-card").last();
    await card.locator("summary").click();
    const items = card.locator(".exchange-item");
    await expect(items.nth(0).locator(".exchange-meta")).toHaveText(/^Ottosent\d+:\d\d [AP]M$/);
    await expect(items.nth(0).locator(".exchange-text")).toHaveText(
      "Write a two-line entry for the house log: the weekly backup finished, 41 GB across three machines.",
    );
    await expect(items.nth(1).locator(".exchange-meta")).toHaveText(
      /^Marlowreplied\d+:\d\d [AP]M$/,
    );
    await expect(items.nth(1).locator(".exchange-text")).toHaveText(
      "Nov 16 — Weekly backup finished cleanly.\n41 GB across media-box, garage-pi and attic-nas.",
    );
  });

  test("F-122 F-134: the outgoing row says sent only where the message is known to have gone; a finished recipient run claims no missing reply", async ({
    page,
  }) => {
    const verb = async (scene: string, testId: string) => {
      await openFixture(page, `commands=show&scene=${scene}`, "light");
      const card = page.getByTestId(testId).last();
      await card.locator("summary").click();
      return card
        .locator(".exchange-item")
        .first()
        .locator(".exchange-meta span")
        .first()
        .textContent();
    };
    for (const scene of [
      "messaged-started",
      "messaged-approval",
      "messaged-not-sent",
      "messaged-unknown",
      "messaged-failed",
      "messaged-blocked",
    ]) {
      expect(await verb(scene, "messaged-card"), scene).toBe("asked to send");
    }
    for (const scene of ["messaged-sent", "messaged-replied", "messaged-no-reply"]) {
      expect(await verb(scene, "messaged-card"), scene).toBe("sent");
    }
    for (const scene of ["t3-sending", "t3-refused", "t3-failed", "t3-unknown"]) {
      expect(await verb(scene, "t3-card"), scene).toBe("asked to send");
    }
    for (const scene of ["t3-sent", "t3-queued", "t3-answered", "t3-started"]) {
      expect(await verb(scene, "t3-card"), scene).toBe("sent");
    }
    await openFixture(page, "commands=show&scene=received-completed", "light");
    const received = page.getByTestId("received-card");
    await received.locator("summary").click();
    await expect(received.getByText("This run has finished.")).toBeVisible();
    await expect(received).not.toContainText("without a reply");
  });

  test("F-124: Open in Marlow opens Marlow's task at its Message from Otto card; Open in Otto comes back with the card still open", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=messaged-working", "light");
    const card = page.getByTestId("messaged-card");
    await card.locator("summary").click();
    await card.getByRole("button", { name: "Open this message in Marlow's task" }).click();
    await expect(page.locator(".title-pill")).toContainText("House log");
    const received = page.getByTestId("received-card");
    await expect(received).toHaveAttribute("open", "");
    await expect(received.locator("summary")).toBeFocused();
    await received.getByRole("button", { name: "Open this message in Otto's task" }).click();
    await expect(page.locator(".title-pill")).toContainText("Tidy the transcode cache");
    const back = page.getByTestId("messaged-card");
    await expect(back).toHaveAttribute("open", "");
    await expect(
      back.getByRole("button", { name: "Open this message in Marlow's task" }),
    ).toBeFocused();
  });

  test("F-124: Open in Marlow waits for its Message from Otto card when Marlow's task shows its runs before its history has loaded", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=messaged-working", "light");
    type Fixture = {
      clawtrateFixture: {
        setState(
          change: (s: { transcripts: Record<string, Record<string, unknown>> }) => unknown,
        ): void;
      };
      heldHistory?: Record<string, unknown>;
    };
    // Marlow's task as it opens: its runs known, its history still loading.
    await page.evaluate((key) => {
      const w = window as unknown as Fixture;
      w.clawtrateFixture.setState((s) => {
        const t = s.transcripts[key]!;
        w.heldHistory = t;
        return {
          ...s,
          transcripts: {
            ...s.transcripts,
            [key]: { ...t, status: "loading", items: [], interSession: [] },
          },
        };
      });
    }, "agent:marlow:house-log");
    const card = page.getByTestId("messaged-card");
    await card.locator("summary").click();
    await card.getByRole("button", { name: "Open this message in Marlow's task" }).click();
    await expect(page.locator(".title-pill")).toContainText("House log");
    await expect(page.getByTestId("received-card")).toHaveCount(0);
    await settle(page);
    // The history arrives, and with it the card the arrival was for.
    await page.evaluate((key) => {
      const w = window as unknown as Fixture;
      w.clawtrateFixture.setState((s) => ({
        ...s,
        transcripts: { ...s.transcripts, [key]: w.heldHistory! },
      }));
    }, "agent:marlow:house-log");
    const received = page.getByTestId("received-card");
    await expect(received).toHaveAttribute("open", "");
    await expect(received.locator("summary")).toBeFocused();
  });

  test("F-124: coming back from Marlow's task, by Open in Otto or ⌘[, restores the transcript's place, the open card and focus", async ({
    page,
  }) => {
    for (const back of ["button", "shortcut"] as const) {
      await openFixture(page, "commands=show&scene=messaged-return", "light");
      const scroller = page.getByTestId("transcript");
      const card = page.getByTestId("messaged-card");
      await card.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await scroller.evaluate((element) => {
        element.scrollTop -= 120;
        element.dispatchEvent(new Event("scroll"));
      });
      await card.locator("summary").click();
      await settle(page);
      const before = {
        top: await scroller.evaluate((element) => element.scrollTop),
        card: (await card.boundingBox())!.y,
      };
      expect(before.top, "the reader is away from the end").toBeLessThan(
        await scroller.evaluate((element) => element.scrollHeight - element.clientHeight - 200),
      );
      await card.getByRole("button", { name: "Open this message in Marlow's task" }).click();
      await expect(page.locator(".title-pill")).toContainText("House log");
      if (back === "button") {
        await page
          .getByTestId("received-card")
          .getByRole("button", { name: "Open this message in Otto's task" })
          .click();
      } else {
        await page.keyboard.press("ControlOrMeta+BracketLeft");
      }
      await expect(page.locator(".title-pill")).toContainText("Tidy the transcode cache");
      const returned = page.getByTestId("messaged-card");
      await expect(returned).toHaveAttribute("open", "");
      await expect(
        returned.getByRole("button", { name: "Open this message in Marlow's task" }),
      ).toBeFocused();
      await settle(page);
      const after = {
        top: await page.getByTestId("transcript").evaluate((element) => element.scrollTop),
        card: (await returned.boundingBox())!.y,
      };
      expect(Math.abs(after.top - before.top), back).toBeLessThanOrEqual(2);
      expect(Math.abs(after.card - before.card), back).toBeLessThanOrEqual(2);
    }
  });

  test("F-434 F-469: a recipient's stop, wait and finish read on the sender's card as the recipient's run established them", async ({
    page,
  }) => {
    const word = async (scene: string) => {
      await openFixture(page, `commands=show&scene=${scene}`, "light");
      return page.getByTestId("messaged-card").last().locator("summary .state").textContent();
    };
    expect(await word("messaged-recipient-stopped")).toBe("Recipient stopped");
    expect(await word("messaged-recipient-waiting")).toBe("Recipient waiting");
    expect(await word("messaged-no-reply")).toBe("Finished");
    expect(await word("messaged-recipient-failed")).toBe("Recipient failed");
  });

  test("F-125 F-469: the receiving task starts with a Message from line: the sender's Clawling and name, the first line and the run's own state", async ({
    page,
  }) => {
    const states: Record<string, string> = {
      "received-working": "Working",
      "received-waiting": "Waiting for you",
      "received-completed": "Completed",
      "received-failed": "Failed",
      "received-stopped": "Stopped",
    };
    for (const [scene, state] of Object.entries(states)) {
      await openFixture(page, `commands=show&scene=${scene}`, "light");
      const card = page.getByTestId("received-card");
      const line = card.locator(":scope > summary");
      await expect(line.locator(".peer-line-verb")).toHaveText("Message from");
      await expect(line.locator(".peer-line-who")).toHaveText("Otto");
      await expect(line.locator(":scope > .avatar")).toBeVisible();
      await expect(line.locator(".peer-line-first")).toHaveText(/^Write a two-line entry/);
      await expect(line.locator(".state"), scene).toHaveText(state);
      await expect(line).toHaveAccessibleName(
        `Message from Otto: Write a two-line entry for the house log: the weekly backup finished, 41 GB across three machines. ${state}.`,
      );
      // Only the run in flight moves, and the sender's Clawling only rests.
      if (scene === "received-working") await expect(card, scene).toHaveAttribute("data-live", "");
      else await expect(card, scene).not.toHaveAttribute("data-live");
      await expect(line.locator(":scope > .avatar .creature"), scene).toHaveAttribute(
        "data-state",
        "idle",
      );
    }
    await page.getByTestId("received-card").locator("summary").click();
    await expect(
      page.getByTestId("received-card").getByText("This run was stopped before it replied."),
    ).toBeVisible();
  });

  test("F-125: a run that waits its turn reads Queued and is in flight; one whose end nothing showed reads Unknown; an ending run lands once", async ({
    page,
  }) => {
    const KEY = "agent:marlow:house-log";
    type Run = { id: string; state: string; outcomeKnown: boolean; endedAt: number | null };
    const setRun = (change: Partial<Run>) =>
      page.evaluate(
        ({ key, change }) => {
          const fixture = (
            window as unknown as {
              clawtrateFixture: {
                setState(
                  update: (s: { transcripts: Record<string, { runs: Run[] }> }) => unknown,
                ): void;
              };
            }
          ).clawtrateFixture;
          fixture.setState((s) => {
            const t = s.transcripts[key]!;
            const runs = t.runs.map((run) => ({ ...run, ...change }));
            return { ...s, transcripts: { ...s.transcripts, [key]: { ...t, runs } } };
          });
        },
        { key: KEY, change },
      );
    await openFixture(page, "commands=show&scene=received-working", "light");
    const card = page.getByTestId("received-card");
    const state = card.locator(":scope > summary > .state");
    await setRun({ state: "queued" });
    await expect(state).toHaveText("Queued");
    await expect(card).toHaveAttribute("data-live", "");
    await expect(card).not.toHaveAttribute("data-landed");
    await setRun({ state: "completed", outcomeKnown: false, endedAt: Date.now() });
    await expect(card).toHaveAttribute("data-landed", "");
    await expect(state).toHaveText("Unknown");
    await expect(card).not.toHaveAttribute("data-live");
    await expect(card).not.toHaveAttribute("data-landed", { timeout: 3_000 });
    await card.locator(":scope > summary").click();
    await expect(card.getByText("How this run ended is not known.")).toBeVisible();
  });

  test("F-125: with reduced motion a Message from line keeps its words and nothing on it moves", async ({
    page,
  }) => {
    await page.clock.setFixedTime(NOW);
    await page.goto("/?scene=received-working&theme=light&motion=reduce");
    await page.locator(".app").waitFor();
    const line = page.getByTestId("received-card").locator(":scope > summary");
    await expect(line.locator(".state")).toHaveText("Working");
    const sweep = await line.evaluate((element) => {
      const style = getComputedStyle(element, "::after");
      return [style.animationName, style.opacity];
    });
    expect(sweep).toEqual(["none", "0"]);
    for (const part of await line.locator("[data-motion-part]").all())
      await expect(part).toHaveCSS("animation-name", "none");
  });

  test("F-120: a reply no identifier ties to a card arrives as a Message from line that opens to the message and its Raw", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=incoming-line", "light");
    const line = page.getByTestId("incoming-line");
    await expect(line.locator("summary")).toHaveText("Message from Marlow");
    await line.locator("summary").click();
    await expect(line.locator(".exchange-text")).toHaveText(/^Nov 16/);
    await line.getByRole("button", { name: "Raw" }).click();
    await expect(line.locator(".raw-panel pre")).toHaveText(/^Nov 16/);
  });

  test("F-122 F-134: while the connection is lost a Working card reads Last seen working, and with reduced motion nothing on a card moves", async ({
    page,
  }) => {
    await openFixture(page, "commands=show&scene=messaged-last-seen", "light");
    const lost = page.getByTestId("messaged-card");
    await expect(lost.locator("summary .state")).toHaveText("Last seen working");
    // Nothing on the line moves: no sweep, and the recipient holds still.
    await expect(lost).not.toHaveAttribute("data-live");
    for (const part of await lost.locator("summary [data-motion-part]").all())
      await expect(part).toHaveCSS("animation-name", "none");
    for (const scene of ["messaged-working", "messaged-started"]) {
      await page.goto(`/?scene=${scene}&theme=light&motion=reduce`);
      await page.locator(".app").waitFor();
      const line = page.getByTestId("messaged-card").locator(":scope > summary");
      // The words stay; the sweep is not seen and the working recipient holds a still pose.
      await expect(line.locator(".peer-line-who"), scene).toHaveText("Marlow");
      const sweep = await line.evaluate((element) => {
        const style = getComputedStyle(element, "::after");
        return [style.animationName, style.opacity];
      });
      expect(sweep, scene).toEqual(["none", "0"]);
      for (const part of await line.locator("[data-motion-part]").all())
        await expect(part, scene).toHaveCSS("animation-name", "none");
    }
    for (const scene of ["t3-sending"]) {
      await page.goto(`/?scene=${scene}&theme=light&motion=reduce`);
      await page.locator(".app").waitFor();
      const glyph = page.locator(".card summary .state .glyph").first();
      const pseudo = await glyph.evaluate(
        (element) => getComputedStyle(element, "::before").animationName,
      );
      expect(pseudo, scene).toBe("none");
    }
  });
});

test.describe("Messaged T3 Code cards", () => {
  test.use(contextFor(WIDE, "light"));

  test("#48: the folded card shows T3 Code's mark, the first line sent and one state word", async ({
    page,
  }) => {
    const states: Record<string, string> = {
      "t3-sending": "Sending",
      "t3-last-seen": "Last seen sending",
      "t3-sent": "Sent",
      "t3-queued": "Sent",
      "t3-answered": "Sent",
      "t3-started": "Sent",
      "t3-refused": "Not sent",
      "t3-failed": "Not sent",
      "t3-unknown": "Delivery unknown",
    };
    for (const [scene, state] of Object.entries(states)) {
      await openFixture(page, `commands=show&scene=${scene}`, "light");
      const line = page.getByTestId("t3-card").locator("summary");
      await expect(line.locator(".messaged-verb"), scene).toHaveText("Messaged");
      await expect(line.locator(".messaged-who"), scene).toHaveText("T3 Code");
      await expect(line.locator(".agent-mark svg"), scene).toBeVisible();
      await expect(line.locator(".messaged-first"), scene).toHaveText(
        "Make the weekly check skip machines that are asleep instead of failing, and add a test for it.",
      );
      await expect(line.locator(".state"), scene).toHaveText(state);
      // The card is the call: no action of its own beside it.
      await expect(page.getByTestId("tool-call"), scene).toHaveCount(0);
    }
  });

  test("#48: open, it shows the whole text, where it went and how it ended, and offers nothing to press but Raw, which has the text to the letter", async ({
    page,
  }) => {
    const card = page.getByTestId("t3-card");
    const chips = card.locator(".chips .chip");
    const note = card.locator(".exchange-note");
    await openFixture(page, "commands=show&scene=t3-sent", "light");
    await card.locator("summary").click();
    await expect(card.locator(".exchange-text").first()).toContainText(
      "Leave the monthly report as it is.",
    );
    // The project's id says nothing to a person, so only the thread and the computer stand here.
    await expect(chips).toHaveText(["Thread Weekly check", "Computer studio"]);
    await expect(note).toHaveText(["T3 Code got it and started on it in that thread."]);
    await expect(card.locator("button, a")).toHaveText(["Raw"]);
    await card.getByRole("button", { name: "Raw" }).click();
    await expect(card.locator(".raw-panel pre").last()).toContainText(
      "Leave the monthly report as it is.",
    );

    const ends: Record<string, string> = {
      "t3-sending": "T3 Code hasn't answered yet.",
      "t3-queued": "T3 Code got it. It starts once the thread finishes what it's doing.",
      "t3-answered": "T3 Code took it as the answer it was waiting for.",
      "t3-started": "T3 Code started a new thread with it.",
      "t3-refused": "“Weekly check” is waiting for your answer in T3 Code. Nothing was sent.",
      "t3-failed": "T3 Code said: The thread is archived.",
      "t3-unknown":
        "T3 Code didn't answer in time, so it may or may not have got this. Check the thread before you send it again.",
    };
    for (const [scene, words] of Object.entries(ends)) {
      await openFixture(page, `commands=show&scene=${scene}`, "light");
      await card.locator("summary").click();
      await expect(note, scene).toHaveText([words]);
      if (scene === "t3-started")
        await expect(chips).toHaveText([
          "Thread New",
          "Project ~/Projects/backup-scripts",
          "Computer studio",
        ]);
    }
  });

  test("#48: the card is there with Show commands off", async ({ page }) => {
    await openFixture(page, "scene=t3-sent", "light");
    await expect(page.getByTestId("t3-card")).toHaveCount(1);
    await expect(page.getByTestId("tool-call")).toHaveCount(0);
  });

  test("#48: a very long message and title stay inside the card at phone width", async ({
    page,
  }) => {
    await page.setViewportSize({ width: PHONE.width, height: 900 });
    await openFixture(page, "commands=show&scene=t3-long", "light");
    const card = page.getByTestId("t3-card");
    await card.locator("summary").click();
    await settle(page);
    const over = await card.evaluate((element) => {
      const edge = element.getBoundingClientRect().right;
      return [...element.querySelectorAll(".chip, .exchange-text, .exchange-note")].filter(
        (each) => each.getBoundingClientRect().right > edge + 1,
      ).length;
    });
    expect(over).toBe(0);
    const { client, scroll } = await card.evaluate((element) => ({
      client: element.clientWidth,
      scroll: element.scrollWidth,
    }));
    expect(scroll).toBeLessThanOrEqual(client + 1);
  });

  test("#48: the app itself contacts nothing for the card, first drawn, opened or while the connection is lost", async ({
    page,
  }) => {
    const outbound: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (!url.startsWith("http://127.0.0.1:") && !url.startsWith("data:")) outbound.push(url);
    });
    page.on("websocket", (socket) => outbound.push(socket.url()));
    for (const scene of ["t3-sending", "t3-last-seen", "t3-sent"]) {
      await openFixture(page, `commands=show&scene=${scene}`, "light");
      await page.getByTestId("t3-card").locator("summary").click();
      await settle(page);
    }
    expect(outbound).toEqual([]);
  });
});
