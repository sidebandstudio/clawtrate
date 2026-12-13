// This function deploys alone. The Pages build contains only the public form.
import { createHash } from "node:crypto";

const plans = new Map([
  ["personal", "Personal Cloud"],
  ["team", "Team"],
  ["enterprise", "Enterprise pilot"],
]);
const attempts = new Map();

// Bound bursts per warm instance. Resend also deduplicates retries across instances.
function busy(address) {
  const now = Date.now();
  for (const [key, bucket] of attempts) {
    if (bucket.until <= now) attempts.delete(key);
  }
  if (!attempts.has(address)) {
    if (attempts.size >= 2000) return true;
    attempts.set(address, { count: 0, until: now + 60000 });
  }
  return ++attempts.get(address).count > 5;
}

export default async function join(req, res) {
  const { RESEND_API_KEY, WAITLIST_TO, WAITLIST_FROM, PREVIEW_ORIGIN } = process.env;
  const origin = req.headers.origin;
  const reply = (status, text) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.status(status).end(text);
  };
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Vary", "Origin");
  if (!origin || (origin !== "https://clawtrate.dev" && origin !== PREVIEW_ORIGIN))
    return reply(403, "Please use the form at clawtrate.dev.");
  res.setHeader("Access-Control-Allow-Origin", origin);
  if (req.method !== "POST") return reply(405, "Use POST.");
  if (req.headers["content-type"]?.split(";")[0] !== "application/x-www-form-urlencoded")
    return reply(415, "Use the waitlist form.");
  if (Number(req.headers["content-length"]) > 8192) return reply(413, "Request too large.");
  const { email, tier, message = "", website } = req.body ?? {};
  const plan = plans.get(tier);
  if (
    website ||
    !plan ||
    typeof email !== "string" ||
    email.length > 254 ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email) ||
    typeof message !== "string" ||
    message.length > 600
  )
    return reply(400, "Check your email, plan and message and try again.");
  if (busy(req.headers["x-real-ip"] || req.socket.remoteAddress))
    return reply(429, "Please wait a minute before trying again.");
  const failure = "We couldn't send your request. Please go back and try again.";
  if (!RESEND_API_KEY || !WAITLIST_FROM || !WAITLIST_TO) return reply(503, failure);
  const mail = JSON.stringify({
    from: `Clawtrate <${WAITLIST_FROM}>`,
    to: [WAITLIST_TO],
    reply_to: email,
    subject: `Clawtrate waitlist · ${plan}`,
    text: [`Plan: ${plan}`, `Reply to: ${email}`, "", message.trim()].join("\n"),
  });
  try {
    const sent = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
        "Content-Type": "application/json",
        "Idempotency-Key": createHash("sha256").update(mail).digest("hex"),
      },
      body: mail,
      signal: AbortSignal.timeout(8000),
    });
    if (!sent.ok || !(await sent.json()).id) return reply(502, failure);
    return reply(200, `Thanks! We received your ${plan} request. You can return to Clawtrate.`);
  } catch {
    return reply(502, failure);
  }
}
