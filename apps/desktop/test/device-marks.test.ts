// Each other device marked as the owner's own, said once (`host/device-marks.ts`), on stand-in clients.
import type { DeviceMarked, EngineClient } from "@clawtrate/engine-client";
import { expect, it } from "vitest";
import { deviceMarks } from "../src/host/device-marks.ts";

function engine(gatewayId: string) {
  const listeners = new Set<(marked: DeviceMarked) => void>();
  const client = {
    state: { connection: { gatewayId } },
    onDeviceMarked(listener: (marked: DeviceMarked) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as EngineClient;
  const tell = (deviceId: string, name: string, missed = false) => {
    for (const listener of listeners) listener({ deviceId, name, app: true, missed });
  };
  return { client, tell, heard: () => listeners.size };
}

it("#4146: each is said once, in turn, by the computer it was marked on", () => {
  let changes = 0;
  const marks = deviceMarks(() => changes++);
  const [studio, attic] = [engine("engine-1"), engine("engine-2")];
  const both = new Map([
    ["home-1", studio.client],
    ["home-2", attic.client],
  ]);
  marks.follow(both);
  marks.follow(both);
  expect([studio.heard(), attic.heard()]).toEqual([1, 1]);
  expect(marks.next()).toBeNull();
  studio.tell("laptop", "Laptop");
  attic.tell("laptop", "Other laptop");
  expect(changes).toBe(2);
  const first = marks.next()!;
  expect(first).toMatchObject({ homeId: "home-1", name: "Laptop", app: true });
  marks.said("another");
  expect(marks.next()).toBe(first);
  marks.said(first.id);
  expect(marks.next()).toMatchObject({ homeId: "home-2", name: "Other laptop" });
  marks.said(marks.next()!.id);
  expect(marks.next()).toBeNull();
  // Told again after a reconnect: said before. One marked anew is news.
  studio.tell("laptop", "Laptop", true);
  expect(marks.next()).toBeNull();
  studio.tell("laptop", "Laptop");
  expect(marks.next()).toMatchObject({ name: "Laptop" });
  // One from while this device was away, not said yet.
  marks.said(marks.next()!.id);
  studio.tell("tablet", "Tablet", true);
  expect(marks.next()).toMatchObject({ name: "Tablet" });
});

it("#4146: a computer no longer followed is heard no more, nor any after the stop", () => {
  const marks = deviceMarks(() => {});
  const [was, is] = [engine("engine-1"), engine("engine-1")];
  marks.follow(new Map([["home-1", was.client]]));
  marks.follow(new Map([["home-1", is.client]]));
  expect([was.heard(), is.heard()]).toEqual([0, 1]);
  marks.stop();
  expect(is.heard()).toBe(0);
});
