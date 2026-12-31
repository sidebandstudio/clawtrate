// Settings › People on the engine (#3617), against approved records, at 1440 and at phone width,
// dark and light: nobody but the owner, several people with a long name and a device to spare or
// none, Invite someone with the routines asked before it, a code until it expires or someone joins,
// another role, the question before an Owner is made, Remove, the engine away, a list that couldn't
// be read, and the bots others deleted at the foot. What the engine answers is made up here.
import { test, type Page } from "@playwright/test";
import type {
  ClawtrateState,
  DeletedBot,
  PeopleRead,
  Person,
  PersonCode,
  UnclaimedRoutine,
} from "../packages/core/src/index.ts";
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
  THEMES,
} from "./fixture.ts";

const AT = NOW.getTime();
const MINUTES = 60_000;
type Listed = Extract<PeopleRead, { kind: "listed" }>;

const OWNER: Person = {
  owner: true,
  name: "Ana",
  role: "owner",
  you: true,
  devices: [
    { id: "d1", name: "Studio Mac" },
    { id: "d2", name: "Ana's iPhone" },
  ],
};
const SAM: Person = {
  id: "sam",
  name: "Sam",
  role: "member",
  devices: [{ id: "d3", name: "Sam's iPhone" }],
};
const PEOPLE: Person[] = [
  OWNER,
  { id: "noor", name: "Noor", role: "owner", devices: [{ id: "d4", name: "Noor's MacBook" }] },
  { id: "kit", name: "Kit", role: "manager", devices: [] },
  {
    id: "long",
    // As long as a name can be, and with no space to break at.
    name: "Bartholomeus-Maximilianus-van-der-Bergen",
    role: "member",
    devices: [{ id: "d5", name: "The tablet on the wall by the kitchen door" }],
  },
  SAM,
];
const listed = (people: Person[], more: Partial<Listed> = {}): Listed => ({
  kind: "listed",
  people: people.map((person) => ({ ...person, addsDevice: true })),
  invites: [],
  may: { invites: ["owner", "manager", "member"], change: true },
  ...more,
});
const DELETED: DeletedBot[] = [
  { id: 2, name: "Marlow", at: AT - 60 * MINUTES, forGood: true, by: "Kit", told: true },
  { id: 1, name: "Ada", at: AT - 3 * 1440 * MINUTES, folderKept: true, by: "Noor", told: true },
];
const every = (minutes: number): UnclaimedRoutine["schedule"] => ({
  kind: "every",
  everyMs: minutes * MINUTES,
  expr: null,
  tz: null,
  at: null,
  name: null,
});
const ROUTINES: UnclaimedRoutine[] = [
  { id: "r1", botId: "otto", name: "Check the disks", schedule: every(60), mark: "1" },
  { id: "r2", botId: "otto", name: "Tidy the logs", schedule: every(30), mark: "2" },
];
const code = (personId: string, more: Partial<PersonCode> = {}): PersonCode =>
  ({
    kind: "made",
    link: "clawtrate://pair?host=studio.tailnet.example&code=MADEUPCODEABCDEFGHIJ",
    expiresAtMs: AT + 5 * MINUTES,
    codeId: `code-${personId}`,
    personId,
    ...more,
  }) as PersonCode;

type Answers = {
  listPeople: PeopleRead;
  personCode?: PersonCode;
  listDeletedBots?: { bots: DeletedBot[] };
  listUnclaimedRoutines?: { kind: "listed"; routines: UnclaimedRoutine[] };
  removePerson?: { kind: "done" | "failed" };
  cancelPersonCode?: { kind: "done" };
};
type Scene = {
  clawtrateFixture: {
    invoke(command: { type: string }): Promise<unknown>;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
  };
  engineSays?: Record<string, unknown>;
};

/** What the engine answers from now on, and that its list reads otherwise. */
const says = (page: Page, answers: Partial<Answers>) =>
  page.evaluate((given) => {
    const scene = window as unknown as Scene;
    const fixture = scene.clawtrateFixture;
    if (scene.engineSays === undefined) {
      const told: Record<string, unknown> = {
        listDeletedBots: { bots: [] },
        listUnclaimedRoutines: { kind: "listed", routines: [] },
        claimRoutine: { kind: "done" },
        setOwnerName: { kind: "done" },
        setPersonRole: { kind: "done" },
        removePerson: { kind: "done" },
      };
      scene.engineSays = told;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command) =>
        command.type in told ? told[command.type] : invoke(command);
    }
    Object.assign(scene.engineSays, given);
    fixture.setState((state) => ({ ...state, people: (state.people ?? 0) + 1 }));
  }, answers);

async function open(page: Page, theme: "light" | "dark", answers: Answers) {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`, theme);
  await says(page, answers);
  await page.keyboard.press("ControlOrMeta+,");
  await settingsPage(page).getByRole("button", { name: "People", exact: true }).click();
  // The page itself, without the list beside it.
  const settings = page.getByTestId("settings");
  await expect(settings.locator("#b-section-title")).toHaveText("People");
  return settings;
}

for (const size of SIZES.filter((each) => each.name === "1440" || each.name === "phone"))
  for (const theme of THEMES)
    test.describe(`People ${size.name} ${theme}`, () => {
      test.use({ ...contextFor(size, theme), reducedMotion: "reduce" });
      const shot = (page: Page, what: string) =>
        picture(page, `people-${what}-${theme}-${size.name}.png`);

      test("#3617: with nobody but the owner there is Invite someone alone, which asks about routines first and then for a name", async ({
        page,
      }) => {
        const { name: _name, ...unnamed } = OWNER;
        const settings = await open(page, theme, {
          listPeople: listed([unnamed], { unmarked: 2 }),
          listUnclaimedRoutines: { kind: "listed", routines: ROUTINES },
          personCode: code("new"),
        });
        await expect(settings.getByTestId("person")).toHaveCount(0);
        await shot(page, "alone");
        const opener = settings.getByRole("button", { name: /^Invite someone/ });
        await opener.click();
        const routines = page.getByTestId("people-routines");
        await expect(routines.getByRole("checkbox")).toHaveCount(2);
        await shot(page, "routines");
        await routines.getByRole("checkbox", { name: /Check the disks/ }).check();
        await routines.getByRole("button", { name: "Continue" }).click();
        const sheet = page.getByTestId("people-invite");
        await expect(sheet.getByLabel("Their name")).toBeFocused();
        await expect(sheet).toContainText("2 devices here aren't marked as yours.");
        await shot(page, "invite");
        await sheet.getByRole("radio", { name: "Manager" }).check();
        await expect(sheet).toContainText(
          "have a bot run any command and change any file on this computer.",
        );
        await shot(page, "invite-manager");
        await sheet.getByRole("button", { name: "Make a code" }).click();
        await expect(sheet.getByRole("alert")).toHaveText("Add their name.");
        await expect(sheet.getByLabel("Their name")).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        await expect(opener).toBeFocused();
      });

      test("#3617: everyone is listed with their role and devices, a long name whole, with the bots others deleted at the foot", async ({
        page,
      }) => {
        const settings = await open(page, theme, {
          listPeople: listed(PEOPLE),
          listDeletedBots: { bots: DELETED },
        });
        const rows = settings.getByTestId("person");
        await expect(rows).toHaveCount(PEOPLE.length);
        await expect(rows.first()).toContainText("You");
        await expect(rows.first().getByRole("button")).toHaveCount(0);
        // Nothing is cut at its edge, however narrow the page.
        for (const row of await rows.all())
          expect(await row.evaluate((each) => each.scrollWidth <= each.clientWidth)).toBe(true);
        await shot(page, "several");
        const foot = settings.getByRole("group", { name: "Deleted bots" });
        await expect(foot.locator(".sp-row")).toHaveCount(DELETED.length);
        await foot.scrollIntoViewIfNeeded();
        await shot(page, "deleted");
      });

      test("#3617: a code is shown until someone joins with it, and its sheet then says who and on what", async ({
        page,
      }) => {
        const settings = await open(page, theme, {
          listPeople: listed([OWNER]),
          personCode: code("sam"),
        });
        await settings.getByRole("button", { name: /^Invite someone/ }).click();
        const invite = page.getByTestId("people-invite");
        await invite.getByLabel("Their name").fill("Sam");
        await invite.getByRole("button", { name: "Make a code" }).click();
        const sheet = page.getByTestId("people-code");
        await expect(sheet.getByRole("heading", { name: "Sam's code" })).toBeVisible();
        await expect(sheet.getByRole("button", { name: "Copy code" })).toBeFocused();
        // The row behind it says until when, once the engine lists the code.
        const sams = { codeId: "code-sam", personId: "sam", name: "Sam", role: "member" } as const;
        const invites = [{ ...sams, expiresAt: AT + 5 * MINUTES, mine: true as const }];
        await says(page, { listPeople: listed([OWNER], { invites }) });
        await expect(settings.getByText(/^Sam's code works until/)).toBeAttached();
        await shot(page, "code");
        await says(page, { listPeople: listed([OWNER, SAM]) });
        const joined = sheet.getByRole("heading", { name: "Sam joined as a Member" });
        await expect(joined).toBeFocused();
        await expect(sheet).toContainText("On Sam's iPhone. If that isn't Sam, remove them.");
        await shot(page, "joined");
        await sheet.getByRole("button", { name: "Done" }).click();
        await expect(settings.getByRole("button", { name: /^Invite someone/ })).toBeFocused();
        await expect(settings.getByTestId("person")).toHaveCount(2);
        await expect(settings.getByRole("status").filter({ hasText: "joined" })).toHaveCount(0);
        // The code for another device of theirs, taken back.
        await says(page, { cancelPersonCode: { kind: "done" } });
        const adds = settings.getByRole("button", { name: "Add a device for Sam" });
        await adds.click();
        await sheet.getByRole("button", { name: "Cancel code" }).click();
        await expect(sheet).toHaveCount(0);
        await expect(adds).toBeFocused();
      });

      test("#3617: a code that ran out gives way to a new one, and the page says who joined while its sheet was closed", async ({
        page,
      }) => {
        const settings = await open(page, theme, {
          listPeople: listed([OWNER, SAM]),
          personCode: code("mia", { expiresAtMs: AT } as Partial<PersonCode>),
        });
        await settings.getByRole("button", { name: /^Invite someone/ }).click();
        const invite = page.getByTestId("people-invite");
        await invite.getByLabel("Their name").fill("Mia");
        await invite.getByRole("button", { name: "Make a code" }).click();
        const sheet = page.getByTestId("people-code");
        await expect(sheet).toContainText("This code has expired.");
        await shot(page, "expired");
        const again = { codeId: "code-again", host: "studio.tailnet.example" };
        await says(page, { personCode: code("mia", again as Partial<PersonCode>) });
        await sheet.getByRole("button", { name: "Make a new code" }).click();
        await expect(sheet.getByTestId("people-code-line")).toContainText(
          "It leads to studio.tailnet.example",
        );
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        const mia = { ...SAM, id: "mia", name: "Mia", devices: [{ id: "d9", name: "Mia's iPad" }] };
        await says(page, { listPeople: listed([OWNER, SAM, mia]) });
        await expect(settings.getByText("Mia joined as a Member, on Mia's iPad.")).toBeVisible();
        await shot(page, "told");
        await settings.getByRole("button", { name: "OK", exact: true }).click();
        await expect(settings.locator("#b-section-title")).toBeFocused();
      });

      test("#5752: a code stopped by a key that can't be read keeps the keyboard on Try again, which says that it tried", async ({
        page,
      }) => {
        const settings = await open(page, theme, {
          listPeople: listed([OWNER, SAM]),
          personCode: { kind: "no-key", why: "unreadable" },
        });
        await settings.getByRole("button", { name: "Add a device for Sam" }).click();
        const sheet = page.getByTestId("people-code");
        const again = sheet.getByRole("button", { name: "Try again" });
        await expect(sheet.getByRole("alert")).toHaveText(/^Clawtrate can't read the key/);
        await again.click();
        await expect(sheet.getByRole("alert")).toHaveText(/^Tried again, with the same result\./);
        await expect(again).toBeFocused();
        await shot(page, "key-unreadable");
        await says(page, { personCode: code("sam") });
        await again.click();
        await expect(sheet.getByRole("button", { name: "Copy code" })).toBeFocused();
      });

      test("#3617: Change role asks once more before an Owner is made, and Remove asks first", async ({
        page,
      }) => {
        const settings = await open(page, theme, {
          listPeople: listed(PEOPLE),
          removePerson: { kind: "failed" },
        });
        const more = settings.getByRole("button", { name: "More for Kit" });
        await more.click();
        const menu = page.getByRole("menu", { name: "More for Kit" });
        await expect(menu.getByRole("menuitem")).toHaveText(["Change role", "Remove"]);
        await shot(page, "menu");
        await menu.getByRole("menuitem", { name: "Change role" }).click();
        const role = page.getByTestId("people-role");
        await role.getByRole("radio", { name: "Member" }).check();
        await expect(role).toContainText("stops at once.");
        await shot(page, "role");
        await role.getByRole("radio", { name: "Owner" }).check();
        await role.getByRole("button", { name: "Change role" }).click();
        const ask = page.getByTestId("people-owner");
        await expect(ask.getByRole("button", { name: "Cancel" })).toBeFocused();
        await shot(page, "owner");
        await page.keyboard.press("Escape");
        await expect(ask).toHaveCount(0);
        await expect(role).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(more).toBeFocused();
        await more.click();
        await menu.getByRole("menuitem", { name: "Remove" }).click();
        const remove = page.getByTestId("people-remove");
        await expect(remove.getByRole("button", { name: "Cancel" })).toBeFocused();
        await shot(page, "remove");
        await remove.getByRole("button", { name: "Remove" }).click();
        await expect(remove.getByRole("alert")).toContainText("Couldn't remove Kit.");
        await remove.getByRole("button", { name: "Cancel" }).click();
        await expect(more).toBeFocused();
        // Once they have gone their row goes, and the keyboard is on the page's heading.
        await says(page, { removePerson: { kind: "done" } });
        await more.click();
        await menu.getByRole("menuitem", { name: "Remove" }).click();
        await page.evaluate(
          (left) => Object.assign((window as unknown as Scene).engineSays!, { listPeople: left }),
          listed(PEOPLE.filter(({ id }) => id !== "kit")),
        );
        await remove.getByRole("button", { name: "Remove" }).click();
        await expect(remove).toHaveCount(0);
        await expect(more).toHaveCount(0);
        await expect(settings.locator("#b-section-title")).toBeFocused();
      });

      test("#5578: a held Enter or Space makes nobody an Owner, and new presses do", async ({
        page,
      }) => {
        const settings = await open(page, theme, { listPeople: listed(PEOPLE) });
        await page.evaluate(() => {
          const scene = window as unknown as Scene & { roles: unknown[] };
          scene.roles = [];
          const { invoke } = scene.clawtrateFixture;
          scene.clawtrateFixture.invoke = (command) => {
            if (command.type === "setPersonRole") scene.roles.push(command);
            return invoke(command);
          };
        });
        const roles = () =>
          page.evaluate(() => (window as unknown as { roles: { role: string }[] }).roles);
        await settings.getByRole("button", { name: "More for Kit" }).click();
        await page.getByRole("menuitem", { name: "Change role" }).click();
        const role = page.getByTestId("people-role");
        const ask = page.getByTestId("people-owner");
        // Enter on a choice sends the form it is in, as Enter on its button does.
        await role.getByRole("radio", { name: "Owner" }).check();
        await repeatsAlone(page, "Enter");
        await settle(page);
        await expect(ask).toHaveCount(0);
        await page.keyboard.press("Enter");
        const yes = ask.getByRole("button").last();
        await yes.focus();
        for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
        await settle(page);
        expect(await roles()).toEqual([]);
        await page.keyboard.press("Enter");
        await expect.poll(roles).toMatchObject([{ role: "owner" }]);
      });

      test("#3617: while the engine is away the last list stays with nothing to press, and a list that couldn't be read says so", async ({
        page,
      }) => {
        const settings = await open(page, theme, { listPeople: { kind: "failed" } });
        await expect(settings).toContainText("Clawtrate couldn't read who uses your bots.");
        await shot(page, "failed");
        await says(page, { listPeople: listed([OWNER, SAM]) });
        await expect(settings.getByRole("button", { name: "Add a device for Sam" })).toBeEnabled();
        await settings.getByRole("button", { name: "Add a device for Sam" }).focus();
        await page.evaluate(() =>
          (window as unknown as Scene).clawtrateFixture.setState((state) => ({
            ...state,
            connection: { ...state.connection, status: "reconnecting" },
          })),
        );
        await expect(settings.getByRole("button", { name: "Add a device for Sam" })).toBeDisabled();
        await expect(settings.getByRole("button", { name: "Add a device for Sam" })).toBeFocused();
        await expect(settings.getByRole("button", { name: "More for Sam" })).toBeDisabled();
        await expect(settings.getByRole("button", { name: /^Invite someone/ })).toBeDisabled();
        await shot(page, "away");
      });
    });
