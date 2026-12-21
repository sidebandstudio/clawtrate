// A desktop window's starts of bringing bots over whose answer never came belong to the document
// it shows (`windowRecovery`, made with each window's session in main/index.ts): a reload keeps the
// window's contents, and with them its id, but releases the session.
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { windowRecovery } from "../src/host/window-recovery.ts";

const START = `import-start:${"3".repeat(32)}`;

describe("F-782: a window's starts whose answer never came", () => {
  it("are refused to the reloaded page, the same contents and id, with any start still on its way", () => {
    const contents = new EventEmitter();
    const kept = windowRecovery(contents, () => {});
    const ref = kept.install(kept.attempt("engine-a", 1), START)!;
    const onItsWay = kept.attempt("engine-a", 1);
    // A reload commits a new document in the same contents.
    contents.emit("did-navigate");
    expect(kept.held(ref)).toBeUndefined();
    expect(kept.install(onItsWay, START)).toBeNull();
    // The new document's own are kept.
    const next = windowRecovery(contents, () => {});
    const fresh = next.install(next.attempt("engine-a", 1), START)!;
    expect(next.held(fresh)?.startId).toBe(START);
  });

  it("are kept through a navigation within the document", () => {
    const contents = new EventEmitter();
    const kept = windowRecovery(contents, () => {});
    const ref = kept.install(kept.attempt("engine-a", 1), START)!;
    contents.emit("did-navigate-in-page");
    expect(kept.held(ref)?.startId).toBe(START);
  });

  it("go with the window, and no longer follow its contents", () => {
    const contents = new EventEmitter();
    const kept = windowRecovery(contents, () => {});
    const ref = kept.install(kept.attempt("engine-a", 1), START)!;
    contents.emit("destroyed");
    expect(kept.held(ref)).toBeUndefined();
    expect(contents.listenerCount("did-navigate")).toBe(0);
  });
});

for (const event of ["render-process-gone", "did-navigate", "destroyed"]) {
  it(`#3535: ${event} releases the document's call and its notification suppression once`, () => {
    const contents = new EventEmitter();
    let released = 0;
    windowRecovery(contents, () => {
      released += 1;
    });
    contents.emit("did-navigate-in-page");
    expect(released).toBe(0);
    contents.emit(event);
    expect(released).toBe(1);
    contents.emit("destroyed");
    expect(released).toBe(1);
  });
}
