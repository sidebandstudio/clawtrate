// Settings › Machines › a machine › Paired devices (F-157), on a machine added over SSH: the list
// with this app's own device and two of the same name told apart, Remove's confirmation with Cancel
// focused, a removal and a rename said once confirmed, and each other outcome as it is: nothing
// sent, refused, and not known with the list unreadable; then an empty list, a read that failed,
// and a device without full access. The host is the desktop app; the device commands are the
// test's, answered as the host would. Every name is made up.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  repeatsAlone,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

type Change = Partial<ClawtrateState["connection"]>;

const DAY = 86_400_000;
const at = NOW.getTime();
const STAMP = { gatewayId: "engine-homelab", target: 0, hello: 1, list: 1 };
const OWN = {
  id: "device-own",
  name: "MacBook Pro",
  createdAt: at - 40 * DAY,
  lastSeenAt: at,
  connected: true,
};
const PHONE_OLD = {
  id: "device-phone-old",
  name: "iPhone",
  createdAt: at - 30 * DAY,
  lastSeenAt: at - DAY,
  connected: false,
};
const PHONE_NEW = {
  id: "device-phone-new",
  name: "iPhone",
  createdAt: at - 2 * DAY,
  lastSeenAt: at,
  connected: true,
};
const IPAD = {
  id: "device-ipad",
  name: "iPad",
  createdAt: at - 12 * DAY,
  lastSeenAt: at - 5 * DAY,
  connected: false,
};
const listed = (devices: unknown[]) => ({ kind: "listed", stamp: STAMP, devices, self: OWN.id });
const ALL = listed([OWN, PHONE_OLD, PHONE_NEW, IPAD]);

/** The app on the machine added over SSH, as the host shows it. */
const onBox = (change: Change = {}): Change => ({
  computer: "homelab",
  otherComputer: { name: "homelab", host: "homelab", current: true, here: "this Mac" },
  machine: { kept: { name: "homelab", current: true, revoked: false, removal: null }, run: null },
  ...change,
});

/**
 * Settings open on homelab's page, the device list read in turn from `reads` (the last one again
 * once they run out) and each rename or remove answered in turn from `changes`.
 */
async function open(
  page: Page,
  reads: unknown[],
  changes: unknown[] = [],
  change: Change = {},
  machine: "ssh" | "here" = "ssh",
) {
  const other = machine === "ssh" ? "&other=connected" : "";
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed${other}`);
  await page.evaluate(
    ({ connection, reads, changes, home }) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            invoke(command: { type: string }): Promise<unknown>;
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
          };
        }
      ).clawtrateFixture;
      const sent: { type: string }[] = [];
      (window as unknown as { pdSent: typeof sent }).pdSent = sent;
      const invoke = fixture.invoke.bind(fixture);
      // An answer given as `{ held: answer }` waits for `pdRelease()`.
      const held = (answer: unknown) =>
        answer !== null && typeof answer === "object" && "held" in answer
          ? new Promise((resolve) => {
              (window as unknown as { pdRelease: () => void }).pdRelease = () =>
                resolve((answer as { held: unknown }).held);
            })
          : Promise.resolve(answer);
      // Settings › Computers' list reads the devices too, for its own row. The answers here are the
      // page's: they start once it is about to open.
      let onList = true;
      (window as unknown as { pdOpens: () => void }).pdOpens = () => (onList = false);
      fixture.invoke = (command) => {
        if (command.type === "machinesFound") return Promise.resolve([]);
        if (command.type === "pairedDevices" && onList) return Promise.resolve({ kind: "failed" });
        if (command.type === "pairedDevices") {
          sent.push(command);
          return held(reads.length > 1 ? reads.shift() : reads[0]);
        }
        if (/^pairedDevice(Rename|Remove|Mark)$/.test(command.type)) {
          sent.push(command);
          return held(changes.shift());
        }
        return invoke(command);
      };
      fixture.setState((state) => ({
        ...state,
        ...home,
        connection: { ...state.connection, engine: true, computer: "this Mac", ...connection },
      }));
    },
    {
      connection: machine === "ssh" ? onBox(change) : change,
      reads,
      changes,
      // The app's only computer: no list of them, and its id alone.
      home: machine === "here" ? { botHomeId: "home-here" } : {},
    },
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings
    .getByRole("button", { name: /^Computers/ })
    .first()
    .click();
  await expect(settings.getByTestId("settings-your-phone")).toBeVisible();
  await page.evaluate(() => (window as unknown as { pdOpens: () => void }).pdOpens());
  await settings.locator(`[data-machine="${machine}"] .mh-open`).click();
  await expect(settings.getByTestId("machine-page")).toBeVisible();
  const section = settings.getByTestId("paired-devices");
  await expect(section).toBeVisible();
  return { settings, section };
}

/** The commands the page sent, of `type`. */
const sentOf = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (window as unknown as { pdSent: { type: string }[] }).pdSent.filter(
        (command) => command.type === type,
      ),
    type,
  );

const row = (section: Locator, id: string) =>
  section.locator(`[data-testid="paired-device"][data-device-id="${id}"]`);

/** Lets the held answer through. */
const releaseHeld = (page: Page) =>
  page.evaluate(() => (window as unknown as { pdRelease: () => void }).pdRelease());

/** Remove, confirmed, on `id`'s row. */
async function removeConfirmed(page: Page, section: Locator, id: string) {
  await row(section, id).getByTestId("device-remove").click();
  const confirm = page.getByTestId("device-remove-confirm");
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm).toBeHidden();
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  const name = (scene: string) => `paired-devices-${scene}-dark-${size.name}.png`;

  test.describe(`Settings › Machines › Paired devices, dark, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("the list: this device, two of the same name told apart, connected and last seen", async ({
      page,
    }) => {
      const { section } = await open(page, [ALL]);
      await expect(section.getByTestId("paired-device")).toHaveCount(4);
      const own = row(section, OWN.id);
      await expect(own.getByTestId("this-device")).toHaveText("This device");
      await expect(own.getByTestId("device-remove")).toHaveCount(0);
      await expect(section.getByTestId("this-device")).toHaveCount(1);
      await expect(row(section, PHONE_OLD.id)).toHaveAttribute("data-connected", "false");
      await expect(row(section, PHONE_NEW.id)).toHaveAttribute("data-connected", "true");
      await expect(row(section, PHONE_OLD.id)).toContainText("Last seen yesterday");
      await expect(row(section, PHONE_NEW.id)).toContainText("Connected");
      // Each says when it joined.
      await expect(section).toContainText("Remove any you don't know.");
      for (const { id } of [OWN, PHONE_OLD, PHONE_NEW, IPAD])
        await expect(row(section, id)).toContainText(/ · Joined \w+ \d+, \d+:\d\d [AP]M/);
      await picture(page, name("list"));
    });

    test("Remove asks first, naming the machine, with Cancel focused; Cancel sends nothing", async ({
      page,
    }) => {
      const { section } = await open(page, [ALL]);
      await row(section, PHONE_OLD.id).getByTestId("device-remove").click();
      const confirm = page.getByTestId("device-remove-confirm");
      await expect(confirm).toBeVisible();
      await expect(confirm).toHaveAttribute("aria-labelledby", "device-remove-title");
      await expect(confirm.getByRole("heading", { name: "Remove iPhone?" })).toBeVisible();
      await expect(confirm).toContainText("homelab");
      // Two are called iPhone: the confirmation says which, by when it joined.
      await expect(confirm.locator("#device-remove-line")).toContainText("iPhone, joined ");
      await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
      await picture(page, name("confirm"));
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await expect(confirm).toBeHidden();
      expect(await sentOf(page, "pairedDeviceRemove")).toEqual([]);
      await expect(section.getByTestId("paired-device")).toHaveCount(4);
    });

    test("Remove: that id alone, on the list it was pressed on, said once confirmed", async ({
      page,
    }) => {
      const { settings, section } = await open(
        page,
        [ALL, listed([OWN, PHONE_NEW, IPAD])],
        [{ kind: "done" }],
      );
      await removeConfirmed(page, section, PHONE_OLD.id);
      expect(await sentOf(page, "pairedDeviceRemove")).toEqual([
        { type: "pairedDeviceRemove", stamp: STAMP, deviceId: PHONE_OLD.id },
      ]);
      await expect(row(section, PHONE_OLD.id)).toHaveCount(0);
      await expect(row(section, PHONE_NEW.id)).toBeVisible();
      await expect(settings.getByTestId("b-announcer")).toHaveText("Removed iPhone");
      await expect(section.getByTestId("paired-devices-note")).toHaveCount(0);
      // Its row gone, the keyboard is on the list's heading, never left on the page.
      await expect(section.getByRole("heading", { name: "Paired devices" })).toBeFocused();
      await picture(page, name("removed"));
    });

    test("Remove the last one: the list says it is empty, and the keyboard is on its heading", async ({
      page,
    }) => {
      const { settings, section } = await open(
        page,
        [listed([OWN, IPAD]), listed([OWN])],
        [{ kind: "done" }],
      );
      await removeConfirmed(page, section, IPAD.id);
      await expect(row(section, IPAD.id)).toHaveCount(0);
      await expect(settings.getByTestId("b-announcer")).toHaveText("Removed iPad");
      await expect(section.getByRole("heading", { name: "Paired devices" })).toBeFocused();
      // The app's own device is never removed here: with it alone, nothing is left to remove.
      await expect(section.getByTestId("device-remove")).toHaveCount(0);
    });

    test("Remove the only removable one of an empty list: the empty line, and the heading focused", async ({
      page,
    }) => {
      const other = listed([IPAD]);
      const { section } = await open(
        page,
        [
          { ...other, self: null },
          { ...listed([]), self: null },
        ],
        [{ kind: "done" }],
      );
      await removeConfirmed(page, section, IPAD.id);
      await expect(section.getByTestId("paired-devices-empty")).toBeVisible();
      await expect(section.getByRole("heading", { name: "Paired devices" })).toBeFocused();
    });

    test("Rename: the field on the row, then the name read back", async ({ page }) => {
      const renamed = { ...IPAD, name: "Kitchen iPad" };
      const { settings, section } = await open(
        page,
        [ALL, listed([OWN, PHONE_OLD, PHONE_NEW, renamed])],
        [{ kind: "done" }],
      );
      await row(section, IPAD.id).getByTestId("device-rename").click();
      const field = row(section, IPAD.id).getByTestId("device-rename-input");
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("iPad");
      await field.fill("Kitchen iPad");
      await picture(page, name("rename"));
      await row(section, IPAD.id).getByRole("button", { name: "Save" }).click();
      expect(await sentOf(page, "pairedDeviceRename")).toEqual([
        { type: "pairedDeviceRename", stamp: STAMP, deviceId: IPAD.id, name: "Kitchen iPad" },
      ]);
      await expect(row(section, IPAD.id)).toContainText("Kitchen iPad");
      await expect(settings.getByTestId("b-announcer")).toHaveText("Renamed to Kitchen iPad");
      // Cancel leaves the name as it was, and sends nothing.
      await row(section, PHONE_NEW.id).getByTestId("device-rename").click();
      await row(section, PHONE_NEW.id).getByTestId("device-rename-input").fill("Nope");
      await row(section, PHONE_NEW.id).getByRole("button", { name: "Cancel" }).click();
      await expect(row(section, PHONE_NEW.id)).toContainText("iPhone");
      expect(await sentOf(page, "pairedDeviceRename")).toHaveLength(1);
    });

    for (const held of ["its reply", "the list read after it"] as const)
      test(`a rename with ${held} held: no other Remove or Rename starts; once in, Remove asks first`, async ({
        page,
      }) => {
        const renamed = listed([OWN, PHONE_OLD, PHONE_NEW, { ...IPAD, name: "Kitchen iPad" }]);
        const { section } = await open(
          page,
          held === "its reply" ? [ALL, renamed] : [ALL, { held: renamed }],
          held === "its reply" ? [{ held: { kind: "done" } }] : [{ kind: "done" }],
        );
        await row(section, IPAD.id).getByTestId("device-rename").click();
        await row(section, IPAD.id).getByTestId("device-rename-input").fill("Kitchen iPad");
        await row(section, IPAD.id).getByRole("button", { name: "Save" }).click();
        await expect(row(section, IPAD.id).getByTestId("device-rename-input")).toHaveValue(
          "Kitchen iPad",
        );
        await expect(row(section, IPAD.id).getByTestId("device-rename-input")).not.toBeEditable();
        const remove = row(section, PHONE_OLD.id).getByTestId("device-remove");
        const rename = row(section, PHONE_OLD.id).getByTestId("device-rename");
        await expect(remove).toHaveAttribute("aria-disabled", "true");
        await expect(rename).toHaveAttribute("aria-disabled", "true");
        // Pressed anyway: nothing starts.
        await remove.click({ force: true });
        await rename.click({ force: true });
        await expect(page.getByTestId("device-remove-confirm")).toHaveCount(0);
        await expect(row(section, PHONE_OLD.id).getByTestId("device-rename-input")).toHaveCount(0);
        expect(await sentOf(page, "pairedDeviceRemove")).toEqual([]);
        expect(await sentOf(page, "pairedDeviceRename")).toHaveLength(1);
        await releaseHeld(page);
        await expect(row(section, IPAD.id)).toContainText("Kitchen iPad");
        await expect(remove).not.toHaveAttribute("aria-disabled");
        await remove.click();
        const confirm = page.getByTestId("device-remove-confirm");
        await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
        await expect(confirm.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(confirm).toHaveCount(0);
        expect(await sentOf(page, "pairedDeviceRemove")).toEqual([]);
        expect(await sentOf(page, "pairedDeviceRename")).toHaveLength(1);
      });

    test("a removal with its reply held: Removing… only once confirmed, and no Rename starts", async ({
      page,
    }) => {
      const { section } = await open(
        page,
        [ALL, listed([OWN, PHONE_NEW, IPAD])],
        [{ held: { kind: "done" } }],
      );
      await row(section, PHONE_OLD.id).getByTestId("device-remove").click();
      const confirm = page.getByTestId("device-remove-confirm");
      await expect(confirm.getByRole("button", { name: "Remove", exact: true })).toBeVisible();
      await confirm.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(confirm.getByRole("button", { name: "Removing…" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(confirm).toBeVisible();
      await releaseHeld(page);
      await expect(confirm).toHaveCount(0);
      expect(await sentOf(page, "pairedDeviceRemove")).toHaveLength(1);
      expect(await sentOf(page, "pairedDeviceRename")).toEqual([]);
    });

    test("stale: nothing was sent, and the list as it is now", async ({ page }) => {
      const { settings, section } = await open(
        page,
        [ALL, listed([OWN, PHONE_NEW, IPAD])],
        [{ kind: "stale" }],
      );
      await removeConfirmed(page, section, PHONE_OLD.id);
      const note = section.getByTestId("paired-devices-note");
      await expect(note).toHaveText("Nothing was sent. Check the list before trying again.");
      await expect(note).toHaveAttribute("role", "status");
      await expect(section.getByTestId("paired-device")).toHaveCount(3);
      await expect(settings.getByTestId("b-announcer")).toHaveText("");
      await picture(page, name("stale"));
    });

    test("refused: why, and the row left as it was", async ({ page }) => {
      const { settings, section } = await open(page, [ALL], [{ kind: "failed", reason: "other" }]);
      await removeConfirmed(page, section, PHONE_OLD.id);
      const note = section.getByTestId("paired-devices-note");
      await expect(note).toHaveText("Clawtrate couldn't remove iPhone. Nothing changed.");
      await expect(note).toHaveAttribute("role", "alert");
      await expect(row(section, PHONE_OLD.id)).toBeVisible();
      await expect(settings.getByTestId("b-announcer")).toHaveText("");
      // The row was left as it was: the list wasn't read again.
      expect(await sentOf(page, "pairedDevices")).toHaveLength(1);
      await picture(page, name("refused"));
    });

    test("not known: never Removed, the list read again, and said when it can't be", async ({
      page,
    }) => {
      const { settings, section } = await open(
        page,
        [ALL, { kind: "failed" }],
        [{ kind: "unknown" }],
      );
      await removeConfirmed(page, section, PHONE_OLD.id);
      await expect(section.getByTestId("paired-devices-note")).toHaveText(
        "Clawtrate couldn't confirm whether iPhone was removed, and couldn't read the list again.",
      );
      await expect(section.getByTestId("paired-devices-error")).toBeVisible();
      await expect(settings.getByTestId("b-announcer")).toHaveText("");
      await picture(page, name("unknown"));
    });

    test("a read that failed, with Try again", async ({ page }) => {
      const { section } = await open(page, [{ kind: "failed" }, ALL]);
      const failed = section.getByTestId("paired-devices-error");
      await expect(failed).toContainText("Clawtrate couldn't read the paired devices.");
      await picture(page, name("error"));
      await failed.getByRole("button", { name: "Try again" }).click();
      await expect(section.getByTestId("paired-device")).toHaveCount(4);
    });

    test("an empty list says so", async ({ page }) => {
      const { section } = await open(page, [listed([])]);
      await expect(section.getByTestId("paired-devices-empty")).toHaveText(
        "No phones or computers are paired with homelab.",
      );
      await picture(page, name("empty"));
    });

    test("without full access: no list read, nothing to press", async ({ page }) => {
      const { section } = await open(page, [ALL], [], { canManage: false });
      await expect(section.getByTestId("paired-devices-not-allowed")).toHaveText(
        "This device doesn't have permission to view, rename or remove paired devices on homelab.",
      );
      await expect(section.getByTestId("paired-device")).toHaveCount(0);
      expect(await sentOf(page, "pairedDevices")).toEqual([]);
      await picture(page, name("not-allowed"));
    });
  });
}

/** Settings open on this Mac's own page, as its owner: `reads` and `changes` as in `open`. */
const openHere = (page: Page, reads: unknown[], changes: unknown[] = []) =>
  open(page, reads, changes, {}, "here");

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`#4146: the owner's own devices on this Mac, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    const name = (scene: string) => `paired-devices-${scene}-dark-${size.name}.png`;
    const own = (devices: unknown[]) => ({ ...listed(devices), self: null });
    const NOBODYS = { ...PHONE_NEW, name: "Phone", mayMark: "alone" };
    const MINE = { ...PHONE_NEW, name: "Phone", mine: true };
    const NOBODY_THERE = { ...PHONE_NEW, name: "Phone" };

    test("#4146: This is mine asks once, then the row begins with Yours and has Not mine", async ({
      page,
    }) => {
      const { settings, section } = await openHere(
        page,
        [own([NOBODYS, IPAD]), own([MINE, IPAD])],
        [{ kind: "done" }],
      );
      const mark = row(section, NOBODYS.id).getByTestId("device-mark");
      await expect(mark).toHaveText("This is mine");
      // One of someone else's in the team: nothing to press but Rename and Remove.
      await expect(row(section, IPAD.id).getByTestId("device-mark")).toHaveCount(0);
      await picture(page, name("nobodys"));
      // Pip may send email from a connected account: the question says that turns off.
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connections: {
            reviewed: 1,
            accounts: [
              {
                id: "account-desk",
                address: "desk@example.com",
                state: "connected",
                confirmed: true,
                offered: ["draft"],
                grantsKnown: true,
                bots: [{ botId: "pip", allowed: [], renew: [], send: "ask", stored: true }],
              },
            ],
          },
        }));
      });
      await mark.click();
      const question = page.getByTestId("device-mark-confirm");
      const code = question.getByRole("textbox", { name: "Code from Phone" });
      await expect(code).toBeFocused();
      await expect(question.locator("#device-mark-line")).toHaveText(
        /Sending email turns off for all your bots until you turn it on again\.$/,
      );
      await picture(page, name("mark"));
      await code.fill("abcd 2345");
      await question.getByRole("button", { name: "Yes, it's mine" }).click();
      await expect(question).toHaveCount(0);
      await expect(row(section, MINE.id)).toContainText("Yours · Connected");
      await expect(mark).toHaveText("Not mine");
      await expect(mark).toBeFocused();
      await expect(settings.getByTestId("b-announcer")).toHaveText("Phone is marked as yours");
      expect(await sentOf(page, "pairedDeviceMark")).toEqual([
        {
          type: "pairedDeviceMark",
          stamp: STAMP,
          deviceId: NOBODYS.id,
          mine: true,
          code: "ABCD2345",
        },
      ]);
      await picture(page, name("mine"));
    });

    test("#5578: a held Enter or Space marks no device as the person's own, in the code's field or on the button, and a new Enter does", async ({
      page,
    }) => {
      const { section } = await openHere(page, [own([NOBODYS]), own([MINE])], [{ kind: "done" }]);
      await row(section, NOBODYS.id).getByTestId("device-mark").click();
      const question = page.getByTestId("device-mark-confirm");
      const code = question.getByTestId("device-mark-code");
      await code.fill("ABCD2345");
      await repeatsAlone(page, "Enter");
      await question.getByRole("button", { name: "Yes, it's mine" }).focus();
      for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
      await settle(page);
      expect(await sentOf(page, "pairedDeviceMark")).toEqual([]);
      await code.press("Enter");
      await expect.poll(() => sentOf(page, "pairedDeviceMark")).toHaveLength(1);
    });

    test("#4146: from another computer each marked device says Yours, and Not mine takes that back at once", async ({
      page,
    }) => {
      const pad = { ...IPAD, mine: true };
      const { section } = await open(
        page,
        [listed([OWN, MINE, pad, PHONE_OLD]), listed([OWN, NOBODY_THERE, pad, PHONE_OLD])],
        [{ kind: "done" }],
      );
      await expect(row(section, MINE.id)).toContainText("Yours · Connected");
      await expect(row(section, pad.id)).toContainText("Yours · ");
      // This app's own row and an unmarked one have no button for it, as a mark is never given here.
      await expect(section.getByRole("button", { name: /^(Not mine|This is mine)/ })).toHaveCount(
        2,
      );
      await picture(page, name("marked-there"));
      await row(section, MINE.id).getByTestId("device-mark").click();
      await expect(row(section, MINE.id)).not.toContainText("Yours");
      expect(await sentOf(page, "pairedDeviceMark")).toEqual([
        { type: "pairedDeviceMark", stamp: STAMP, deviceId: MINE.id, mine: false },
      ]);
    });

    test("#4146: with a team the question also says it can read the accounts and manage the team", async ({
      page,
    }) => {
      const { section } = await openHere(page, [own([{ ...NOBODYS, mayMark: "team" }])]);
      await row(section, NOBODYS.id).getByTestId("device-mark").click();
      await expect(page.getByTestId("device-mark-confirm")).toContainText(
        "It can also have your bots read the accounts you connected, and manage your team and bots as you.",
      );
      await picture(page, name("mark-team"));
    });

    test("#3617: a device that joins comes onto the open list and says that it waits to be marked, and the question says where its code is", async ({
      page,
    }) => {
      const LAPTOP = { ...PHONE_NEW, name: "Laptop", mayMark: "team", waits: true };
      const { section } = await openHere(page, [own([IPAD]), own([IPAD, LAPTOP])]);
      const waiting = row(section, LAPTOP.id);
      await expect(row(section, IPAD.id)).toBeVisible();
      await expect(waiting).toHaveCount(0);
      // It joins while the list is on screen, as the engine says it.
      await page.evaluate(({ id, name }) => {
        const joined = { codeId: "code-1", deviceId: id, name };
        (
          window as unknown as {
            clawtrateFixture: {
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
            };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, joined },
        }));
      }, LAPTOP);
      await expect(waiting).toContainText("Waiting to be marked as yours · Connected");
      await expect(waiting.getByRole("button")).toHaveText(["This is mine", "Rename", "Remove"]);
      await picture(page, name("waits"));
      await waiting.getByTestId("device-mark").click();
      await expect(page.getByTestId("device-mark-confirm")).toContainText(
        "Laptop shows the code. If it doesn't, go to Settings › Computers there, choose Studio and press Mark as yours.",
      );
      await picture(page, name("mark-waits"));
    });

    test("#4146: an iPhone's row offers This is mine, or says to open Clawtrate on it, or that it needs a newer version", async ({
      page,
    }) => {
      const iphone = { mayMark: "alone", iphone: true };
      const CAN = { ...PHONE_NEW, ...iphone, name: "iPhone Air", markCode: true };
      const CLOSED = { ...PHONE_OLD, ...iphone, name: "iPhone 17 Pro", markCode: false };
      const OLDER = { ...IPAD, ...iphone, name: "iPhone 15", markCode: false, connected: true };
      const { section } = await openHere(page, [own([CAN, CLOSED, OLDER])]);
      await expect(row(section, CLOSED.id)).toContainText(
        "To mark this iPhone as yours, open Clawtrate on it first.",
      );
      await expect(row(section, OLDER.id)).toContainText(
        "This iPhone can't be marked as yours yet. It needs a newer version of the app.",
      );
      for (const { id } of [CLOSED, OLDER])
        await expect(row(section, id).getByTestId("device-mark")).toHaveCount(0);
      await picture(page, name("iphones"));
      await row(section, CAN.id).getByRole("button", { name: "This is mine: iPhone Air" }).click();
      const question = page.getByTestId("device-mark-confirm");
      await expect(question.getByRole("textbox", { name: "Code from iPhone Air" })).toBeFocused();
      await expect(question).toContainText(
        "On iPhone Air, go to Settings › Computers, choose Studio and press Mark as yours.",
      );
      await picture(page, name("mark-iphone"));
    });
  });
}

// This Mac marked as the person's own on homelab: the row on its page, and the sheet with its code.
for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`#4146: marking this Mac as yours, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    const name = (scene: string) => `own-mark-${scene}-dark-${size.name}.png`;

    /**
     * homelab's page, or this Mac's own (`here`), this device's mark there read as `mark`, and its
     * codes as `ownMarkCode`, with `more`. `ownMarkOpened` is what Terminal was asked to open. A
     * password is answered by `ownMarkTried`; `ownMarkPasswords` are those given.
     */
    async function openMark(
      page: Page,
      mark: unknown,
      machine: "ssh" | "here" = "ssh",
      more: object = {},
    ) {
      const kept = { id: "home-homelab", name: "homelab", current: true, revoked: false };
      const change = { machine: { kept: { ...kept, removal: null }, run: null } } as Change;
      const opened = await open(page, [ALL], [], machine === "ssh" ? change : {}, machine);
      await page.evaluate(
        ({ mark, expiresAt, more }) => {
          type Fixture = {
            invoke(command: { type: string }): Promise<unknown>;
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
          };
          const marks = window as unknown as {
            clawtrateFixture: Fixture;
            ownMark: unknown;
            ownMarkEnd: (end: string) => void;
            ownMarkOpened: unknown;
            ownMarkPasswords: string[];
            ownMarkTried: (answer: unknown) => void;
          };
          marks.ownMark = mark;
          marks.ownMarkPasswords = [];
          const fixture = marks.clawtrateFixture;
          const invoke = fixture.invoke.bind(fixture);
          fixture.invoke = (command) => {
            if (command.type === "ownMarkPassword") {
              marks.ownMarkPasswords.push((command as unknown as { password: string }).password);
              return new Promise((resolve) => (marks.ownMarkTried = resolve));
            }
            if (command.type === "ownMarkAsk")
              return Promise.resolve({ kind: "asks", id: "ask-1", account: "maria" });
            if (command.type === "ownMark") return Promise.resolve(marks.ownMark);
            if (command.type === "ownMarkCode")
              return Promise.resolve({
                kind: "made",
                id: "code-1",
                code: "KRWX27QM",
                expiresAt,
                by: "terminal",
                command: { line: "ssh -t -- homelab 'sudo -k …'", reaches: true },
                opens: true,
                ...more,
              });
            if (command.type === "ownMarkTerminal") {
              marks.ownMarkOpened = command;
              return Promise.resolve(true);
            }
            if (command.type === "ownMarkEnd")
              return new Promise((resolve) => (marks.ownMarkEnd = resolve));
            return invoke(command);
          };
          // Connected anew: its own mark is read again.
          fixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, hello: state.connection.hello + 1 },
          }));
        },
        { mark, expiresAt: at + 5 * 60_000, more },
      );
      return { ...opened, row: opened.settings.getByTestId("own-mark") };
    }

    test("#4146: the row makes a code, the sheet shows it, and then that this Mac is yours", async ({
      page,
    }) => {
      const { row } = await openMark(page, { kind: "offered", by: "terminal" });
      await expect(row).toContainText("Mark this Mac as yours");
      await picture(page, name("row"));
      await row.getByRole("button", { name: "Mark this Mac as yours" }).click();
      const sheet = page.getByTestId("own-mark-sheet");
      await expect(sheet).toContainText(
        "In Terminal, enter the password of homelab's administrator, then this code.",
      );
      await expect(sheet.getByTestId("own-mark-code")).toContainText("KRWX 27QM");
      await expect(sheet.getByRole("button", { name: "Open Terminal" })).toBeVisible();
      await picture(page, name("code"));
      await page.evaluate(() => {
        const marks = window as unknown as {
          ownMark: unknown;
          ownMarkEnd: (end: string) => void;
        };
        marks.ownMark = { kind: "mine" };
        marks.ownMarkEnd("marked");
      });
      await expect(sheet).toContainText("homelab now knows this Mac is yours.");
      await picture(page, name("marked"));
      await sheet.getByRole("button", { name: "Done" }).click();
      await expect(row).toContainText("Yours");
      await expect(row.getByRole("button", { name: "Not mine" })).toBeVisible();
      await picture(page, name("mine"));
    });

    test("#4146: over SSH the sheet asks for that computer's password, says when it was wrong, and marks this Mac", async ({
      page,
    }) => {
      const { row } = await openMark(page, { kind: "offered", by: "password" });
      await row.getByRole("button", { name: "Mark this Mac as yours" }).click();
      const sheet = page.getByTestId("own-mark-sheet");
      const field = sheet.getByRole("textbox", { name: "Password" });
      const mark = sheet.locator("button[type=submit]");
      const answers = (kind: string) =>
        page.evaluate(
          (kind) =>
            (window as unknown as { ownMarkTried: (answer: unknown) => void }).ownMarkTried({
              kind,
            }),
          kind,
        );
      await expect(sheet).toContainText(
        "Enter the password you use to log in to homelab as maria.",
      );
      await expect(sheet).toContainText("Clawtrate uses it once and doesn't save it.");
      await expect(field).toBeFocused();
      await expect(mark).toHaveAttribute("aria-disabled", "true");
      await picture(page, name("password"));

      await page.keyboard.type("not this one");
      await page.keyboard.press("Enter");
      await expect(mark).toHaveText("Marking…");
      await expect(mark).toBeFocused();
      await expect(field).toHaveValue("");
      await picture(page, name("password-marking"));
      // A second press while it runs sends nothing.
      await page.keyboard.press("Enter");

      await answers("wrong");
      await expect(sheet.getByRole("alert")).toHaveText("That password didn't work. Try again.");
      await expect(sheet).toContainText("log in to homelab as maria.");
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("");
      await page.keyboard.press("ControlOrMeta+z");
      await expect(field).toHaveValue("");
      await picture(page, name("password-wrong"));

      await page.keyboard.type("made up");
      await mark.click();
      await page.evaluate(() => {
        (window as unknown as { ownMark: unknown }).ownMark = { kind: "mine" };
      });
      await answers("marked");
      await expect(sheet).toContainText("homelab now knows this Mac is yours.");
      await picture(page, name("password-done"));
      expect(
        await page.evaluate(
          () => (window as unknown as { ownMarkPasswords: string[] }).ownMarkPasswords,
        ),
      ).toEqual(["not this one", "made up"]);
      await sheet.getByRole("button", { name: "Done" }).click();
      await expect(row).toContainText("Yours");
    });

    test("#4146: where Clawtrate there takes the code too, the sheet says so under what Terminal takes", async ({
      page,
    }) => {
      const both = { app: true, name: "MacBook Pro" };
      const { row } = await openMark(page, { kind: "offered", by: "terminal" }, "ssh", both);
      await row.getByRole("button", { name: "Mark this Mac as yours" }).click();
      const sheet = page.getByTestId("own-mark-sheet");
      await expect(sheet.getByRole("button", { name: "Open Terminal" })).toBeVisible();
      await expect(sheet).toContainText(
        "Or, in Clawtrate on homelab: open that computer's page in Settings › Computers and press This is mine for MacBook Pro.",
      );
      await picture(page, name("both"));
    });

    test("#4146: on this Mac's own page, the app's only computer, Terminal is opened by its id", async ({
      page,
    }) => {
      const { row } = await openMark(page, { kind: "offered", by: "terminal" }, "here");
      await row.getByRole("button", { name: "Mark this Mac as yours" }).click();
      const sheet = page.getByTestId("own-mark-sheet");
      await sheet.getByRole("button", { name: "Open Terminal" }).click();
      const opened = () =>
        page.evaluate(() => (window as unknown as { ownMarkOpened: unknown }).ownMarkOpened);
      await expect.poll(opened).toEqual({ type: "ownMarkTerminal", homeId: "home-here" });
    });

    test("#4146: where the owner can't be confirmed the row says so, with nothing to press", async ({
      page,
    }) => {
      const { row } = await openMark(page, { kind: "unconfirmable" });
      await expect(row).toContainText(
        "homelab doesn't ask for a password in Terminal, so it can't confirm that you're its owner.",
      );
      await expect(row.getByRole("button")).toHaveCount(0);
      await picture(page, name("unconfirmable"));
    });

    test("#4146: where the bots' account isn't an administrator the row says so, with nothing to press", async ({
      page,
    }) => {
      const { row } = await openMark(page, { kind: "not-administrator" });
      await expect(row).toContainText(
        "Your bots' account on homelab isn't an administrator, so no device can be marked as yours there.",
      );
      await expect(row.getByRole("button")).toHaveCount(0);
      await picture(page, name("not-administrator"));
    });

    test("#4146: another device marked as yours is said until it is dismissed, with what to do", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          deviceMarked: { id: "marked-1", name: "Laptop", computer: "homelab", app: true },
        }));
      });
      const notice = page.getByTestId("rail-notice");
      await expect(notice).toContainText(
        "Laptop was marked as yours on homelab. If that wasn't you, press Not mine beside it under Paired devices on homelab.",
      );
      await picture(page, name("notice"));
      await notice.getByRole("button", { name: "Dismiss notice" }).click();
      await expect(notice).toHaveCount(0);
    });

    test("#4146: on a computer just added, the devices marked there already are said once, and the way to them", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&other=connected`);
      await page.evaluate(
        ({ devices, connection }) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: {
              invoke(command: { type: string }): Promise<unknown>;
              setState(change: (state: ClawtrateState) => ClawtrateState): void;
            };
          };
          const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
          clawtrateFixture.invoke = (command) => {
            if (command.type === "machinesFound") return Promise.resolve([]);
            return command.type === "pairedDevices" ? Promise.resolve(devices) : invoke(command);
          };
          clawtrateFixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, engine: true, ...connection },
            markedAlready: { id: "already-1", computer: "homelab", count: 2 },
          }));
        },
        {
          devices: listed([OWN, { ...PHONE_NEW, mine: true }, { ...IPAD, mine: true }]),
          connection: onBox(),
        },
      );
      const notice = page.getByTestId("rail-notice");
      await expect(notice).toContainText(
        "2 devices are already marked as yours on homelab. Check that you know them.",
      );
      await picture(page, name("already"));
      await notice.getByRole("button", { name: "See them" }).click();
      const section = settingsPage(page).getByTestId("paired-devices");
      await expect(section.getByRole("heading")).toBeFocused();
      await expect(section.getByRole("button", { name: /^Not mine/ })).toHaveCount(2);
    });

    const joinedAs = (page: Page, device: string) =>
      page.evaluate((called) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          deviceJoined: {
            ...{ id: "joined-1", name: called, computer: "Studio" },
            by: { name: "Noor" },
          },
        }));
      }, device);

    test("#3617: another device that joined as this person is said with who made its code, and Remove", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      await joinedAs(page, "iPhone");
      const notice = page.getByTestId("rail-notice");
      await expect(notice).toContainText("A new device joined as you: iPhone.");
      await expect(notice).toContainText("Noor made its code.");
      await picture(page, name("joined"));
      await notice.getByRole("button", { name: "Remove", exact: true }).click();
      const question = page.getByTestId("joined-remove-confirm");
      await expect(question).toContainText("iPhone will no longer open the bots on Studio.");
      await question.getByRole("button", { name: "Remove", exact: true }).click();
      await expect(question).toHaveCount(0);
      await expect(notice.filter({ hasText: "Removed iPhone" })).toBeVisible();
      const removed = await page.evaluate(() =>
        (
          window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
        ).clawtrateFixture.sent.filter(({ type }) => type === "removeDeviceJoined"),
      );
      expect(removed).toEqual([{ type: "removeDeviceJoined", id: "joined-1" }]);
    });

    test("#3617: with the sidebar folded it stands above the message box, and the longest name leaves who made the code whole", async ({
      page,
    }) => {
      await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
      if (size.name !== "phone") await page.keyboard.press("ControlOrMeta+b");
      await joinedAs(page, "Noor's old travel laptop. You made its code. Nothing to do.");
      const notice = page.locator(".conversation > [data-testid=rail-notice]");
      await expect(notice).toContainText(
        "A new device joined as you: Noor's old travel laptop You mad…",
      );
      const made = notice.getByText("Noor made its code.", { exact: true });
      await expect(made).toBeVisible();
      const [line, box, composer] = await Promise.all([
        made.evaluate((each) => [
          each.scrollWidth <= each.clientWidth,
          each.scrollHeight <= each.clientHeight,
        ]),
        notice.boundingBox(),
        page.locator(".composer-inner").boundingBox(),
      ]);
      expect(line).toEqual([true, true]);
      expect(box!.y + box!.height).toBeLessThanOrEqual(composer!.y);
      await picture(page, name("joined-longest"));
      await notice.getByRole("button", { name: "Dismiss notice" }).click();
      await expect(notice).toHaveCount(0);
    });
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`the last other device on this Mac, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#4124: where a device waits for a yes, Remove on it says what is left to let this app back in", async ({
      page,
    }) => {
      const { section } = await openHere(page, [listed([OWN, PHONE_NEW])]);
      await page.evaluate(() =>
        (
          window as unknown as {
            clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          joining: { letIn: true, requests: [] },
        })),
      );
      await row(section, PHONE_NEW.id).getByTestId("device-remove").click();
      await expect(page.getByTestId("device-remove-confirm")).toContainText(
        "This is the last device that could let this app back in. Without it, only the administrator's command on this Mac can.",
      );
      await picture(page, `paired-devices-last-other-dark-${size.name}.png`);
    });
  });

// Where the keyboard goes once a device's name field closes (#2700), with the page's own focus.
test.describe("Settings › Machines › Paired devices: focus after a rename", () => {
  test.use(
    contextFor(
      SIZES.find(({ name }) => name === "1440")!,
      "dark",
    ),
  );

  test("#2700: a confirmed Save, then Escape, then Cancel each put the keyboard on that device's own Rename", async ({
    page,
  }) => {
    const renamed = listed([OWN, PHONE_OLD, PHONE_NEW, { ...IPAD, name: "Kitchen iPad" }]);
    const { settings, section } = await open(page, [ALL, renamed], [{ kind: "done" }]);
    await row(section, IPAD.id).getByTestId("device-rename").click();
    await row(section, IPAD.id).getByTestId("device-rename-input").fill("Kitchen iPad");
    await page.keyboard.press("Enter");
    await expect(settings.getByTestId("b-announcer")).toHaveText("Renamed to Kitchen iPad");
    await expect(row(section, IPAD.id).getByTestId("device-rename")).toBeFocused();
    for (const close of ["Escape", "Cancel"] as const) {
      await row(section, PHONE_NEW.id).getByTestId("device-rename").click();
      await row(section, PHONE_NEW.id).getByTestId("device-rename-input").fill("Nope");
      if (close === "Escape") await page.keyboard.press("Escape");
      else await row(section, PHONE_NEW.id).getByRole("button", { name: "Cancel" }).click();
      await expect(row(section, PHONE_NEW.id).getByTestId("device-rename")).toBeFocused();
      await expect(settings.first()).toBeVisible();
    }
    expect(await sentOf(page, "pairedDeviceRename")).toHaveLength(1);
  });

  test("#2700: another Settings section shown while the Save is answered: nothing in Paired devices takes the keyboard", async ({
    page,
  }) => {
    const renamed = listed([OWN, PHONE_OLD, PHONE_NEW, { ...IPAD, name: "Kitchen iPad" }]);
    const { settings, section } = await open(page, [ALL, renamed], [{ held: { kind: "done" } }]);
    await row(section, IPAD.id).getByTestId("device-rename").click();
    await row(section, IPAD.id).getByTestId("device-rename-input").fill("Kitchen iPad");
    await page.keyboard.press("Enter");
    await expect.poll(() => sentOf(page, "pairedDeviceRename")).toHaveLength(1);
    await settings
      .getByRole("button", { name: /^General/ })
      .first()
      .click();
    await expect(settings.getByTestId("paired-devices")).toBeHidden();
    const before = await page.evaluate(
      () => document.activeElement?.outerHTML.slice(0, 80) ?? null,
    );
    await releaseHeld(page);
    await page.waitForTimeout(500);
    const after = await page.evaluate(() => ({
      html: document.activeElement?.outerHTML.slice(0, 80) ?? null,
      inPaired: document.activeElement?.closest('[data-testid="paired-devices"]') !== null,
    }));
    expect(after.inPaired).toBe(false);
    expect(after.html).toBe(before);
  });
});

// The list read after a Save answers; before the close is drawn, the connection or the grant may
// change. Every element that takes focus is recorded (`focusin`): on the same connection and grant,
// the device's Rename, or the heading once its row is gone; on another, nothing at all.
for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`Settings › Machines › Paired devices: focus after a rename, at ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    const frames = (page: Page) =>
      page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );

    for (const change of ["none", "row gone", "another connection", "grant lost"] as const)
      test(`#2700: the list read after a Save answers, then ${change === "none" ? "nothing changes" : change} before the close is drawn`, async ({
        page,
      }) => {
        const reread =
          change === "row gone"
            ? listed([OWN, PHONE_OLD, PHONE_NEW])
            : listed([OWN, PHONE_OLD, PHONE_NEW, { ...IPAD, name: "Kitchen iPad" }]);
        const { section } = await open(page, [ALL, { held: reread }, ALL], [{ kind: "done" }]);
        const field = row(section, IPAD.id).getByTestId("device-rename-input");
        await row(section, IPAD.id).getByTestId("device-rename").click();
        await field.fill("Kitchen iPad");
        await field.press("Enter");
        await expect.poll(() => sentOf(page, "pairedDevices")).toHaveLength(2);
        await expect(field).toBeFocused();
        await page.evaluate(async (change) => {
          const seen: string[] = [];
          (window as unknown as { pdFocused: string[] }).pdFocused = seen;
          document.addEventListener("focusin", (event) => {
            const target = event.target as HTMLElement;
            seen.push(`${target.tagName} ${target.getAttribute("data-testid") ?? target.id}`);
          });
          (window as unknown as { pdRelease: () => void }).pdRelease();
          for (let n = 0; n < 6; n += 1) await Promise.resolve();
          if (change === "another connection" || change === "grant lost")
            (
              window as unknown as {
                clawtrateFixture: {
                  setState(change: (state: ClawtrateState) => ClawtrateState): void;
                };
              }
            ).clawtrateFixture.setState((state) => ({
              ...state,
              connection: {
                ...state.connection,
                ...(change === "grant lost"
                  ? { canManage: false }
                  : { hello: state.connection.hello + 1 }),
              },
            }));
        }, change);
        await expect(field).toHaveCount(0);
        if (change === "grant lost")
          await expect(section.getByTestId("paired-devices-not-allowed")).toBeVisible();
        if (change === "another connection")
          await expect.poll(() => sentOf(page, "pairedDevices")).toHaveLength(3);
        await frames(page);
        await frames(page);
        const focused = await page.evaluate(
          () => (window as unknown as { pdFocused: string[] }).pdFocused,
        );
        expect(focused).toEqual(
          change === "none"
            ? ["BUTTON device-rename"]
            : change === "row gone"
              ? ["H4 paired-devices-title"]
              : [],
        );
      });
  });
