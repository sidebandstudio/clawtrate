// Discord's command, from what a person types to what they see: `chat-both-ends.ts`.
import { expect, it, onTestFinished, vi } from "vitest";
import { soon } from "../../engine/test/chat-service-stand-in.ts";
import { InstallationRoom } from "../src/installation-room.ts";
import { ANSWER, COMMAND, talks } from "./chat-both-ends.ts";
import { atDiscord, bothEnds, chosen } from "./chat-ends.ts";
import { CHANNEL as SERVER_CHANNEL } from "./listener/server.ts";

talks(COMMAND);

it.each(["by the command alone", "over Discord's page where the service refuses"])(
  "#5460: with direct messages in Discord linked, a channel is linked too and answers there: %s",
  async (way) => {
    const refuses = way !== "by the command alone";
    const ends = await bothEnds();
    const { engine, world } = ends;
    const person = atDiscord(ends, "command");
    const direct = await ends.link(person, "own");
    const signIns = () =>
      world.discord.calls.filter(({ call }) => call === "POST /oauth2/token").length;
    if (refuses) {
      const hold = vi.spyOn(InstallationRoom.prototype, "hold").mockResolvedValueOnce(false);
      onTestFinished(() => hold.mockRestore());
    }
    const { request, url } = await engine.call<{ request: string; url?: string }>("channel", {
      linkId: direct,
    });
    expect(url === undefined).toBe(!refuses);
    if (refuses) {
      expect(engine.links()?.linking).toEqual({ step: "browser", service: "discord" });
      await engine.call("finish", { request, code: await person.opens!(url!) });
    }
    await soon(() =>
      expect(engine.links()?.linking).toMatchObject({ step: "command", service: "discord" }),
    );
    await person.chooses("channel");
    const place = await chosen(ends, request, SERVER_CHANNEL);
    expect(engine.links()?.links).toHaveLength(1);
    await engine.call("confirm", { ...place, botId: "cedar", replaces: null });
    await soon(() =>
      expect(engine.links()?.links).toMatchObject([
        { id: direct, botId: "maple", direct: true },
        { botId: "cedar", placeId: SERVER_CHANNEL, direct: false },
      ]),
    );
    expect(signIns()).toBe(refuses ? 2 : 1);
    const before = ["(only you) Go back to Clawtrate to finish linking this channel."];
    await person.types("Is the light on?", "channel");
    const card = `(only you) ${ANSWER} [Post] [Don't post]`;
    await soon(() => expect(person.sees("channel")).toEqual([...before, card]));
    await person.types("Is the light on?");
    await soon(() => expect(person.sees()).toEqual([`(only you) ${ANSWER}`]));
  },
);
