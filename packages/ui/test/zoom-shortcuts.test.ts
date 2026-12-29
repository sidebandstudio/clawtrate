// The list of shortcuts names the keys that zoom as the app's own menu has them.
import { expect, it } from "vitest";
import { applicationMenu } from "../../../apps/desktop/src/main/application-menu.ts";
import { SHORTCUTS, ZOOM_SHORTCUTS } from "../src/Shortcuts.tsx";

it("#6766: the shortcuts for zooming in, zooming out and the actual size are the Mac menu's", () => {
  const view = applicationMenu(
    "darwin",
    true,
    () => {},
    () => {},
  ).find((menu) => menu.role === "viewMenu")!.submenu as { role?: string; accelerator?: string }[];
  const key = (role: string) =>
    view.find((item) => item.role === role)!.accelerator!.replace("CmdOrCtrl+", "⌘");
  expect(ZOOM_SHORTCUTS).toEqual([
    [key("zoomIn"), "Zoom in, for larger text"],
    [key("zoomOut"), "Zoom out, for smaller text"],
    [key("resetZoom"), "Actual size"],
  ]);
  expect(SHORTCUTS).toEqual(expect.arrayContaining(ZOOM_SHORTCUTS));
});
