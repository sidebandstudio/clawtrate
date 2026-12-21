// A task's name (#750, #1673). Every task gets one, whatever the gateway's models do. The device
// that sends a task's first message with text runs one chain, and each step has its own bound:
// 1. The gateway's title call, `sessions.title.prepare` (scope `operator.write`). It is a one-off
//    call with the title instruction and the message. It has no tools and no session of its own,
//    and it leaves nothing behind. The gateway answers with the small model of the bot's own
//    provider, or with a utility model set on the gateway. It answers `null` when that small model
//    is the bot's model itself, when the provider has none, and when the call fails or gives no
//    text. The call is tried `TITLE_ATTEMPTS` times, then once naming another model of the bot's
//    own provider, so the small model is not the bot's model. Then, for a bot on OpenAI or
//    Anthropic, the other of the two when the person connected it (`namingCalls`): no route sends
//    a bot's words to a provider that rule doesn't allow.
// 2. On a bot that runs on Codex with a ChatGPT sign-in, the gateway's title call answers nothing:
//    Codex refuses the call's token limit on that sign-in. An admin connection sets
//    `agents.defaults.models["openai/gpt-6-luna"].agentRuntime.id = "openclaw"` once
//    (`repairNaming`), then the title call is asked again. The write is skipped when the person
//    set a naming model of their own.
// 3. Last, the floor: a name made from the first message's opening words with no model
//    (`plainTaskName`), when the row is drawn. It is stored nowhere, so a model's name, kept in
//    the task's `autoLabel`, is still wanted for it, after a restart too.
// Only a name a model wrote is kept, in `autoLabel`, so every device running Clawtrate shows it. A
// name the person or the bot gave (`label`) always comes first, and nothing automatic replaces it.
//
// "Regenerate name" (`regenerateTaskName`) runs steps 1 and 2 on the conversation so far, on a
// task Clawtrate made. Its rule
// for a name that already fits, its single try per route, its bounds on the source, and its one
// short reason on failure follow T3 Code's thread titles (`ThreadTitleRegenerationService.ts`,
// `threadTitleContext.ts`; MIT, Copyright (c) 2025 T3 Tools Inc.).

/** What a Regenerate did; the reason of a failure is one short sentence a person reads once. */
export type TaskNameOutcome =
  | { status: "renamed"; name: string }
  | { status: "unchanged"; name: string }
  | { status: "failed"; reason: string };

/** The reasons a Regenerate fails, as a person reads them. */
export const REGENERATE_FAILED = {
  empty: "This task has no messages to name it from yet.",
  noModel: "The bot's model didn't write a name.",
  history: "The task's conversation couldn't be read.",
  reset: "The task was reset while its name was made.",
  renamed: "The task was renamed while its name was made.",
  notSaved: "The name couldn't be saved.",
} as const;
