// A bot linked to Slack or Discord through the channel service (#4187): a whole engine before a
// stand-in of the service, over a real socket. No service, account, agent program or model.
import { expect, it } from "vitest";
import { chatEngine, chatService, DIRECT, soon } from "./chat-service-stand-in.ts";

it("#4187: a linked bot answers a private message once, in its thread, and both are in its task", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  expect(service.tried).toBe(0);
  expect(engine.links()).toEqual({
    offered: ["slack"],
    reachable: false,
    links: [],
    cannotLink: [],
    linking: null,
    waiting: [],
  });

  const linkId = await engine.link();
  expect([...service.links]).toEqual([[linkId, DIRECT]]);
  expect(service.faces.get(linkId)).toBe("Maple");
  await soon(() =>
    expect(engine.links()).toMatchObject({
      reachable: true,
      links: [
        {
          id: linkId,
          botId: "maple",
          workspace: "Harbour",
          place: null,
          direct: true,
          by: null,
          use: "off",
          read: null,
          trouble: null,
        },
      ],
      linking: { step: "linked", linkId },
    }),
  );

  const event = service.deliver(linkId, { threadId: "100.7" });
  expect(await service.got(event)).toBe("running");
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  expect(service.posted[0]).toMatchObject({ linkId, threadId: "100.7" });
  // The working line goes once the answer is there.
  await soon(() => expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "done" }));
  const [task] = engine.tasks();
  expect(task).toMatchObject({ botId: "maple", title: "Is the light on?" });
  expect(engine.opened.every((session) => session.answersOnly === true)).toBe(true);
});

it("#5851: the app is told which agent keeps a bot from being linked", async () => {
  const engine = await chatEngine(await chatService());
  const kiro = { agent: "kiro", subscription: "kiro", model: "made-up", effort: null };
  const moved = await engine.ask("command", "bot.update", { botId: "maple", ...kiro });
  expect(moved).toMatchObject({ ok: true });
  await soon(() => expect(engine.links()?.cannotLink).toEqual([{ botId: "maple", why: "kiro" }]));
});
