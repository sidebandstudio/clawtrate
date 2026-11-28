// F-616 (#913): the gateway restarts with the app connected. OpenClaw announces the restart before
// it closes the connection, and the app says "Restarting OpenClaw…" in the strip and the footer
// from then until it is back, with nothing else in between ("Reconnecting", "Offline" or no strip
// at all); then nothing is left on screen.
import { expect, test, type Page } from "@playwright/test";
import { openInstance } from "../tools/dev-gateway/src/cli.ts";
import { parseJsonOutput } from "../tools/dev-gateway/src/env.ts";
import { devGateway } from "./global-setup.ts";

/** This run's own development gateway instance, created by global setup. */
const INSTANCE = process.env.CLAWTRATE_DEV_INSTANCE!;

/** A gateway method, called with the instance's own operator credentials. */
async function gatewayCall<T>(method: string, params: unknown): Promise<T> {
  const result = await openInstance(INSTANCE).runner.run([
    ...["gateway", "call", method, "--params", JSON.stringify(params), "--json"],
  ]);
  if (result.status !== 0) throw new Error(`${method} failed:\n${result.stdout}${result.stderr}`);
  return parseJsonOutput<T>(result.stdout);
}

/** The shared preview host, paired. */
async function openShell(page: Page) {
  await page.goto(process.env.CLAWTRATE_E2E_URL!);
  const connect = page.getByRole("button", { name: "Use the development gateway" });
  const bots = page.getByTestId("bot");
  await expect
    .poll(async () => (await connect.isVisible()) || (await bots.count()) >= 4, { timeout: 30_000 })
    .toBe(true);
  if (await connect.isVisible()) {
    await connect.click();
    await expect(page.getByRole("heading", { name: "Approve this device" })).toBeVisible({
      timeout: 20_000,
    });
    await expect
      .poll(() => devGateway(INSTANCE, "approve"), { timeout: 30_000, intervals: [1000] })
      .toMatch(/^Approved /m);
  }
  await expect(bots).toHaveCount(4, { timeout: 30_000 });
}

const RESTARTING = "Restarting OpenClaw…";

test("F-616: a restart of the gateway says Restarting OpenClaw… until the app is back, and nothing else in between", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await openShell(page);
  // Every state of the window from here on, in order: whether the connection reads as lost, and
  // what the strip and the footer say (null when there is no strip).
  await page.evaluate(() => {
    type Sample = { lost: boolean; strip: string | null; footer: string | null };
    const samples: Sample[] = [];
    (window as unknown as { samples: Sample[] }).samples = samples;
    const look = () => {
      const sample: Sample = {
        lost: document.querySelector(".app")?.getAttribute("data-connection") === "lost",
        strip: document.querySelector('[data-testid="status-strip"] strong')?.textContent ?? null,
        footer: document.querySelector(".gateway-pill-text span")?.textContent ?? null,
      };
      const last = samples.at(-1);
      if (
        !last ||
        last.lost !== sample.lost ||
        last.strip !== sample.strip ||
        last.footer !== sample.footer
      )
        samples.push(sample);
    };
    look();
    new MutationObserver(look).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });
  type Sample = { lost: boolean; strip: string | null; footer: string | null };
  const seen = () => page.evaluate(() => (window as unknown as { samples: Sample[] }).samples);

  // The gateway restarts in its own process, as a setting that needs it or an update makes it.
  await gatewayCall("gateway.restart.request", { reason: "clawtrate-e2e", skipDeferral: true });
  const strip = page.getByTestId("status-strip");
  await expect(strip).toContainText(RESTARTING, { timeout: 30_000 });

  // A slow watcher close can take over 100 seconds after the restart notice.
  const app = page.locator(".app");
  await expect(app).toHaveAttribute("data-connection", "lost", { timeout: 120_000 });
  await expect(app).not.toHaveAttribute("data-connection", "lost", { timeout: 180_000 });
  await expect(strip).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("bot")).toHaveCount(4);

  const samples = await seen();
  const trace = samples.map((s) => `${s.lost ? "lost" : "up"}/${s.strip}/${s.footer}`).join(" | ");
  const first = samples.findIndex((s) => s.strip === RESTARTING);
  const lostAt = samples.findIndex((s) => s.lost);
  const backAt = samples.findIndex((s, i) => i > lostAt && !s.lost);
  expect(first, trace).toBeGreaterThan(0);
  // Said no later than the connection reads as lost, and nothing lost came before it.
  expect(lostAt, trace).toBeGreaterThanOrEqual(first);
  expect(backAt, trace).toBeGreaterThan(lostAt);
  // From the announcement until the app is back, the strip and the footer say the restart, and
  // only that: never another state, and never no strip.
  for (const sample of samples.slice(first, backAt)) {
    expect(sample.strip, trace).toBe(RESTARTING);
    expect(sample.footer, trace).toBe(RESTARTING);
  }
  // Nowhere, before or after, the words of a lost connection.
  for (const sample of samples)
    for (const words of [sample.strip, sample.footer])
      expect(words ?? "", trace).not.toMatch(/Reconnecting|Offline|Can't reach/);
});
