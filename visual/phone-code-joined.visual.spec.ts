// The phone that joined with a code, on both of Settings › Machines' code sheets (F-506), dark at
// 1440 and at phone width: This Mac's, and a machine added over SSH. Once phone A joins with the
// sheet's code, another phone B joining with its own code, even with the same name, leaves the
// sheet on A, with Remove and none of the spent code's QR, Copy or Make a new code; Cancel in
// Remove's question sends nothing, and Remove removes A alone, once. A phone that joined with an
// earlier code never claims the sheet, and a closed sheet lets A go. A new hello, another engine,
// address, manage grant or machine closes the whole sheet and Remove's question, sends nothing, and
// a code or a Remove answered after it touches nothing; a fresh press works as ever. On the same
// connection, a Remove that failed or was answered after its sheet closed never reaches the next
// sheet. A new welcome from the same engine with no sheet open leaves Make a code, and any other
// control, with its focus; another engine, address, grant or machine carries no focus to it. Every
// name, id and code is made up.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, SIZES } from "./fixture.ts";

type Fixture = {
  invoke(command: { type: string; deviceId?: string }): Promise<unknown>;
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};

/** A sheet's two uses: how each makes its code, removes its phone, and opens. */
const USES = [
  {
    use: "This Mac",
    make: "phoneWifiCode",
    remove: "phoneRemove",
    sheet: "this-mac-phone-sheet",
    card: "this-mac-phone",
    machine: "here",
    query: `scene=main&${OTTO_DISK}&access=admin&panel=closed&wifi=on`,
  },
  {
    use: "a machine added over SSH",
    make: "otherComputerPhoneCode",
    remove: "machinePhoneRemove",
    sheet: "machine-phone-sheet",
    card: "machine-phone",
    machine: "ssh",
    query: `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`,
  },
] as const;
type Use = (typeof USES)[number];

/**
 * The app with each code the use's engine makes numbered `code-1`, `code-2`…, counted in `asked`,
 * the next one's answer held while `holdCode` is set until `releaseCode()`; its phone removals
 * answered here (`removeAnswer`, else removed) and kept, by device id, the next one's answer held
 * while `holdRemove` is set until `releaseRemove()`. Settings opens on the machine's page.
 */
async function open(page: Page, use: Use) {
  await openFixture(page, use.query);
  await page.evaluate(
    ({ make, remove, machine }) => {
      const w = window as unknown as {
        clawtrateFixture: Fixture;
        removed: string[];
        asked: number;
        holdCode?: boolean;
        releaseCode?: () => void;
        holdRemove?: boolean;
        releaseRemove?: () => void;
        removeAnswer?: string;
      };
      const fixture = w.clawtrateFixture;
      w.removed = [];
      w.asked = 0;
      let codes = 0;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) => {
        if (command.type === remove) {
          w.removed.push(command.deviceId!);
          const answer = { kind: w.removeAnswer ?? "removed" };
          if (!w.holdRemove) return Promise.resolve(answer);
          w.holdRemove = false;
          return new Promise((resolve) => {
            w.releaseRemove = () => resolve(answer);
          });
        }
        if (command.type === "machinesFound") return Promise.resolve([]);
        if (command.type !== make) return invoke(command);
        w.asked++;
        const codeId = `code-${++codes}`;
        const answer =
          make === "otherComputerPhoneCode"
            ? Promise.resolve({
                kind: "made",
                link: "clawtrate://pair?host=homelab.example.com&code=PICTURESONLYABCDEFGH",
                expiresAtMs: Date.now() + 5 * 60_000,
                host: "homelab.example.com",
                codeId,
              })
            : invoke(command).then((made) => ({ ...(made as object), codeId }));
        if (!w.holdCode) return answer;
        w.holdCode = false;
        return new Promise((resolve) => {
          w.releaseCode = () => void answer.then(resolve);
        });
      };
      // A machine added over SSH, the app on it.
      if (machine === "ssh")
        fixture.setState((state) => ({
          ...state,
          connection: {
            ...state.connection,
            engine: true,
            computer: "homelab",
            otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
            machine: {
              kept: { name: "homelab", current: true, revoked: false, removal: null },
              run: null,
            },
          },
        }));
    },
    { make: use.make, remove: use.remove, machine: use.machine },
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings
    .getByRole("button", { name: /^Machines/ })
    .first()
    .click();
  await settings.locator(`[data-machine="${use.machine}"] .mh-open`).click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
  return settings;
}

/** Make a code on the machine's page: the sheet it opens on that code. */
async function makeCode(page: Page, use: Use) {
  await page
    .getByTestId(use.card)
    .getByRole("button", { name: "Make a code", exact: true })
    .click();
  const sheet = page.getByTestId(use.sheet);
  await expect(sheet.getByRole("button", { name: "Copy code" })).toBeVisible();
  return sheet;
}

/** The engine's notice: `deviceId`, named `name`, joined with `codeId`. */
const joins = (page: Page, codeId: string, deviceId: string, name = "iPhone") =>
  page.evaluate(
    (joined) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, joined },
      })),
    { codeId, deviceId, name },
  );

/**
 * Each change after which the sheet's owner is another: a new hello from the same engine, another
 * engine, another address, the manage grant taken away, another machine.
 */
const CHANGES = [
  "new hello",
  "another engine",
  "another address",
  "no manage grant",
  "another machine",
] as const;
type Change = (typeof CHANGES)[number];

/** The connection changed as `change` says; `back` undoes another engine or address. */
const change = (page: Page, which: Change | "back", machine: Use["machine"]) =>
  page.evaluate(
    ({ which, machine }) => {
      const w = window as unknown as {
        clawtrateFixture: Fixture;
        before?: ClawtrateState["connection"];
      };
      w.clawtrateFixture.setState((state) => {
        const now = state.connection;
        w.before ??= now;
        const next: Partial<ClawtrateState["connection"]> =
          which === "back"
            ? { gatewayId: w.before.gatewayId, target: w.before.target }
            : which === "new hello"
              ? { hello: now.hello + 1 }
              : which === "another engine"
                ? { gatewayId: "engine-orchard" }
                : which === "another address"
                  ? { target: now.target + 1 }
                  : which === "no manage grant"
                    ? { canAdmin: false }
                    : machine === "ssh"
                      ? {
                          machine: {
                            ...now.machine!,
                            kept: { ...now.machine!.kept!, name: "homelab-2" },
                          },
                        }
                      : { computer: "studio" };
        return { ...state, connection: { ...now, ...next } };
      });
    },
    { which, machine },
  );

const asked = (page: Page) => page.evaluate(() => (window as unknown as { asked: number }).asked);

/** Nothing of a code sheet on the page: no sheet, no question, no QR, Copy or Make a new code. */
async function noSheet(page: Page, use: Use) {
  await expect(page.getByTestId(use.sheet)).toHaveCount(0);
  await expect(page.getByTestId("phone-remove")).toHaveCount(0);
  await expect(page.getByRole("img", { name: "QR code of the setup code" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy code" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Make a new code" })).toHaveCount(0);
  await expect(page.getByText("is connected")).toHaveCount(0);
}

/** The page's settings for the next removal's answer. */
const removals = (page: Page, set: { holdRemove?: boolean; removeAnswer?: string }) =>
  page.evaluate((set) => Object.assign(window, set), set);
const releaseRemove = (page: Page) =>
  page.evaluate(() => (window as unknown as { releaseRemove: () => void }).releaseRemove());
/** What has focus, by its tag and its words. */
const focused = (page: Page) =>
  page.evaluate(() => {
    const at = document.activeElement;
    return at ? `${at.tagName}:${(at.textContent ?? "").trim().slice(0, 40)}` : null;
  });
/** Remove on the sheet, then Remove in its question. */
async function removeConfirmed(page: Page, sheet: Locator) {
  await sheet.getByRole("button", { name: "Remove" }).click();
  await page.getByTestId("phone-remove").getByRole("button", { name: "Remove" }).click();
}

/** The row's Make a code, with no sheet open. */
const launcher = (page: Page, use: Use) =>
  page.getByTestId(use.card).getByRole("button", { name: "Make a code", exact: true });

/**
 * Marks `target` as the one to keep, gives it focus, and from now on records every focus that
 * leaves anything; answers what scrolls the page around it and how far.
 */
async function keepFocus(target: Locator) {
  await target.evaluate((element: HTMLElement) => {
    element.dataset.kept = "";
    element.focus();
    const w = window as unknown as { focusOuts: string[] };
    w.focusOuts = [];
    document.addEventListener("focusout", (event) =>
      w.focusOuts.push((event.target as HTMLElement).tagName),
    );
  });
  await expect(target).toBeFocused();
}
const focusOuts = (page: Page) =>
  page.evaluate(() => (window as unknown as { focusOuts: string[] }).focusOuts);
/** How far each scrolled box on the page is scrolled. */
const scrolls = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("*")]
      .filter((element) => element.scrollTop > 0)
      .map((element) => element.scrollTop),
  );
/** Whether the element marked to keep, the same one, has focus. */
const keptFocused = (page: Page) =>
  page.evaluate(() => document.activeElement?.hasAttribute("data-kept") === true);

const removed = (page: Page) =>
  page.evaluate(() => (window as unknown as { removed: string[] }).removed);

/** Panel 2, the phone that joined: its name, Remove, and nothing of the spent code. */
async function onPhone(sheet: Locator, name = "iPhone") {
  await expect(sheet.getByText(`${name} is connected`)).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Remove" })).toBeVisible();
  await expect(sheet.getByRole("img", { name: "QR code of the setup code" })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Copy code" })).toHaveCount(0);
  await expect(sheet.getByRole("button", { name: "Make a new code" })).toHaveCount(0);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  for (const use of USES)
    test.describe(`The phone that joined, on ${use.use}'s code sheet, at ${size.name}`, () => {
      test.use(contextFor(size));

      test("another phone of the same name joining with its own code leaves the sheet on the first", async ({
        page,
      }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        // B, with a code made elsewhere.
        await joins(page, "code-9", "device-b");
        await onPhone(sheet);
      });

      test("Cancel sends nothing, even as another phone joins; then Remove removes the first alone, once", async ({
        page,
      }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        await sheet.getByRole("button", { name: "Remove" }).click();
        const ask = page.getByTestId("phone-remove");
        await expect(ask.getByRole("heading", { name: "Remove iPhone?" })).toBeVisible();
        // B joins while the question is open: it stays, on A.
        await joins(page, "code-9", "device-b");
        await expect(ask.getByRole("heading", { name: "Remove iPhone?" })).toBeVisible();
        await ask.getByRole("button", { name: "Cancel" }).click();
        await expect(ask).toHaveCount(0);
        await onPhone(sheet);
        expect(await removed(page)).toEqual([]);
        await sheet.getByRole("button", { name: "Remove" }).click();
        await page.getByTestId("phone-remove").getByRole("button", { name: "Remove" }).click();
        await expect(sheet).toHaveCount(0);
        expect(await removed(page)).toEqual(["device-a"]);
      });

      test("a phone that joined with an earlier code never claims the sheet", async ({ page }) => {
        await open(page, use);
        await joins(page, "code-0", "device-old", "iPad");
        const sheet = await makeCode(page, use);
        await expect(sheet.getByText("iPad is connected")).toHaveCount(0);
        await joins(page, "code-9", "device-b");
        await expect(sheet.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(sheet.getByText("is connected")).toHaveCount(0);
      });

      test("a closed sheet lets the phone go: a new code's sheet is its own", async ({ page }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        await sheet.getByRole("button", { name: "Done" }).click();
        await expect(sheet).toHaveCount(0);
        const again = await makeCode(page, use);
        await joins(page, "code-9", "device-b");
        await expect(again.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(again.getByText("is connected")).toHaveCount(0);
      });

      for (const which of CHANGES) {
        test(`${which}: the whole sheet closes, and nothing is sent`, async ({ page }) => {
          await open(page, use);
          const sheet = await makeCode(page, use);
          await joins(page, "code-1", "device-a");
          await onPhone(sheet);
          const codes = await asked(page);
          await change(page, which, use.machine);
          await noSheet(page, use);
          expect(await removed(page)).toEqual([]);
          expect(await asked(page)).toBe(codes);
        });

        test(`${which} with Remove's question open: it goes with the sheet, and nothing reaches the first phone`, async ({
          page,
        }) => {
          await open(page, use);
          const sheet = await makeCode(page, use);
          await joins(page, "code-1", "device-a");
          await onPhone(sheet);
          await sheet.getByRole("button", { name: "Remove" }).click();
          await expect(page.getByTestId("phone-remove")).toBeVisible();
          await change(page, which, use.machine);
          await noSheet(page, use);
          expect(await removed(page)).toEqual([]);
        });
      }

      test("a code asked for before a new hello opens nothing when its answer comes after", async ({
        page,
      }) => {
        await open(page, use);
        await page.evaluate(() => {
          (window as unknown as { holdCode: boolean }).holdCode = true;
        });
        await page
          .getByTestId(use.card)
          .getByRole("button", { name: "Make a code", exact: true })
          .click();
        await expect.poll(() => asked(page)).toBe(1);
        await change(page, "new hello", use.machine);
        await page.evaluate(() => (window as unknown as { releaseCode: () => void }).releaseCode());
        await page.waitForTimeout(200);
        await noSheet(page, use);
      });

      test("after a new hello, a fresh press makes a fresh sheet, whose phone needs its own question", async ({
        page,
      }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        await change(page, "new hello", use.machine);
        await noSheet(page, use);
        const fresh = await makeCode(page, use);
        await joins(page, "code-2", "device-c", "iPad");
        await onPhone(fresh, "iPad");
        await fresh.getByRole("button", { name: "Remove" }).click();
        const ask = page.getByTestId("phone-remove");
        await expect(ask.getByRole("heading", { name: "Remove iPad?" })).toBeVisible();
        await ask.getByRole("button", { name: "Remove" }).click();
        await expect(fresh).toHaveCount(0);
        expect(await removed(page)).toEqual(["device-c"]);
      });

      test("a Remove answered after a new hello touches nothing on the new sheet", async ({
        page,
      }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        await removals(page, { holdRemove: true });
        await removeConfirmed(page, sheet);
        await expect.poll(() => removed(page)).toEqual(["device-a"]);
        await change(page, "new hello", use.machine);
        await noSheet(page, use);
        const fresh = await makeCode(page, use);
        const codes = await asked(page);
        const at = await focused(page);
        await releaseRemove(page);
        await page.waitForTimeout(200);
        // The new sheet as it was: open on its own code, with nothing of the old Remove.
        await expect(fresh.getByRole("button", { name: "Copy code" })).toBeVisible();
        await expect(fresh.getByTestId("phone-remove-failed")).toHaveCount(0);
        expect(await focused(page)).toBe(at);
        expect(await removed(page)).toEqual(["device-a"]);
        expect(await asked(page)).toBe(codes);
      });

      test("on the same connection, a Remove that failed on a closed sheet does not carry into the next", async ({
        page,
      }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        await removals(page, { removeAnswer: "failed" });
        await removeConfirmed(page, sheet);
        await expect(sheet.getByTestId("phone-remove-failed")).toBeVisible();
        await sheet.getByRole("button", { name: "Done" }).click();
        await expect(sheet).toHaveCount(0);
        await removals(page, { removeAnswer: "removed" });
        const fresh = await makeCode(page, use);
        await expect(fresh.getByTestId("phone-remove-failed")).toHaveCount(0);
        await joins(page, "code-2", "device-c", "iPad");
        await onPhone(fresh, "iPad");
        await expect(fresh.getByTestId("phone-remove-failed")).toHaveCount(0);
        await expect(page.getByTestId("phone-remove")).toHaveCount(0);
      });

      for (const late of ["answered", "failing"] as const)
        test(`on the same connection, a Remove ${late} after its sheet closed acts on nothing new`, async ({
          page,
        }) => {
          await open(page, use);
          const sheet = await makeCode(page, use);
          await joins(page, "code-1", "device-a");
          await onPhone(sheet);
          await removals(page, {
            holdRemove: true,
            removeAnswer: late === "failing" ? "failed" : "removed",
          });
          await removeConfirmed(page, sheet);
          await expect.poll(() => removed(page)).toEqual(["device-a"]);
          await sheet.getByRole("button", { name: "Done" }).click();
          await expect(sheet).toHaveCount(0);
          const fresh = await makeCode(page, use);
          await joins(page, "code-2", "device-c", "iPad");
          await onPhone(fresh, "iPad");
          const at = await focused(page);
          await releaseRemove(page);
          await page.waitForTimeout(200);
          await onPhone(fresh, "iPad");
          await expect(fresh.getByTestId("phone-remove-failed")).toHaveCount(0);
          expect(await focused(page)).toBe(at);
          expect(await removed(page)).toEqual(["device-a"]);
        });

      test("on the same connection, a Remove answered while the next code is still being made leaves that code's request alone", async ({
        page,
      }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        await removals(page, { holdRemove: true });
        await removeConfirmed(page, sheet);
        await expect.poll(() => removed(page)).toEqual(["device-a"]);
        await sheet.getByRole("button", { name: "Done" }).click();
        await expect(sheet).toHaveCount(0);
        // The next code asked for, its answer not yet come, when A's success comes.
        await page.evaluate(() => {
          (window as unknown as { holdCode: boolean }).holdCode = true;
        });
        await page
          .getByTestId(use.card)
          .getByRole("button", { name: "Make a code", exact: true })
          .click();
        await expect.poll(() => asked(page)).toBe(2);
        await releaseRemove(page);
        await page.waitForTimeout(200);
        await page.evaluate(() => (window as unknown as { releaseCode: () => void }).releaseCode());
        const fresh = page.getByTestId(use.sheet);
        await expect(fresh.getByRole("button", { name: "Copy code" })).toBeVisible();
        await joins(page, "code-2", "device-c", "iPad");
        await onPhone(fresh, "iPad");
        expect(await removed(page)).toEqual(["device-a"]);
        expect(await asked(page)).toBe(2);
      });

      test("a new welcome from the same engine with no sheet open: Make a code keeps its focus, the page its scroll, and nothing is sent", async ({
        page,
      }) => {
        await open(page, use);
        await keepFocus(launcher(page, use));
        const scrolled = await scrolls(page);
        const codes = await asked(page);
        await change(page, "new hello", use.machine);
        await page.waitForTimeout(200);
        expect(await keptFocused(page)).toBe(true);
        expect(await focusOuts(page)).toEqual([]);
        expect(await scrolls(page)).toEqual(scrolled);
        expect(await asked(page)).toBe(codes);
        expect(await removed(page)).toEqual([]);
        await noSheet(page, use);
      });

      test("a new welcome from the same engine: another control keeps its focus", async ({
        page,
      }) => {
        const settings = await open(page, use);
        const other = settings
          .getByTestId("machine-page")
          .getByRole("button")
          .filter({ hasNotText: "Make a code" })
          .first();
        await keepFocus(other);
        await change(page, "new hello", use.machine);
        await page.waitForTimeout(200);
        expect(await keptFocused(page)).toBe(true);
        expect(await focusOuts(page)).toEqual([]);
        expect(await asked(page)).toBe(0);
      });

      for (const which of [
        "another engine",
        "another address",
        "no manage grant",
        "another machine",
      ] as const)
        test(`${which} with no sheet open: Make a code's focus is not carried to it`, async ({
          page,
        }) => {
          await open(page, use);
          await keepFocus(launcher(page, use));
          await change(page, which, use.machine);
          await page.waitForTimeout(200);
          expect(await keptFocused(page)).toBe(false);
          expect(await asked(page)).toBe(0);
        });

      test("returning to the earlier engine and address restores nothing", async ({ page }) => {
        await open(page, use);
        const sheet = await makeCode(page, use);
        await joins(page, "code-1", "device-a");
        await onPhone(sheet);
        await change(page, "another engine", use.machine);
        await change(page, "another address", use.machine);
        await change(page, "back", use.machine);
        await noSheet(page, use);
        expect(await removed(page)).toEqual([]);
      });
    });
