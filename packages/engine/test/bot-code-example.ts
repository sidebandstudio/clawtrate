/**
 * One bot's code in a notification (#6376), worked out apart from the engine: the first 22
 * characters of base64url(SHA-256("clawtrate-bot-code-1:" + auth + ":" + engineId + ":" + botId)).
 * The engine makes this code and the iPhone app has to find the bot by it, so the tests of both
 * read it here. `auth` is the published one of RFC 8291's example, and nobody's.
 */
export const BOT_CODE_EXAMPLE = {
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  engineId: "3f0c2b9e-5d14-4a67-8b21-9e7d6c5a4f30",
  botId: "ada",
  code: "3_cnHevGmBIt8Uj4iOMnFV",
} as const;
