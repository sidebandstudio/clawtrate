// The browser's return from T3 Code's sign-in, caught on this computer for a gateway on another one
// (src/main/t3-return.ts): the one request that is the attempt's return (its path and its state)
// on the loopback port the gateway names, one page back to the browser, and nothing kept listening
// after it, Cancel or a port in use. Every port here is one the system picked.
import { connect, createServer, type Server, type Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { T3_RETURN_PAGE } from "../src/main/t3-return-page.ts";
import { catchT3Return, readT3Return } from "../src/main/t3-return.ts";

const held: Server[] = [];
afterEach(() => {
  for (const server of held.splice(0)) server.close();
});

/** A loopback port the system picked, free again. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** A raw connection to the listener, for what a browser's fetch can't do. */
function opened(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => resolve(socket));
    socket.once("error", reject);
  });
}

/** Everything the listener sends on a connection, once it closes (or a second passes). */
function answer(socket: Socket): Promise<string> {
  return new Promise((resolve) => {
    let got = "";
    const done = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(got);
    };
    const timer = setTimeout(done, 1000);
    socket.on("data", (chunk: Buffer) => (got += chunk.toString("utf8")));
    socket.once("close", done);
    socket.once("error", done);
  });
}

const returnTo = (port: number) => `http://127.0.0.1:${port}/oauth/mcp/callback`;
const STATE = "attempt-state";

describe("the page the browser lands on", () => {
  it("says where to go next, and nothing about how the sign-in ended", () => {
    expect(T3_RETURN_PAGE).toContain("<h1>Return to Clawtrate</h1>");
    expect(T3_RETURN_PAGE).toContain("You can close this tab and go back to Clawtrate.");
    expect(T3_RETURN_PAGE).not.toMatch(/signed in|connected|approved|success/i);
  });

  it("is one self-contained document: it loads nothing and runs no script", () => {
    expect(T3_RETURN_PAGE).not.toMatch(
      /https?:|\/\/|url\(|@import|<script|<link|<img|\son[a-z]+=/i,
    );
  });

  it("shows the finished picture at once when motion is reduced, and follows light or dark", () => {
    expect(T3_RETURN_PAGE).toContain("@media (prefers-reduced-motion:reduce)");
    expect(T3_RETURN_PAGE).toContain("@media (prefers-color-scheme:light)");
  });
});

describe("the browser's return for a gateway on another computer", () => {
  it("takes one request on the gateway's own path, answers with the page, gives the whole address, and stops listening", async () => {
    const port = await freePort();
    const caught = await catchT3Return(returnTo(port), STATE, new AbortController().signal);
    if (!("listening" in caught)) throw new Error("not listening");
    expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404);
    const page = await fetch(`${returnTo(port)}?code=made-up&state=${STATE}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(T3_RETURN_PAGE);
    expect(await caught.returned).toBe(`${returnTo(port)}?code=made-up&state=${STATE}`);
    await expect(fetch(returnTo(port))).rejects.toThrow();
  });

  it("a denial carrying the attempt's state gets the same page and is handed on whole", async () => {
    const port = await freePort();
    const caught = await catchT3Return(returnTo(port), STATE, new AbortController().signal);
    if (!("listening" in caught)) throw new Error("not listening");
    const page = await fetch(`${returnTo(port)}?error=access_denied&state=${STATE}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(T3_RETURN_PAGE);
    expect(await caught.returned).toBe(`${returnTo(port)}?error=access_denied&state=${STATE}`);
  });

  it("anything else that reaches the path first is turned away, and the real return still lands", async () => {
    const port = await freePort();
    const caught = await catchT3Return(returnTo(port), STATE, new AbortController().signal);
    if (!("listening" in caught)) throw new Error("not listening");
    for (const query of [
      "",
      "?code=made-up",
      "?code=made-up&state=another",
      `?code=made-up&state=${STATE}&state=another`,
    ])
      expect((await fetch(`${returnTo(port)}${query}`)).status).toBe(404);
    expect(
      (await fetch(`${returnTo(port)}?state=${STATE}`, { method: "POST", body: "" })).status,
    ).toBe(404);
    const page = await fetch(`${returnTo(port)}?code=real&state=${STATE}`);
    expect(page.status).toBe(200);
    expect(await caught.returned).toBe(`${returnTo(port)}?code=real&state=${STATE}`);
  });

  it("stops listening on Cancel, with nothing returned", async () => {
    const port = await freePort();
    const stop = new AbortController();
    const caught = await catchT3Return(returnTo(port), STATE, stop.signal);
    if (!("listening" in caught)) throw new Error("not listening");
    stop.abort();
    expect(await caught.returned).toBeNull();
    await expect(fetch(returnTo(port))).rejects.toThrow();
  });

  it("a connection begun before Cancel is ended with it, and never answered", async () => {
    const port = await freePort();
    const stop = new AbortController();
    const caught = await catchT3Return(returnTo(port), STATE, stop.signal);
    if (!("listening" in caught)) throw new Error("not listening");
    const socket = await opened(port);
    socket.write(`GET /oauth/mcp/callback?code=late&state=${STATE} HTTP/1.1\r\nHost: x\r\n`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    stop.abort();
    socket.write("\r\n");
    expect(await answer(socket)).toBe("");
    expect(await caught.returned).toBeNull();
  });

  it("after the return, the same connection is closed: a second request on it is never answered", async () => {
    const port = await freePort();
    const caught = await catchT3Return(returnTo(port), STATE, new AbortController().signal);
    if (!("listening" in caught)) throw new Error("not listening");
    const socket = await opened(port);
    const request = (code: string) =>
      `GET /oauth/mcp/callback?code=${code}&state=${STATE} HTTP/1.1\r\nHost: x\r\nConnection: keep-alive\r\n\r\n`;
    socket.write(request("first"));
    socket.on("data", () => {
      if (!socket.destroyed && socket.writable) socket.write(request("second"));
    });
    const got = await answer(socket);
    expect(got.match(/^HTTP\/1\.1 /gm)).toEqual(["HTTP/1.1 "]);
    expect(got).toMatch(/^HTTP\/1\.1 200/);
    expect(got.toLowerCase()).toContain("connection: close");
    expect(await caught.returned).toBe(`${returnTo(port)}?code=first&state=${STATE}`);
  });

  it("two returns at the same moment: one is answered, and nothing after it", async () => {
    const port = await freePort();
    const caught = await catchT3Return(returnTo(port), STATE, new AbortController().signal);
    if (!("listening" in caught)) throw new Error("not listening");
    const [one, two] = await Promise.all([opened(port), opened(port)]);
    const request = (code: string) =>
      `GET /oauth/mcp/callback?code=${code}&state=${STATE} HTTP/1.1\r\nHost: x\r\n\r\n`;
    one.write(request("one"));
    two.write(request("two"));
    const answers = await Promise.all([answer(one), answer(two)]);
    expect(answers.filter((got) => got.startsWith("HTTP/1.1 200"))).toHaveLength(1);
    expect(answers.filter((got) => got === "")).toHaveLength(1);
  });

  it("a request target that can't be read is turned away, never thrown", () => {
    const target = new URL(returnTo(4321));
    for (const path of ["//", "//:/oauth/mcp/callback", "/%", "//[/x"])
      expect(readT3Return(target, STATE, "GET", path)).toBeNull();
    // Another host by a scheme-relative target, or no target at all.
    expect(
      readT3Return(target, STATE, "GET", `//gateway.example.net/oauth/mcp/callback?state=${STATE}`),
    ).toBeNull();
    expect(readT3Return(target, STATE, "GET", undefined)).toBeNull();
    expect(readT3Return(target, STATE, "GET", `/oauth/mcp/callback?state=${STATE}`)).toBe(
      `${returnTo(4321)}?state=${STATE}`,
    );
  });

  it("says the port is taken when something here already listens on it", async () => {
    const other = createServer();
    held.push(other);
    await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
    const { port } = other.address() as { port: number };
    expect(await catchT3Return(returnTo(port), STATE, new AbortController().signal)).toEqual({
      taken: true,
    });
  });

  it("listens only on this computer's loopback, for an http return with a port", async () => {
    const port = await freePort();
    for (const address of [
      `https://127.0.0.1:${port}/oauth/mcp/callback`,
      `http://localhost:${port}/oauth/mcp/callback`,
      `http://gateway.example.net:${port}/oauth/mcp/callback`,
    ])
      expect(await catchT3Return(address, STATE, new AbortController().signal)).toEqual({
        taken: true,
      });
  });
});
