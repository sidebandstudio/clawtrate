// What the Keychain reopen check counts in the chat on screen: the person's and the bot's message
// bodies, every one of them. Never the whole transcript, which also holds the task's title, and a
// task made without one is named after its first message. The bodies are selected by themselves:
// a chat drawn from a saved view keeps no message ids, so its bodies have no message unit around
// them.

/** Every person's and bot's message body in a chat, whether or not a message unit holds it. */
export const MESSAGE_BODIES = '.msg[data-role="user"], .msg[data-role="assistant"]';

/** How many times `words` appear across `texts`: every match in every body counts. */
export const timesAcross = (texts: readonly string[], words: string): number =>
  texts.reduce((sum, text) => sum + text.split(words).length - 1, 0);
