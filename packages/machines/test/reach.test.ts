import { describe, expect, it } from "vitest";
import { reach, readResolved, SSH_PHRASES, TRUE_COMMAND } from "../src/reach.ts";
import type { Answer } from "../src/transport.ts";
import { fakeTransport, type Table } from "./fake.ts";

const RESOLVED = "user sam\nhostname studio.example.com\nport 22\nbatchmode no\n";
const ALL_GOOD: Table = {
  resolve: { stdout: RESOLVED },
  known: { code: 0 },
  run: { [TRUE_COMMAND]: { code: 0 } },
};

const withRun = (run: Partial<Answer>): Table => ({ ...ALL_GOOD, run: { [TRUE_COMMAND]: run } });
const methods = (transport: ReturnType<typeof fakeTransport>) =>
  transport.calls.map((call) => call.method);

describe("reach", () => {
  it("reaches a box the settings know, as their user", async () => {
    const transport = fakeTransport(ALL_GOOD);
    expect(await reach(transport, "studio")).toEqual({
      state: "reached",
      user: "sam",
      hostName: "studio.example.com",
      port: 22,
    });
    expect(methods(transport)).toEqual(["resolve", "known", "run"]);
    expect(transport.calls[0]?.args[0]).toBe("studio");
    expect(transport.calls[1]?.args.slice(0, 2)).toEqual(["studio.example.com", 22]);
    expect(transport.calls[2]?.args.slice(0, 2)).toEqual(["studio", "true"]);
  });

  it("looks the host up by its port, or by its key alias alone", async () => {
    const other = fakeTransport({
      ...ALL_GOOD,
      resolve: { stdout: "user sam\nhostname box\nport 2222\n" },
    });
    expect(await reach(other, "box")).toMatchObject({ state: "reached", port: 2222 });
    expect(other.calls[1]?.args.slice(0, 2)).toEqual(["box", 2222]);
    const alias = fakeTransport({
      ...ALL_GOOD,
      resolve: { stdout: "user sam\nhostname box\nport 2222\nhostkeyalias lab-key\n" },
    });
    await reach(alias, "box");
    expect(alias.calls[1]?.args.slice(0, 2)).toEqual(["lab-key", 22]);
  });

  it("runs nothing for a bad name", async () => {
    for (const name of [
      "",
      "-oProxyCommand=touch",
      "box;reboot",
      "a b",
      "box\n",
      "$(x)",
      "root@",
      "x".repeat(300),
    ]) {
      const transport = fakeTransport(ALL_GOOD);
      expect(await reach(transport, name), name).toEqual({ state: "bad-name" });
      expect(transport.calls).toEqual([]);
    }
  });

  it("refuses a root user before anything is looked up or dialled", async () => {
    const transport = fakeTransport({
      ...ALL_GOOD,
      resolve: { stdout: "user root\nhostname box\nport 22\n" },
    });
    expect(await reach(transport, "box")).toEqual({ state: "root" });
    expect(methods(transport)).toEqual(["resolve"]);
  });

  it("gives the line to run once for an unknown host, before dialling", async () => {
    const transport = fakeTransport({ ...ALL_GOOD, known: { code: 1 } });
    expect(await reach(transport, "sam@studio")).toEqual({
      state: "host-unknown",
      runOnce: "ssh sam@studio",
    });
    expect(methods(transport)).toEqual(["resolve", "known"]);
  });

  it("fails on settings it cannot read", async () => {
    for (const resolve of [
      { code: 255, stderr: "Bad configuration option" },
      { stdout: "user sam\nport 22\n" },
      { stdout: "user sam\nhostname box\nport 0\n" },
      { stdout: "user a;b\nhostname box\nport 22\n" },
      { stdout: "user sam\nhostname $(x)\nport 22\n" },
      { stdout: RESOLVED, cut: true, code: null },
      { stdout: RESOLVED, timedOut: true, code: null },
    ]) {
      const transport = fakeTransport({ ...ALL_GOOD, resolve });
      expect(await reach(transport, "box"), JSON.stringify(resolve)).toEqual({
        state: "ssh-failed",
      });
      expect(methods(transport)).toEqual(["resolve"]);
    }
    for (const known of [{ code: 2 }, { code: null, timedOut: true }]) {
      expect(await reach(fakeTransport({ ...ALL_GOOD, known }), "box")).toEqual({
        state: "ssh-failed",
      });
    }
  });

  it("tells each of ssh's listed phrases apart", async () => {
    for (const { phrase, state } of SSH_PHRASES) {
      const stderr = `ssh: connect to host box port 22: ${phrase}\r\n`;
      expect(await reach(fakeTransport(withRun({ code: 255, stderr })), "box"), phrase).toEqual({
        state,
      });
    }
    const denied = "sam@box: Permission denied (publickey,keyboard-interactive).\r\n";
    expect(await reach(fakeTransport(withRun({ code: 255, stderr: denied })), "box")).toEqual({
      state: "sign-in-failed",
    });
  });

  it("says ssh-failed for any other failure of ssh, and for a cut answer", async () => {
    for (const run of [
      { code: 255, stderr: "kex_exchange_identification: Connection closed by remote host" },
      { code: 255, stderr: "" },
      { code: null, stderr: "" },
      { code: null, cut: true, stderr: "Permission denied" },
    ]) {
      expect(await reach(fakeTransport(withRun(run)), "box"), JSON.stringify(run)).toEqual({
        state: "ssh-failed",
      });
    }
  });

  it("says unreachable when the transport's time runs out", async () => {
    expect(
      await reach(
        fakeTransport(withRun({ code: null, timedOut: true, stderr: "Permission denied" })),
        "box",
      ),
    ).toEqual({
      state: "unreachable",
    });
  });

  it("counts a box's own failing code as reached: the sign-in worked", async () => {
    const stderr = "'true' is not recognized as an internal or external command";
    expect(await reach(fakeTransport(withRun({ code: 1, stderr })), "box")).toMatchObject({
      state: "reached",
    });
  });
});

describe("readResolved", () => {
  it("takes the first of each key", () => {
    expect(readResolved("user sam\nuser bob\nhostname h\nport 22\nhostkeyalias none\n")).toEqual({
      user: "sam",
      hostName: "h",
      port: 22,
      hostKeyAlias: null,
    });
  });
});
