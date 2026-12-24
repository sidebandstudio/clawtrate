import type { ServicePage } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { ServicePages } from "../src/main/service-pages.ts";

/** Where the question that follows a page's answer stands. */
const SLACK = { service: "slack", engine: "engine-1" };
const back = (request: string, code = "c0de") =>
  `clawtrate://chat-link?${new URLSearchParams({ request, code })}`;

function pages() {
  const opened: string[] = [];
  const at = new ServicePages(async (url) => void opened.push(url));
  const page = (request: string) => {
    const finish = vi.fn(async (_code: string) => {});
    const url = `https://chat.example/link/${request}`;
    const stands = vi.fn((): ReturnType<ServicePage["stands"]> => "waiting");
    return { url, request, service: "slack" as const, engine: "engine-1", stands, finish };
  };
  return { at, opened, page };
}

describe("#4187: the way to Slack or Discord and back", () => {
  it("#4187: the code the browser brings goes to the engine that asked for the page, once", async () => {
    const { at, opened, page } = pages();
    const slack = page("engine.one");
    await at.open(slack);
    expect(opened).toEqual([slack.url]);
    expect(at.receive(back("engine.one"))).toEqual(SLACK);
    // Its button pressed again only shows the question again.
    expect(at.receive(back("engine.one"))).toEqual(SLACK);
    expect(slack.finish.mock.calls).toEqual([["c0de"]]);
  });

  it("#4187: a code that didn't reach the engine can be brought again", async () => {
    const { at, page } = pages();
    const slack = page("engine.one");
    slack.finish.mockRejectedValueOnce(new Error("not connected"));
    await at.open(slack);
    at.receive(back("engine.one"));
    await Promise.resolve();
    await Promise.resolve();
    at.receive(back("engine.one"));
    expect(slack.finish).toHaveBeenCalledTimes(2);
  });

  it("#4187: nothing but the answer to the page opened last is taken", async () => {
    const { at, page } = pages();
    expect(at.receive(back("engine.one"))).toBeNull();
    const [first, second] = [page("engine.one"), page("engine.two")];
    await at.open(first);
    await at.open(second);
    for (const raw of [
      back("engine.one"),
      back("engine.two", ""),
      `${back("engine.two")}&code=other`,
      `${back("engine.two")}#code`,
      back("engine.two").replace("chat-link", "chat"),
      back("engine.two").replace("chat-link", "chat-link/more"),
      back("engine.two").replace("clawtrate:", "https:"),
      back("engine.two", "x".repeat(2_000)),
      "clawtrate://chat-link",
      "not a link",
    ])
      expect(at.receive(raw), raw.slice(0, 80)).toBeNull();
    expect(first.finish).not.toHaveBeenCalled();
    expect(second.finish).not.toHaveBeenCalled();
  });

  it("#4187: a code that comes once the engine went on, its first answer lost, is not sent again", async () => {
    const { at, page } = pages();
    const slack = page("engine.one");
    slack.finish.mockRejectedValueOnce(new Error("not connected"));
    await at.open(slack);
    at.receive(back("engine.one"));
    await Promise.resolve();
    await Promise.resolve();
    slack.stands.mockReturnValue("on");
    expect(at.receive(back("engine.one"))).toEqual(SLACK);
    expect(slack.finish).toHaveBeenCalledOnce();
  });

  it("#4187: only an https page is opened", async () => {
    const { at, opened, page } = pages();
    for (const url of ["http://chat.example/link/r", "file:///etc/hosts", "clawtrate://chat"])
      await expect(at.open({ ...page("r"), url })).rejects.toThrow("can't be opened");
    expect(opened).toEqual([]);
    expect(at.receive(back("r"))).toBeNull();
  });

  it("#5428: a page the system can't open is refused in the app's own words, without its address", async () => {
    const { page } = pages();
    const at = new ServicePages(async (url) => {
      throw new Error(`Failed to open: ${url} (0x800401F5)`);
    });
    await expect(at.open(page("engine.one"))).rejects.toThrow(/^That page can't be opened\.$/);
  });
});
