import { initialState, offersDeviceCode, type ClawtrateState } from "@clawtrate/core";
import { expect, it, vi } from "vitest";
import { deviceMenuRequest, deviceMenus } from "../src/main/device-menu.ts";

const local: ClawtrateState = {
  ...initialState,
  hasTeam: false,
  connection: {
    ...initialState.connection,
    engine: true,
    gatewayId: "here",
    status: "connected",
    scopes: ["read", "operate", "manage", "owner"],
    lan: { on: true, listening: true },
  },
};

it("#8669: the menu bar, Dock and Windows tray open the same action, leaving Mac activity and Quit in place", () => {
  const choice = { origin: "here", click: vi.fn() };
  const usual = [
    { label: "Open", click: vi.fn() },
    { label: "Quit", click: vi.fn() },
  ];
  const mac = deviceMenus("darwin", choice, usual);
  const pc = deviceMenus("win32", choice, []);
  const label = "Connect a device…";
  expect(mac.tray.map((line) => line.label)).toEqual(["Open", label, "Quit"]);
  expect(mac.dock.map((line) => line.label)).toEqual([label]);
  expect(pc.tray.map((line) => line.label)).toEqual([label]);
  expect(pc.dock).toEqual([]);
  for (const line of [mac.tray[1]!, mac.dock[0]!, pc.tray[0]!]) {
    line.click();
  }
  expect(choice.click).toHaveBeenCalledTimes(3);
  expect(deviceMenus("darwin", null, usual)).toEqual({ dock: [], tray: usual });
  expect(deviceMenus("win32", null, [])).toEqual({ dock: [], tray: [] });
  expect(deviceMenus("linux", choice, [])).toEqual({ dock: [], tray: [] });
});

it("#8669: only a local owner with sharing gets Connect a device, never a team or a computer working for another", () => {
  const { lan: _lan, ...connection } = local.connection;
  expect(offersDeviceCode(local)).toBe(true);
  expect(offersDeviceCode({ ...local, connection })).toBe(false);
  expect(
    offersDeviceCode({
      ...local,
      connection: { ...connection, tunnel: { available: true, on: true } },
    }),
  ).toBe(true);
  expect(offersDeviceCode({ ...local, hasTeam: true })).toBe(false);
  // Not known yet: nothing is offered.
  const { hasTeam: _team, ...unread } = local;
  expect(offersDeviceCode(unread)).toBe(false);
  expect(offersDeviceCode({ ...local, engineWork: { joined: true } })).toBe(false);
  expect(offersDeviceCode({ ...local, engineCopied: { state: "asking" } })).toBe(false);
  for (const changed of [
    { onlyReads: true },
    { cantRunComputer: true },
    { ownersAlone: true },
    { status: "disconnected" },
    { gatewayId: null },
    { scopes: ["manage"] },
    { otherComputer: { name: "studio", host: "studio", here: "this Mac", current: true } },
  ] satisfies Partial<ClawtrateState["connection"]>[]) {
    expect(offersDeviceCode({ ...local, connection: { ...local.connection, ...changed } })).toBe(
      false,
    );
  }
});

it("#8669: two presses before the window loads open it once and leave one request for its first listener", () => {
  let window = false;
  const open = vi.fn(() => {
    window = true;
  });
  const signal = vi.fn();
  const menu = deviceMenuRequest(() => "here", open, signal);
  const choice = menu.choice()!;
  expect(window).toBe(false);
  choice.click();
  menu.choice()!.click();
  expect(window).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
  expect(signal).toHaveBeenCalledTimes(1);
  expect(menu.take()).toBe("here");
  expect(menu.take()).toBeNull();
  choice.click();
  expect(menu.take()).toBe("here");
});

it("#8669: losing sharing or changing connections cancels a pending press and a menu still open cannot redirect it", () => {
  let origin: string | null = "here";
  const open = vi.fn();
  const menu = deviceMenuRequest(
    () => origin,
    open,
    () => {},
  );
  const choice = menu.choice()!;
  choice.click();
  origin = null;
  expect(menu.choice()).toBeNull();
  origin = "here";
  expect(menu.take()).toBeNull();
  choice.click();
  origin = "new";
  expect(menu.take()).toBeNull();
  choice.click();
  expect(open).toHaveBeenCalledTimes(2);
  expect(menu.take()).toBeNull();
});
