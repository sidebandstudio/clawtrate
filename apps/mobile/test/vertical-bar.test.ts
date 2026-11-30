import { expect, it, vi } from "vitest";
import { barBack, barTasks } from "../src/presentation/vertical-bar.ts";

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
