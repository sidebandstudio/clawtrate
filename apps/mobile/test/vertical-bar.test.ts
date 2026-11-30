import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { barBack, barTaskInfo, barTasks } from "../src/presentation/vertical-bar.ts";

it("F-622: the native items carry their test IDs, placement, task count and actions", () => {
  const back = vi.fn();
  const tasks = vi.fn();
  const leading = barBack("Back to bots", back);
  const pinned = barTasks(3, "Pip's tasks, 3", tasks);

  expect(leading).toMatchObject({
    id: "back",
    symbol: "chevron.backward",
    title: "Back to bots",
    group: "leading",
    enabled: true,
  });
  expect(pinned).toMatchObject({
    id: "conversation-tasks",
    symbol: "list.bullet",
    title: "Tasks",
    label: "Pip's tasks, 3",
    group: "pinned",
    badge: 3,
    enabled: true,
  });
  leading.press();
  pinned.press();
  expect(back).toHaveBeenCalledOnce();
  expect(tasks).toHaveBeenCalledOnce();
});

it("F-622: Task info carries the redacted bot name and the title pill's hint", () => {
  const secrets = createSecrets();
  secrets.learn("connection", JSON.stringify({ token: "fixture-secret" }));
  const press = vi.fn();
  const action = barTaskInfo("Bot fixture-secret", secrets.redact, press);

  expect(action).toMatchObject({
    id: "title-pill",
    title: "Task info",
    label: `Bot ${REDACTED}`,
    hint: "Opens task info",
  });
  action.press();
  expect(press).toHaveBeenCalledOnce();
});

it.skipIf(process.platform !== "darwin")(
  "F-622: the native host installs only after UIKit confirms a hinge",
  () => {
    const policy = readFileSync(
      new URL("../modules/clawtrate-layout/ios/VerticalBarInstallation.swift", import.meta.url),
      "utf8",
    );
    const scratch = tempDir("vertical-bar-swift-");
    const decisions = execFileSync("xcrun", ["swift", "-"], {
      env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
      input: `${policy}
print(VerticalBarInstallation.shouldInstall(hingeConfirmed: false, installed: false))
print(VerticalBarInstallation.shouldInstall(hingeConfirmed: true, installed: false))
print(VerticalBarInstallation.shouldInstall(hingeConfirmed: true, installed: true))
`,
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(decisions.trim().split(/\r?\n/)).toEqual(["false", "true", "false"]);
  },
  35_000,
);
