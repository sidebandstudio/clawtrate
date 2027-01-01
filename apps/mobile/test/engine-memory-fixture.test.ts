import { expect, it, onTestFinished } from "vitest";
import {
  ENGINE_REMEMBERED,
  ENGINE_REMEMBERER,
  engineBots,
  engineForgetInternship,
  engineMemory,
  engineRemoveBots,
  engineTask,
  serveEngine,
} from "../simulator/engine-fixture.ts";

it("#3563: an interrupted memory check leaves no profile item for the next bot", async () => {
  const { url, credential, close } = await serveEngine();
  onTestFinished(close);
  const [fern] = await engineBots(url, credential, ["Fern"], ENGINE_REMEMBERER);
  const [otto] = await engineBots(url, credential, ["Otto"]);
  await engineTask(url, credential, fern!, "I accepted an internship", "Career news");
  const memory = () => engineMemory(url, credential, otto!);
  await expect.poll(memory, { timeout: 10_000 }).toEqual([ENGINE_REMEMBERED]);
  await engineRemoveBots(url, credential, ["Fern"]);
  expect(await memory()).toEqual([ENGINE_REMEMBERED]);
  await engineForgetInternship(url, credential);
  expect(await memory()).toEqual([]);
});
