import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import join from "../tools/waitlist/api/join.mjs";

const testAddress = (role: string) => `${role}@example.test`;
const inbox = testAddress("inbox");
const sender = testAddress("form");
const email = testAddress("visitor");
const origin = "https://clawtrate.dev";
const send = vi.fn();
let request = 0;

async function submit(body: Record<string, unknown>, from = origin, ip = String(++request)) {
  const res = { setHeader: vi.fn(), status: vi.fn().mockReturnThis(), end: vi.fn() };
  await join(
    {
      method: "POST",
      headers: {
        origin: from,
        "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
        "x-real-ip": ip,
      },
      body,
    },
    res,
  );
  return res.status.mock.calls[0]![0] as number;
}

describe("the waitlist mail service", () => {
  beforeEach(() => {
    vi.stubEnv("WAITLIST_TO", inbox);
    vi.stubEnv("WAITLIST_FROM", sender);
    vi.stubEnv("RESEND_API_KEY", "test");
    vi.stubGlobal(
      "fetch",
      send.mockReset().mockResolvedValue({ ok: true, json: async () => ({ id: "test" }) }),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(["personal", "team", "enterprise"])(
    "sends a %s request only to the configured mailbox",
    async (tier) => {
      const form = { email, tier, message: "Bring our build tools", to: email };
      expect(await submit(form)).toBe(200);
      const options = send.mock.calls[0]![1];
      const mail = JSON.parse(options.body);
      expect(mail.to).toEqual([inbox]);
      expect(mail.reply_to).toBe(email);
      expect(mail.subject.toLowerCase()).toContain(tier);
      expect(mail.text).toContain(form.message);
      expect(await submit(form)).toBe(200);
      expect(send.mock.calls[1]![1].headers["Idempotency-Key"]).toBe(
        options.headers["Idempotency-Key"],
      );
    },
  );

  it("refuses other origins, invalid fields and the honeypot without sending", async () => {
    const form = { email, tier: "team" };
    expect(await submit(form, "https://example.test")).toBe(403);
    for (const bad of [
      { tier: "other" },
      { website: "spam" },
      { email: "bad" },
      { email: email + "\r\nBcc: " + inbox },
      { email: "x".repeat(255) + email },
      { email: [email] },
      { message: "a".repeat(601) },
    ])
      expect(await submit({ ...form, ...bad })).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });

  it("limits bursts and never reports success for a mail failure", async () => {
    const form = { email, tier: "enterprise" };
    send.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: false });
    expect(await submit(form)).toBe(502);
    expect(await submit(form)).toBe(502);
    send.mockResolvedValueOnce({ ok: true, json: async () => ({}) });
    expect(await submit(form)).toBe(502);
    for (let i = 0; i < 5; i++) expect(await submit(form, origin, "repeated")).toBe(200);
    expect(await submit(form, origin, "repeated")).toBe(429);
    vi.stubEnv("RESEND_API_KEY", "");
    expect(await submit(form)).toBe(503);
  });
});
