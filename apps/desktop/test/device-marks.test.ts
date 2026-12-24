// Each other device marked as the owner's own, and each that joined as this person, said once
// (`host/device-marks.ts`), on stand-in clients.
import type { DeviceJoined, DeviceMarked, EngineClient } from "@clawtrate/engine-client";
import { expect, it } from "vitest";
import { deviceJoins, deviceMarks } from "../src/host/device-marks.ts";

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

it("#3617: each device that joined as this person is said once, and is known a while after for its Remove", () => {
  let tell: (joined: DeviceJoined) => void = () => {};
  const client = {
    state: { connection: { gatewayId: "engine-1" } },
    onDeviceJoined: (listener: typeof tell) => ((tell = listener), () => {}),
  } as unknown as EngineClient;
  const joins = deviceJoins(() => {});
  joins.follow(new Map([["home-1", client]]));
  const by = { name: "Noor" };
  tell({ deviceId: "phone", name: "Phone", by, missed: false });
  const phone = joins.next()!;
  expect(phone).toMatchObject({ client, gatewayId: "engine-1", deviceId: "phone", by });
  expect(joins.find(phone.id)).toBe(phone);
  joins.said(phone.id);
  expect(joins.next()).toBeNull();
  tell({ deviceId: "phone", name: "Phone", by, missed: true });
  expect(joins.next()).toBeNull();
  // More than wait at once come meanwhile: the one that was said is still known.
  for (let at = 0; at < 20; at++) tell({ deviceId: `d${at}`, name: "Tablet", by, missed: false });
  expect(joins.next()).toMatchObject({ deviceId: "d12" });
  expect(joins.find(phone.id)).toBe(phone);
  while (joins.next() !== null) joins.said(joins.next()!.id);
  expect(joins.find(phone.id)).toBeNull();
  expect(joins.find("another")).toBeNull();
});

it("#3617: one that is gone from its engine is said no more, and the ones after it still are", () => {
  const engineOf = (gatewayId: string) => {
    let tell: (joined: DeviceJoined) => void = () => {};
    let others: (deviceIds: ReadonlySet<string>) => void = () => {};
    const client = {
      state: { connection: { gatewayId } },
      onDeviceJoined: (listener: typeof tell, here: typeof others) => (
        ([tell, others] = [listener, here]),
        () => {}
      ),
    } as unknown as EngineClient;
    const joined = (deviceId: string) =>
      tell({ deviceId, name: deviceId, by: { name: "Noor" }, missed: false });
    return { client, joined, here: (...ids: string[]) => others(new Set(ids)) };
  };
  const [studio, attic] = [engineOf("engine-1"), engineOf("engine-2")];
  let changes = 0;
  const joins = deviceJoins(() => changes++);
  joins.follow(
    new Map([
      ["home-1", studio.client],
      ["home-2", attic.client],
    ]),
  );
  studio.joined("phone");
  attic.joined("laptop");
  studio.joined("tablet");
  studio.here("phone", "tablet", "watch");
  expect([joins.next()?.deviceId, changes]).toEqual(["phone", 3]);
  studio.here("tablet");
  expect([joins.next()?.deviceId, changes]).toEqual(["laptop", 4]);
  joins.said(joins.next()!.id);
  expect(joins.next()?.deviceId).toBe("tablet");
  studio.here();
  expect(joins.next()).toBeNull();
});
