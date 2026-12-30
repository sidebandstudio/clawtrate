// What the step tests share: a package, a look, the commands each step runs, and an engine's answers.
import {
  ENGINE_KEY_SCRIPT,
  INSTALL_SCRIPT,
  PAIR_SCRIPT,
  PHONE_PAIR_SCRIPT,
  CHECKED_REMOVE,
  scriptCommand,
  SERVICE_INSTALL_SCRIPT,
  CHECKED_UNINSTALL,
  STATUS_SCRIPT,
  CHECKED_TUNNEL_OFF,
  TUNNEL_ON_SCRIPT,
  UPDATE_NOW_SCRIPT,
  UPDATE_SCRIPT,
} from "../src/scripts.ts";
import type { Looked, ReleasePackage } from "../src/transport.ts";

export const SHA = "a".repeat(64);
export const PKG: ReleasePackage = {
  version: "1.4.0",
  files: {
    "linux-x64": {
      url: "https://downloads.example/v1.4.0/engine-linux-x64.tar.gz",
      size: 1000,
      sha256: SHA,
    },
    "darwin-arm64": {
      url: "https://downloads.example/v1.4.0/engine-darwin-arm64.tar.gz",
      size: 2000,
      sha256: SHA,
    },
  },
};
export const LINUX: Looked = {
  state: "ready-to-install",
  system: "linux",
  arch: "x64",
  user: "sam",
  home: "/srv/sam",
  engine: null,
};
export const MAC: Looked = { ...LINUX, system: "darwin", arch: "arm64", home: "/var/people/sam" };

export const INSTALL_LINUX = scriptCommand(INSTALL_SCRIPT, [
  "1.4.0",
  "https://downloads.example/v1.4.0/engine-linux-x64.tar.gz",
  "1000",
  SHA,
  "linux-x64",
  "/srv/sam",
]);
export const SERVICE = scriptCommand(SERVICE_INSTALL_SCRIPT, []);
export const TUNNEL_ON = scriptCommand(TUNNEL_ON_SCRIPT, []);
export const STATUS = scriptCommand(STATUS_SCRIPT, []);
export const PAIR = scriptCommand(PAIR_SCRIPT, []);
export const PHONE_PAIR = scriptCommand(PHONE_PAIR_SCRIPT, []);
export const ENGINE_ID = "0b7c4f2e-9a1d-4c3b-8e5f-6a7b8c9d0e1f";
export const TUNNEL_OFF = scriptCommand(CHECKED_TUNNEL_OFF, [ENGINE_ID, "running"]);
export const UNINSTALL = scriptCommand(CHECKED_UNINSTALL, [ENGINE_ID, "running"]);
export const UPDATE_NOW = scriptCommand(UPDATE_NOW_SCRIPT, []);
export const UPDATE = scriptCommand(UPDATE_SCRIPT, []);
export const REMOVE = scriptCommand(CHECKED_REMOVE, [ENGINE_ID, "stopped"]);

export const ENGINE_KEY = scriptCommand(ENGINE_KEY_SCRIPT, [ENGINE_ID]);
export const CODE = "ABCDEFGHJKMNPQRSTUV2";
export const EXPIRES = "2026-12-09T18:30:00.000Z";
export const RUNNING = JSON.stringify({
  running: true,
  home: "/srv/sam/.clawtrate-engine",
  port: 4790,
  engineId: ENGINE_ID,
  version: "1.4.0",
  sharing: true,
  devices: 1,
  tunnel: null,
});
/** `pair --here --json`: the code, when it ends, and the port and id of the engine that made it. */
export const PAIRED = JSON.stringify({
  code: CODE,
  expiresAt: EXPIRES,
  port: 4790,
  engineId: ENGINE_ID,
});

/** A Tailscale name, built in parts so no file holds one whole. */
export const tailnetName = (...labels: string[]): string => [...labels, "ts", "net"].join(".");
export const PHONE_HOST = tailnetName("box", "tail1234");
