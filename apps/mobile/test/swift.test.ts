import { execFile, execFileSync } from "node:child_process";
import { createPrivateKey } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { certificateOf, lanMaterial } from "../../../packages/engine/src/lan/key.ts";
import { tempDir } from "../../../test/temp-dir.ts";

// Compile the app's source and its fixture together. Only the PDF fixture
// needs the scratch path. The notification fixture takes a fixed vector.
function swift(source: string, fixture: string, argument?: string, timeout = 30_000) {
  const scratch = tempDir("iphone-swift-");
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const result = execFileSync("xcrun", ["swift", "-", argument ?? scratch], {
    input: read(source) + "\n" + read(fixture),
    env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
    encoding: "utf8",
    timeout,
  });
  return result.trim().split(/\r?\n/);
}

describe.runIf(process.platform === "darwin")("the iPhone app's Swift", () => {
  it("#9135: a picture paste keeps the words once and leaves out image placeholders, addresses and names", () => {
    expect(
      swift("../modules/clawtrate-paste/ios/PastedWords.swift", "./fixtures/pasted-words.swift"),
    ).toEqual(["Look here", "Before", "After", "done"]);
  }, 35_000);

  it("#7457: only Home Screen widgets show words without a readable opt-in", () => {
    expect(swift("../config/widgets/ShownWidget.swift", "./fixtures/widget-privacy.swift")).toEqual(
      ["Home Screen only", "All", "Home Screen only", "Home Screen only"],
    );
  }, 35_000);

  it("#7457: widget previews find a later size and tick at meter steps, midnight and expiry", () => {
    expect(
      swift("../config/widgets/ShownWidget.swift", "./fixtures/widget-timeline.swift"),
    ).toEqual(["preview true", "meter 48", "moment true", "expiry true", "midnight true"]);
  }, 35_000);

  it("#4216: the phone checks the Wi-Fi key, refuses redirects, reads large tasks and delivers refusals before close", async () => {
    const home = tempDir("iphone-wifi-");
    const first = lanMaterial(home, true);
    if ("refused" in first) throw new Error(first.refused);
    // The same key's certificate made again, and one that has run out: the phone's clock is past it.
    const renewed = {
      key: first.key,
      cert: certificateOf(createPrivateKey(first.key), "150101000000Z", "160101000000Z"),
    };

    // A fresh connection for each hello, including two with the wrong pin at this same address.
    const server = createServer({ ...first, minVersion: "TLSv1.3" });
    const sockets = new WebSocketServer({ noServer: true });
    const received: string[] = [];
    const upgrades: string[] = [];
    server.on("upgrade", (request, stream, head) => {
      upgrades.push(request.url!);
      if (upgrades.length === 3) {
        stream.end("HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      sockets.handleUpgrade(request, stream, head, (socket) => {
        socket.on("error", () => {});
        socket.on("message", (message) => {
          const id = message.toString();
          received.push(id);
          if (id === "used-code" || id === "removed-phone") {
            const reason = id === "used-code" ? "credential" : "revoked";
            if (id === "removed-phone") socket.send(JSON.stringify({ t: "update" }));
            socket.send(JSON.stringify({ t: "refused", reason }));
            socket.close(1008);
            return;
          }
          server.setSecureContext({ ...renewed, minVersion: "TLSv1.3" });
          socket.send(id === "large-task" ? "x".repeat(8 * 1024 * 1024 + 1) : "heard");
        });
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const url = `wss://127.0.0.1:${(server.address() as AddressInfo).port}/ws`;
      const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
      const source = read("../modules/clawtrate-fetch/ios/ClawtrateSetupSockets.swift");
      const fixture = read("./fixtures/engine-pin.swift");
      const lines = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          "xcrun",
          ["swift", "-", url, first.pin],
          { timeout: 90_000, env: { ...process.env, TMPDIR: home, TMP: home, TEMP: home } },
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        );
        child.stdin!.end(source + "\n" + fixture);
      });
      expect(lines.trim().split(/\r?\n/)).toEqual([
        "pair heard",
        "resume heard",
        "wrong-pair failed",
        "wrong-resume failed",
        "redirect failed",
        'used-code {"t":"refused","reason":"credential"}',
        "used-code end",
        'removed-phone {"t":"update"}',
        'removed-phone {"t":"refused","reason":"revoked"}',
        "removed-phone end",
        "large-task 8388609",
      ]);
      expect(received).toEqual(["pair", "resume", "used-code", "removed-phone", "large-task"]);
      expect(upgrades).toEqual(Array(6).fill("/ws"));
    } finally {
      for (const socket of sockets.clients) socket.terminate();
      sockets.close();
      server.closeAllConnections();
      server.close();
    }
  }, 100_000);

  // briefs.test.ts checks the vector against the engine's sealBrief.
  it("F-724: the extension opens the engine's sealed brief, and leaves one it can't open", () => {
    const vector = new URL("./fixtures/brief-vector.json", import.meta.url);
    const { text } = JSON.parse(readFileSync(vector, "utf8")) as { text: string };
    expect(
      swift(
        "../config/briefs/Brief.swift",
        "./fixtures/brief-open.swift",
        fileURLToPath(vector),
        120_000,
      ),
    ).toEqual([`opened ${text}`, "wrong key nil"]);
  }, 125_000);

  it("#5925: the extension names the bot from its own engine's names, with two engines paired, and reads an older build's names", () => {
    expect(
      swift("../config/briefs/Brief.swift", "./fixtures/brief-names.swift", undefined, 120_000),
    ).toEqual(["engine-1 Otto", "engine-2 Iris", "engine-3 nil", "engine-1 Otto", "engine-2 nil"]);
  }, 125_000);

  it("#7457: a widget refresh accepts lists, skips older snapshots and keeps local names", () => {
    expect(swift("../config/widgets/ShownWidget.swift", "./fixtures/widget-working.swift")).toEqual(
      ["Updated, kept names, ended"],
    );
  }, 35_000);

  it("F-535: ImageIO checks the actual picture format, canvas and frame budget before display", () => {
    expect(
      swift(
        "../modules/clawtrate-preview/ios/PictureBudget.swift",
        "./fixtures/picture-budget.swift",
      ),
    ).toEqual(["Picture formats and budgets passed"]);
  }, 35_000);

  it("F-115: previews check eligibility before PDFKit, keep forms read-only, and can open while cancelled reads finish", () => {
    expect(
      swift("../modules/clawtrate-preview/ios/ReadOnlyPDF.swift", "./fixtures/pdf-form.swift"),
    ).toEqual([
      "read-only fields [true, true] Original value",
      "cancelled true",
      "non-PDF skipped true",
      "ineligible PDF skipped true",
      "original bytes true",
      "original fields [false, false]",
      "opened during cancellation true",
      "parser available again true",
    ]);
  }, 35_000);

  it("F-622: the native host installs only after UIKit confirms a hinge", () => {
    expect(
      swift(
        "../modules/clawtrate-layout/ios/VerticalBarInstallation.swift",
        "./fixtures/vertical-bar.swift",
      ),
    ).toEqual(["false", "true", "false"]);
  }, 35_000);
});
