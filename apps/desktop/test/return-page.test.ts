// The page a browser comes back to from Google, as this Mac serves it for one sign-in. The engine and
// the browser are the test's own, and no request leaves this Mac.
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signInGoogle } from "../src/host/google.ts";

const { publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

/** A whole sign-in whose browser comes back with `answer`: how it ended, and the page it was given. */
async function comesBack(answer: Record<string, string>) {
  let page: { status: number; headers: Headers; body: string } | undefined;
  const scopes = ["calendar.events.readonly"];
  const start = { id: "a", challenge: "c", nonce: "n", clientId: "made-up", scopes, publicKey };
  const result = await signInGoogle(
    {
      call: (kind) =>
        Promise.resolve(
          kind === "connection.connect" ? start : { kind: "connected", connectionId: "one" },
        ),
    },
    { kind: "connection.connect", groups: ["calendar"] },
    { remote: false },
    new AbortController().signal,
    {
      async open(url) {
        const sent = new URL(url).searchParams;
        const back = new URL(sent.get("redirect_uri")!);
        back.search = new URLSearchParams({ state: sent.get("state")!, ...answer }).toString();
        const response = await fetch(back);
        const { status, headers } = response;
        page = { status, headers, body: await response.text() };
      },
    },
  );
  return { result, page: page! };
}

describe("the page a Google sign-in comes back to", () => {
  it.each([
    ["Allow", { code: "made-up-code" }],
    ["Cancel", { error: "access_denied" }],
  ])(
    "#5729: after %s it is whole, says to return to Clawtrate and has nothing Google sent",
    async (_, answer) => {
      const { page } = await comesBack(answer);
      expect(page.status).toBe(200);
      expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(page.headers.get("cache-control")).toBe("no-store");
      expect(page.headers.get("referrer-policy")).toBe("no-referrer");
      expect(page.body).toContain("<p>Return to Clawtrate.</p>");
      expect(page.body.endsWith("</html>")).toBe(true);
      expect(page.body).not.toContain(Object.values(answer)[0]);
    },
  );

  it("#5729: it may load nothing, and names no other address", async () => {
    const { page } = await comesBack({ code: "made-up-code" });
    const policy = page.headers.get("content-security-policy")!.split("; ");
    expect(policy.map((rule) => rule.replace(/'sha256-[\w+/=]+'/, "a hash"))).toEqual([
      "default-src 'none'",
      "img-src data:",
      "style-src a hash",
      "script-src a hash",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ]);
    expect(page.body.replaceAll(/data:image\/png;base64,[\w+/=]+/g, "")).not.toMatch(
      /https?:|\/\//,
    );
    const linked = [...page.body.matchAll(/(?:src|href)="([^"]{5})/g)].map(([, to]) => to);
    expect(linked).toEqual(["data:", "data:"]);
  });
});
