import { expect, it } from "vitest";
import { settingIn, settingRefusal } from "../src/setting-refusal.ts";
import { settingLink } from "../src/tools/setting-link.ts";

it("#8570: the page in a refusal comes from the decision alone and never carries a value", () => {
  const target = { place: "paired-devices" } as const;
  const { refusedDetail } = settingRefusal("Only the owner can do this.", target);
  expect(settingIn(refusedDetail)).toEqual(target);
  expect(settingLink("one", "bot", target)).toBe(
    "End your reply with [Open Paired devices](clawtrate-setting:place/paired-devices/one)",
  );
  for (const setting of [
    { ...target, code: "123456" },
    { ...target, app: "elsewhere" },
    { place: "agent", id: "other" },
    { place: "computer", id: "two" },
    { place: "subscription", id: "a/b" },
  ])
    expect(settingIn({ setting })).toBeUndefined();
});
