// What the apps say of an engine whose restart on its own update takes long, or never ends.
import { expect, it } from "vitest";
import {
  LONG_RESTART_MS,
  longRestartLine,
  notBackLine,
  RESTART_WAIT_MS,
} from "../src/engine-restart.ts";

it("#5984: a long restart and one that didn't come back name the same wait, whatever it is", () => {
  expect(longRestartLine()).toBe(
    "This is taking longer than usual. With a long chat history it can take up to 25 minutes. Your chats are safe.",
  );
  expect(notBackLine("The engine")).toBe("The engine hasn't come back after 25 minutes.");
  expect(longRestartLine()).toBe(longRestartLine(RESTART_WAIT_MS));
  expect(notBackLine("The engine")).toBe(notBackLine("The engine", RESTART_WAIT_MS));
  const wait = 40 * 60_000;
  expect(longRestartLine(wait)).toBe(
    "This is taking longer than usual. With a long chat history it can take up to 40 minutes. Your chats are safe.",
  );
  expect(notBackLine("Clawtrate on Devbox", wait)).toBe(
    "Clawtrate on Devbox hasn't come back after 40 minutes.",
  );
});

it("#5984: a restart is called long well before its wait ends", () => {
  expect(LONG_RESTART_MS).toBe(5 * 60_000);
  expect(LONG_RESTART_MS).toBeLessThan(RESTART_WAIT_MS);
});
