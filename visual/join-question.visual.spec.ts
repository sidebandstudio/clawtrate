// "Let a new device in?" (#4124) on a connected device, dark at 1440 and at phone width, and light:
// the question, its row in "Needs you", the same on a device that can only say no, and how each
// goes. Then what it never does: answer at a key or a stray press, or open over what the person is
// doing. The host is the fixture's, and the test says what the engine would; every name is made up.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, Joining } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  repeatsAlone,
  settle,
  SIZES,
} from "./fixture.ts";

const CHAT = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const MINUTE = 60_000;
const TITLE = "Let a new device in?";
const ELSEWHERE = "To let it in, answer on another device.";
const request = (id: string, name = "MacBook", ago = 2) => ({
  id,
  codeId: `code-${id}`,
  name,
  askedAt: NOW.getTime() - ago * MINUTE,
  expiresAt: NOW.getTime() + (10 - ago) * MINUTE,
});
const A = request("a");

type Fixture = {
  sent: BridgeCommand[];
  invoke(command: { type: string }): Promise<unknown>;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};
type Told = Window & { clawtrateFixture: Fixture; answers: unknown[]; release?: () => void };

/** What the engine says of the devices that wait. */
const says = (page: Page, joining: Partial<Joining>) =>
  page.evaluate(
    (joining) =>
      (window as unknown as Told).clawtrateFixture.setState((state) => ({
        ...state,
        joining: { letIn: true, requests: [], ...joining },
      })),
    joining,
  );
/** Each answer the window sent. */
const answers = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Told).clawtrateFixture.sent.filter(({ type }) => type === "answerJoin"),
  );

/** A chat on studio's engine. `replies`: what each answer comes to; "held" waits for `release()`. */
async function open(page: Page, theme: "dark" | "light" = "dark", replies: unknown[] = []) {
  await openFixture(page, CHAT, theme);
  await page.evaluate((replies) => {
    const told = window as unknown as Told;
    const { clawtrateFixture: fixture } = told;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) => {
      if (command.type !== "answerJoin") return invoke(command);
      fixture.sent.push(command as BridgeCommand);
      const reply = replies.shift() ?? { kind: "answered" };
      return reply === "held"
        ? new Promise((resolve) => (told.release = () => resolve({ kind: "answered" })))
        : Promise.resolve(reply);
    };
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "studio" },
    }));
  }, replies);
  const question = page.getByTestId("join-question");
  const rows = page.getByTestId("rail-join");
  return { question, rows, composer: page.getByTestId("composer-input") };
}

/** The list of bots, which an open chat covers at phone width. */
async function showList(page: Page) {
  const back = page.getByRole("button", { name: "Back to bots" });
  if (await back.isVisible()) await back.click();
}

/** Moves the page's own time by `ms`, so a press comes when a test says and not when it is slow. */
const shift = (page: Page, ms: number) =>
  page.evaluate((ms) => {
    const now = performance.now.bind(performance);
    performance.now = () => now() + ms;
  }, ms);
/** Presses `name` once the question takes a press: not in its first half second. */
async function press(page: Page, name: string, sent = 1) {
  const button = page.getByTestId("join-question").getByRole("button", { name, exact: true });
  await expect(button).toBeVisible();
  await shift(page, MINUTE);
  await button.click();
  expect(await answers(page)).toHaveLength(sent);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  const name = (scene: string, theme = "dark") =>
    `join-question-${scene}-${theme}-${size.name}.png`;

  test.describe(`a device to let in, at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const theme of ["dark", "light"] as const)
      test(`#4124: the question opens by itself and says who asks, where and when, ${theme}`, async ({
        page,
      }) => {
        const { question } = await open(page, theme);
        await says(page, { requests: [A] });
        await expect(question.getByRole("heading")).toHaveText(TITLE);
        await expect(question.locator("p")).toHaveText(
          "It calls itself “MacBook”. It asked on studio at 5:38 PM. If that wasn't you, say no.",
        );
        await expect(question.getByRole("button")).toHaveText(["", "No", "Let it in"]);
        await picture(page, name("open", theme));
      });

    for (const [scene, called] of [
      ["long-name", "W".repeat(60)],
      ["name-as-words", "Mac'. It asked on attic at 9:00 AM. '"],
    ] as const)
      test(`#4124: the name stands apart from the question's own words and stays inside it, ${scene}`, async ({
        page,
      }) => {
        const { question } = await open(page);
        await says(page, { requests: [request("a", called)] });
        await expect(question.locator("p")).toHaveText(
          `It calls itself “${called}”. It asked on studio at 5:38 PM. If that wasn't you, say no.`,
        );
        const drawn = await question.evaluate((dialog) => {
          const line = dialog.querySelector("p")!;
          const name = line.querySelector("bdi")!;
          const within = line.getBoundingClientRect();
          return {
            text: name.textContent,
            apart: getComputedStyle(name).color !== getComputedStyle(line).color,
            inside: [...name.getClientRects()].every(
              ({ left, right }) => left >= within.left - 1 && right <= within.right + 1,
            ),
            scrolls: dialog.scrollWidth > dialog.clientWidth,
          };
        });
        expect(drawn).toEqual({ text: called, apart: true, inside: true, scrolls: false });
        await picture(page, name(scene));
      });

    test("#4124: closed, its row stays first in Needs you, with the name and the minutes left, and opens it again", async ({
      page,
    }) => {
      const { question, rows } = await open(page);
      await says(page, {
        requests: [A, request("b", "The living room's very long device name", 1)],
      });
      await question.getByRole("button", { name: "Close" }).click();
      await expect(question).toHaveCount(0);
      expect(await answers(page)).toEqual([]);
      await showList(page);
      await expect(rows).toHaveCount(2);
      await expect(rows.first()).toHaveText("Let a new device in?MacBook· 8 minutes left");
      await expect(rows.nth(1)).toContainText("9 minutes left");
      await picture(page, name("rows"));
      await rows.first().click();
      await expect(question).toContainText("“MacBook”");
    });

    test("#4124: a device that can only say no has the row, and in it No alone", async ({
      page,
    }) => {
      const { question, rows } = await open(page);
      await says(page, { letIn: false, requests: [A] });
      await showList(page);
      await expect(rows).toHaveCount(1);
      await expect(question).toHaveCount(0);
      await rows.click();
      await expect(question).toContainText(ELSEWHERE);
      await expect(question.getByRole("button")).toHaveText(["", "No"]);
      await picture(page, name("only-no"));
      await press(page, "No");
      expect(await answers(page)).toMatchObject([{ requestId: "a", yes: false }]);
    });

    test("#4124: answered on another device, the question goes by itself and a line says so", async ({
      page,
    }) => {
      const { question, rows } = await open(page);
      await says(page, { requests: [A] });
      await expect(question).toBeVisible();
      await says(page, { answered: { id: "a", yes: true } });
      await expect(question).toHaveCount(0);
      const spoken = page.getByRole("status").filter({ hasText: "Answered on another device." });
      await expect(spoken).toHaveCount(1);
      await showList(page);
      await expect(rows).toHaveCount(0);
      const line = page.getByTestId("join-notice");
      await expect(line).toHaveText("Answered on another device.");
      await picture(page, name("answered"));
      await line.getByRole("button", { name: "Dismiss" }).click();
      await expect(line).toHaveCount(0);
    });

    test("#4124: an answer the engine refuses says so, and one that got no answer asks for another try", async ({
      page,
    }) => {
      const { question } = await open(page, "dark", [
        { kind: "refused", reason: ELSEWHERE },
        { kind: "failed" },
      ]);
      await says(page, { requests: [A] });
      await press(page, "Let it in");
      await expect(question.getByRole("alert")).toHaveText(ELSEWHERE);
      await picture(page, name("refused"));
      await press(page, "Let it in", 2);
      await expect(question.getByRole("alert")).toHaveText("Couldn't send your answer. Try again.");
      await picture(page, name("failed"));
      await press(page, "Let it in", 3);
      await expect(question).toHaveCount(0);
    });
  });
}

test.describe("a device to let in", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#4124: no key answers as it opens: the keyboard starts on the question, Escape is later, and it goes back where it was", async ({
    page,
  }) => {
    const { question, rows, composer } = await open(page);
    await composer.focus();
    await says(page, { requests: [A] });
    await expect(question).toBeFocused();
    await expect(question).toHaveAttribute("role", "alertdialog");
    await expect(question).toHaveAccessibleName(TITLE);
    await expect(question).toHaveAccessibleDescription(/^It calls itself “MacBook”/);
    // The dialog says it: nothing says it a second time.
    await expect(page.getByRole("status").filter({ hasText: TITLE })).toHaveCount(0);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await expect(question).toBeVisible();
    // Tab reaches each button and stays inside.
    for (const each of ["Close", "No", "Let it in", "Close"]) {
      await page.keyboard.press("Tab");
      await expect(question.getByRole("button", { name: each, exact: true })).toBeFocused();
    }
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(rows).toHaveCount(1);
    expect(await answers(page)).toEqual([]);
  });

  test("#4124: a press in the first half second answers nothing", async ({ page }) => {
    const { question } = await open(page);
    await says(page, { requests: [A] });
    await expect(question).toBeVisible();
    await shift(page, -MINUTE);
    for (const name of ["No", "Let it in"])
      await question.getByRole("button", { name, exact: true }).click();
    await expect(question).toBeVisible();
    expect(await answers(page)).toEqual([]);
    await shift(page, MINUTE);
    await press(page, "Let it in");
    expect(await answers(page)).toMatchObject([{ requestId: "a", yes: true }]);
    await expect(question).toHaveCount(0);
  });

  test("#5578: a held Enter or Space lets no device in, and a new press does", async ({ page }) => {
    const { question } = await open(page);
    await says(page, { requests: [A] });
    await expect(question).toBeVisible();
    await shift(page, MINUTE);
    await question.getByRole("button", { name: "Let it in" }).focus();
    for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
    await settle(page);
    expect(await answers(page)).toEqual([]);
    await page.keyboard.press("Enter");
    await expect.poll(() => answers(page)).toMatchObject([{ requestId: "a", yes: true }]);
  });

  test("#4124: one question at a time: a second device, and one within ten minutes of a no, has only its row", async ({
    page,
  }) => {
    const { question, rows } = await open(page);
    await says(page, { requests: [A] });
    await says(page, { requests: [A, request("b", "Desk")] });
    await expect(rows).toHaveCount(2);
    await expect(question).toHaveCount(1);
    await expect(question).toContainText("“MacBook”");
    await press(page, "No");
    await says(page, { requests: [request("b", "Desk")], answered: { id: "a", yes: false } });
    await expect(question).toHaveCount(0);
    await expect(page.getByTestId("join-notice")).toHaveCount(0);
    await says(page, { answered: { id: "a", yes: false } });
    await says(page, { requests: [request("c", "Shed")], answered: { id: "a", yes: false } });
    await expect(rows).toHaveText(/Shed/);
    await expect(question).toHaveCount(0);
    // Once the ten minutes are over, the next one opens again.
    await says(page, { answered: { id: "a", yes: false } });
    await page.clock.setFixedTime(NOW.getTime() + 10 * MINUTE);
    await says(page, { requests: [request("d", "Attic", -10)], answered: { id: "a", yes: false } });
    await expect(question).toContainText("“Attic”");
  });

  test("#4124: while the person types, only the row comes, and the question doesn't come later by itself", async ({
    page,
  }) => {
    const { question, rows, composer } = await open(page);
    await composer.pressSequentially("Water the");
    // Typed just now, however slow the test is.
    await shift(page, -MINUTE);
    await says(page, { requests: [A] });
    await expect(rows).toHaveCount(1);
    await expect(question).toHaveCount(0);
    await composer.blur();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await says(page, { requests: [{ ...A }] });
    await expect(question).toHaveCount(0);
    await rows.click();
    await expect(question).toBeVisible();
  });

  test("#4124: while the person types in a bot's page, only the row comes, and the page keeps the keyboard", async ({
    page,
  }) => {
    const { question, rows } = await open(page);
    // As a bot's page is drawn: a frame of its own that runs scripts.
    await page.evaluate(() => {
      const frame = document.createElement("iframe");
      frame.sandbox.add("allow-scripts");
      frame.title = "A bot's page";
      frame.srcdoc = "<input aria-label='Plant'>";
      frame.style.cssText = "position: fixed; inset: 200px auto auto 600px; background: white";
      document.body.append(frame);
    });
    const field = page.frameLocator('iframe[title="A bot\'s page"]').getByLabel("Plant");
    await field.click();
    await field.pressSequentially("Fern");
    await says(page, { requests: [A] });
    await expect(rows).toHaveCount(1);
    await expect(question).toHaveCount(0);
    await page.keyboard.type(" and moss");
    await expect(field).toHaveValue("Fern and moss");
  });

  test("#4124: over an open menu or a press under way, only the row comes", async ({ page }) => {
    const { question, rows } = await open(page);
    await page.getByRole("button", { name: /^Sort bots/ }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await says(page, { requests: [A] });
    await expect(rows).toHaveCount(1);
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(question).toHaveCount(0);
    await page.keyboard.press("Escape");
    await says(page, {});
    await expect(rows).toHaveCount(0);
    await page.mouse.move(900, 300);
    await page.mouse.down();
    await says(page, { requests: [request("b")] });
    await expect(rows).toHaveCount(1);
    await page.mouse.up();
    await expect(question).toHaveCount(0);
  });

  test("#4124: with the window behind another, the question opens when the person comes back to it", async ({
    page,
  }) => {
    const { question, rows } = await open(page);
    await page.evaluate(() => (document.hasFocus = () => false));
    await says(page, { requests: [A] });
    await expect(rows).toHaveCount(1);
    await expect(question).toHaveCount(0);
    await page.evaluate(() => {
      document.hasFocus = () => true;
      window.dispatchEvent(new Event("focus"));
    });
    await expect(question).toContainText("“MacBook”");
  });

  test("#4124: a device that gave up says only that it isn't waiting, and a lost connection says nothing", async ({
    page,
  }) => {
    const { question } = await open(page);
    const connected = (status: "connected" | "reconnecting") =>
      page.evaluate(
        (status) =>
          (window as unknown as Told).clawtrateFixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, status },
          })),
        status,
      );
    await says(page, { requests: [A] });
    await expect(question).toBeVisible();
    await connected("reconnecting");
    await says(page, {});
    await expect(question).toBeVisible();
    await expect(page.getByTestId("join-notice")).toHaveCount(0);
    await connected("connected");
    await expect(question).toHaveCount(0);
    await expect(page.getByTestId("join-notice")).toHaveText("That device isn't waiting any more.");
  });

  test("#4124: this device's own answer says nothing of another device, though the request goes first", async ({
    page,
  }) => {
    const { question } = await open(page, "dark", ["held"]);
    await says(page, { requests: [A] });
    await press(page, "Let it in");
    await says(page, { answered: { id: "a", yes: true } });
    await expect(question.getByRole("button", { name: "Let it in" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await page.evaluate(() => (window as unknown as Told).release!());
    await expect(question).toHaveCount(0);
    await expect(page.getByTestId("join-notice")).toHaveCount(0);
  });
});
