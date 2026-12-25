// What the owner's own new device shows until they marked it (#3617): in place of the bots, the page
// with its code and where to type it, how a code ends, that it was marked, that there is nowhere to
// type one, and the way out. This Mac is on studio, added with a setup code, which lets it in and
// shows it nothing. The host is the desktop app; its answers about the mark are the test's. Every
// name and code is made up.
import { test, type Page } from "@playwright/test";
import type { BotHome, BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  SIZES,
  type Theme,
} from "./fixture.ts";

type Fixture = {
  clawtrateFixture: {
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    invoke(command: BridgeCommand): Promise<unknown>;
  };
  markCalls: string[];
  markEnd: (end: string) => void;
};

/**
 * This Mac on studio, which shows it nothing yet; its codes are made with `more`, or `failed`. With
 * `password`, studio takes the password of its account maria instead.
 */
async function open(page: Page, theme: Theme, more: object = {}, password = false) {
  await openFixture(page, `scene=main&${OTTO_DISK}&panel=closed&engine=on&access=admin`, theme);
  await page.evaluate(
    ({ expiresAt, more, password }) => {
      const host = window as unknown as Fixture;
      const fixture = host.clawtrateFixture;
      host.markCalls = [];
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) => {
        if (!/^(ownMark|otherComputerForget)/.test(command.type)) return invoke(command);
        host.markCalls.push(command.type);
        if (password && command.type === "ownMark")
          return Promise.resolve({ kind: "offered", by: "password" });
        if (command.type === "ownMarkAsk")
          return Promise.resolve({ kind: "asks", id: "ask-1", account: "maria" });
        if (command.type === "ownMarkPassword") return new Promise(() => {});
        if (command.type === "ownMarkCode")
          return Promise.resolve({
            kind: "made",
            id: `code-${host.markCalls.length}`,
            code: "KRWX27QM",
            expiresAt,
            by: "app",
            name: "MacBook Pro",
            command: null,
            opens: false,
            ...more,
          });
        if (command.type === "ownMarkEnd")
          return new Promise((resolve) => (host.markEnd = resolve));
        return Promise.resolve({ kind: "none" });
      };
      fixture.setState((state) => {
        const home = (id: string, name: string, kind: "here" | "code"): BotHome => ({
          id,
          name,
          kind,
          current: kind === "code",
          ...(kind === "code" && { cantMakeBots: true }),
          connected: true,
          gatewayId: `${id}-engine`,
          bots: [],
          tasksByBot: {},
        });
        const connection = {
          ...state.connection,
          gatewayId: "home-studio-engine",
          scopes: [],
          canOperate: false,
          canAnswer: false,
          canApprove: false,
          canManage: false,
          computer: "studio",
          gatewayName: "studio",
          hello: state.connection.hello + 1,
          otherComputer: { name: "studio", host: "studio", current: true, here: "this Mac" },
        };
        const { target, connectedAt } = connection;
        const read = { gatewayId: connection.gatewayId, target, connectedAt };
        return {
          ...state,
          bots: [],
          cantMakeBots: true,
          tasksByBot: {},
          transcripts: {},
          botHomeId: "home-studio",
          botHomes: [home("home-here", "this Mac", "here"), home("home-studio", "studio", "code")],
          discovery: { ...state.discovery, status: "ready", botsRead: read, tasksRead: read },
          connection,
        };
      });
    },
    { expiresAt: NOW.getTime() + 5 * 60_000, more, password },
  );
  const screen = page.getByTestId("unclaimed-screen");
  if (!("kind" in more) && !password)
    await expect(screen.getByTestId("own-mark-code")).toContainText("KRWX 27QM");
  return screen;
}
const end = (page: Page, how: string) =>
  page.evaluate((how) => (window as unknown as Fixture).markEnd(how), how);
const calls = (page: Page) => page.evaluate(() => (window as unknown as Fixture).markCalls);

for (const theme of ["dark", "light"] as const)
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
    test.describe(`#3617: this Mac before its owner marked it, ${theme}, at ${size.name}`, () => {
      test.use(contextFor(size, theme));
      const name = (scene: string) => `unclaimed-${scene}-${theme}-${size.name}.png`;

      test("#3617: the page shows the code and where to type it in place of the bots, and a code that ended gets a new one", async ({
        page,
      }) => {
        const screen = await open(page, theme);
        await expect(screen.getByRole("heading")).toHaveText("This Mac has joined studio");
        await expect(screen).toContainText(
          "press This is mine for MacBook Pro and type this code.",
        );
        await expect(page.getByText("No bots to show")).toBeHidden();
        await expect(page.getByText("Set up your first bot")).toBeHidden();
        await picture(page, name("code"));
        await end(page, "expired");
        await expect(screen).toContainText("This code has expired.");
        await picture(page, name("expired"));
        await screen.getByRole("button", { name: "Get a new code" }).press("Enter");
        await expect(screen.getByTestId("own-mark-code")).toContainText("KRWX 27QM");
        // The button went with the old code: the keyboard is on the title.
        await expect(screen.getByRole("heading")).toBeFocused();
        await end(page, "marked");
        await expect(screen).toContainText("studio now knows this Mac is yours.");
        await expect(screen).not.toContainText("It shows your bots once");
        await expect(screen.getByRole("button")).toHaveCount(0);
        await picture(page, name("marked"));
      });

      test("#3617: where Terminal takes the code the page has its command, and the way out asks first", async ({
        page,
      }) => {
        const line = "sudo -k /opt/clawtrate-engine pair --mine";
        const screen = await open(page, theme, {
          by: "terminal",
          command: { line, reaches: false },
        });
        await expect(screen).toContainText("Run this in Terminal on studio:");
        await picture(page, name("terminal"));
        await screen.getByRole("button", { name: "Remove studio from this Mac…" }).click();
        const question = page.getByTestId("machine-remove");
        await expect(question).toContainText("Clawtrate and your bots keep running on studio.");
        await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
        await picture(page, name("leave"));
        expect(await calls(page)).not.toContain("otherComputerForget");
        await question.getByRole("button", { name: "Remove" }).click();
        await expect.poll(() => calls(page)).toContain("otherComputerForget");
      });

      test("#4146: a press on the page opens the sheet that asks for studio's password, and Cancel leaves the page as it was", async ({
        page,
      }) => {
        const screen = await open(page, theme, {}, true);
        const mark = screen.getByRole("button", { name: "Mark as yours" });
        await expect(mark).toBeVisible();
        await expect(page.locator("input[type=password]")).toHaveCount(0);
        await picture(page, name("offered"));
        await mark.click();
        const sheet = page.getByTestId("own-mark-sheet");
        await expect(sheet).toContainText(
          "Enter the password you use to log in to studio as maria.",
        );
        const field = sheet.getByLabel("Password");
        await expect(field).toBeFocused();
        await picture(page, name("password"));
        await field.fill("made up");
        await sheet.getByRole("button", { name: "Cancel" }).click();
        await expect(sheet).toHaveCount(0);
        await expect(page.locator("input[type=password]")).toHaveCount(0);
        await expect(mark).toBeFocused();
        await mark.click();
        await expect(field).toHaveValue("");
        await field.fill("made up");
        await field.press("Enter");
        await expect(sheet.getByRole("button", { name: "Marking…" })).toBeFocused();
        // The connection goes, as when studio marked this Mac: the sheet waits for its answer.
        await page.evaluate(() =>
          (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, status: "reconnecting" },
          })),
        );
        await expect(sheet.getByRole("button", { name: "Marking…" })).toBeVisible();
        await expect(screen).not.toContainText("was lost");
        expect(await calls(page)).not.toContain("ownMarkCode");
      });

      test("#3617: with nowhere to type a code there the page says what to do, and tries again when it is pressed", async ({
        page,
      }) => {
        const screen = await open(page, theme, { kind: "failed" });
        await expect(screen).toContainText("Open Clawtrate on studio, then get a code here.");
        await picture(page, name("nowhere"));
        await screen.getByRole("button", { name: "Try again" }).press("Enter");
        const codes = async () =>
          (await calls(page)).filter((type) => type === "ownMarkCode").length;
        await expect.poll(codes).toBe(2);
      });

      test("#3617: Add a bot never offers the computer that waits, and with no other one says why", async ({
        page,
      }) => {
        await open(page, theme);
        const dialog = page.getByTestId("new-bot");
        await page.getByRole("button", { name: "Add a bot" }).click();
        await dialog.getByRole("textbox").last().fill("Keeps my reading list.");
        await dialog.getByRole("button", { name: "Next" }).click();
        await dialog.getByRole("button", { name: /^Machine/ }).click();
        await expect(page.getByRole("menuitemradio")).toHaveText(["This Mac"]);
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await page.evaluate(() =>
          (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
            ...state,
            botHomes: state.botHomes!.filter((home) => home.current),
          })),
        );
        await page.getByRole("button", { name: "Add a bot" }).click();
        await expect(dialog).toContainText(
          "This Mac can add bots on studio once it's marked as yours.",
        );
        await expect(dialog.getByRole("button")).toHaveText([""]);
      });

      test("#3617: the window at another width and Settings over the page leave its code as it was, and Routines waits too", async ({
        page,
      }) => {
        const screen = await open(page, theme);
        const before = await calls(page);
        // Nothing to open until it is marked.
        await expect(page.getByRole("button", { name: "Routines" })).toHaveCount(0);
        // The window at the other width, and back: the page is drawn elsewhere, with the same code.
        const other = SIZES.find(
          (each) => each.name === (size.name === "phone" ? "1440" : "phone"),
        )!;
        for (const { width, height } of [other, size]) {
          await page.setViewportSize({ width, height });
          await expect(page.locator(".rail-cover")).toHaveCount(width < 600 ? 1 : 0);
          await expect(screen.getByTestId("own-mark-code")).toContainText("KRWX 27QM");
        }
        expect(await calls(page)).toEqual(before);
        await page.keyboard.press("ControlOrMeta+,");
        await expect(screen).toBeHidden();
        await page.getByRole("button", { name: "Back to chats" }).click();
        await expect(screen.getByTestId("own-mark-code")).toBeVisible();
        expect(await calls(page)).toEqual(before);
      });
    });
  }
