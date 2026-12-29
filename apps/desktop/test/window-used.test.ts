import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { expect, it } from "vitest";
import { followUse } from "../src/main/window-used.ts";

it("#7103: a press, a touch or a key counts as using the window; the pointer passing over it or a held modifier doesn't", () => {
  const contents = new EventEmitter();
  let used = 0;
  followUse(contents as unknown as WebContents, () => (used += 1));
  contents.emit("before-mouse-event", {}, { type: "mouseMove" });
  contents.emit("input-event", {}, { type: "mouseMove" });
  contents.emit("before-input-event", {}, { type: "keyDown", key: "Meta" });
  contents.emit("before-input-event", {}, { type: "keyUp", key: "a" });
  expect(used).toBe(0);
  contents.emit("before-mouse-event", {}, { type: "mouseDown" });
  contents.emit("input-event", {}, { type: "touchStart" });
  contents.emit("before-input-event", {}, { type: "keyDown", key: "a" });
  expect(used).toBe(3);
});
