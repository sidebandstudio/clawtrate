import { T3_WINDOW_MS } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createT3Return } from "../src/host/t3-return.ts";

const SOURCE = "https://t3.example.com";
const ALLOWED = [SOURCE, "https://app.t3.codes"];
const TARGET = "http://127.0.0.1:19001/oauth/mcp/callback";
const valid = `${TARGET}?state=one%2Btwo&code=example&iss=https%3A%2F%2Fexample.com`;

async function start(catchReturn = createT3Return()) {
  const signal = new AbortController();
  const result = await catchReturn.catchReturn(TARGET, "one+two", signal.signal);
  if (!("listening" in result)) throw new Error("The return should be armed");
  return { catchReturn, signal, navigation: catchReturn.navigation()!, returned: result.returned };
}

afterEach(() => vi.useRealTimers());

describe("the iPhone T3 Code return", () => {
  it("ignores another origin or path, a non-GET, and an absent, wrong, or duplicate state", async () => {
    const { navigation, returned } = await start();
    expect(navigation.receive(valid, "POST", SOURCE, ALLOWED)).toBe(false);
    expect(navigation.receive(valid.replace(":19001", ":19002"), "GET", SOURCE, ALLOWED)).toBe(
      false,
    );
    expect(navigation.receive(valid.replace("/callback", "/other"), "GET", SOURCE, ALLOWED)).toBe(
      false,
    );
    expect(navigation.receive(`${TARGET}?code=example`, "GET", SOURCE, ALLOWED)).toBe(false);
    expect(navigation.receive(valid.replace("one%2Btwo", "one+two"), "GET", SOURCE, ALLOWED)).toBe(
      false,
    );
    expect(navigation.receive(`${valid}&state=one%2Btwo`, "GET", SOURCE, ALLOWED)).toBe(false);
    expect(navigation.receive(valid, "GET", SOURCE, ALLOWED)).toBe(true);
    expect(await returned).toBe(valid);
    expect(navigation.receive(valid, "GET", SOURCE, ALLOWED)).toBe(false);
  });

  it("ignores the right state and address when a different origin sent them", async () => {
    const { navigation, returned } = await start();
    expect(navigation.receive(valid, "GET", "https://other.example.com", ALLOWED)).toBe(false);
    expect(navigation.receive(valid, "GET", "https://app.t3.codes", ALLOWED)).toBe(true);
    expect(await returned).toBe(valid);
  });

  it("stops on Cancel or a new gateway connection's abort signal", async () => {
    const { catchReturn, navigation, returned, signal } = await start();
    signal.abort();
    expect(await returned).toBeNull();
    expect(catchReturn.navigation()).toBeNull();
    expect(navigation.receive(valid, "GET", SOURCE, ALLOWED)).toBe(false);
  });

  it("stops without a return at nine minutes", async () => {
    vi.useFakeTimers();
    const { catchReturn, navigation, returned } = await start();
    vi.advanceTimersByTime(T3_WINDOW_MS - 1);
    expect(catchReturn.navigation()).toBe(navigation);
    vi.advanceTimersByTime(1);
    expect(await returned).toBeNull();
    expect(navigation.receive(valid, "GET", SOURCE, ALLOWED)).toBe(false);
  });

  it("drops a navigation arriving past the bound before its timer has run", async () => {
    vi.useFakeTimers();
    const { navigation, returned } = await start();
    vi.setSystemTime(Date.now() + T3_WINDOW_MS);
    expect(navigation.receive(valid, "GET", SOURCE, ALLOWED)).toBe(false);
    expect(await returned).toBeNull();
  });

  it("a new Connect replaces the last attempt and an old sheet cannot answer it", async () => {
    const first = await start();
    const second = await start(first.catchReturn);
    expect(await first.returned).toBeNull();
    expect(first.navigation.receive(valid, "GET", SOURCE, ALLOWED)).toBe(false);
    expect(second.navigation.receive(valid, "GET", SOURCE, ALLOWED)).toBe(true);
    expect(await second.returned).toBe(valid);
  });
});
