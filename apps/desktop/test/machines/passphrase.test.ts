// An added computer, over a made-up transport. A Mac and Windows ask what happened to the key.
import { expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { lasting } from "../../src/host/machines.ts";
import { machineTransport } from "../../src/main/machines/transport.ts";
import { added } from "./stream-pc.ts";

it("#6053: other SSH failures keep their own advice without a passphrase", () => {
  const unknown = { state: "sign-in-failed", why: "unknown" };
  const unread = { state: "host-unknown", why: "unread" };
  const missing = { state: "ssh-failed", why: "no-ssh" };
  expect(lasting(unknown)).toEqual({ why: "sign-in-failed" });
  expect(lasting(unread)).toEqual({ why: "host-unknown" });
  expect(lasting(missing)).toBeNull();
});

it.each(["win32", "darwin", "linux"] as const)(
  "#6053: after a drop on %s, only a known passphrase failure on a Mac or Windows reaches the window and the computer's own page",
  async (platform) => {
    const windows = platform === "win32";
    const asks = platform !== "linux";
    const { fake, runtime, shows, connected } = await added({ streams: windows });
    const id = runtime.client.state.botHomeId!;
    const home = () => runtime.client.state.botHomes!.find((each) => each.id === id)!;
    const stopped = () => shows((state) => state.connection.wait?.gaveUp);
    const denied = "Permission denied (publickey).";
    let detail =
      "debug1: Server accepts key: example\ndebug1: No more authentication methods to try.";
    // Check which systems ask, but supply only the stand-in's answer.
    if (machineTransport({ platform, home: tempDir("empty-"), env: {} }).triedKeys)
      fake.transport.triedKeys = async () => ({
        code: 255,
        stdout: "",
        stderr: detail + "\n" + denied,
        timedOut: false,
        cut: false,
      });
    fake.say.down = denied;
    await fake.drop();
    expect(await stopped()).toEqual({
      why: "sign-in-failed",
      ...(asks && { passphrase: true }),
    });
    expect(home().passphrase).toBe(asks ? true : undefined);

    // Still offline, but the next try can't tell why. The previous advice must go away.
    detail = "";
    await runtime.retryBotHome(id);
    expect(await stopped()).toEqual({ why: "sign-in-failed" });
    expect(home().passphrase).toBeUndefined();
    fake.say.down = false;
    await runtime.retryBotHome(id);
    await connected();
    expect(home().passphrase).toBeUndefined();
  },
);
