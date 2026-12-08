// The accounts a screen reads are the shell's subscriptions and agents: reading them again is a
// look at the agents' programs, whose answer reaches the screens with the next shell.
import type { Handlers } from "../session.ts";

export const ACCOUNT_COMMANDS = {
  async refreshAccounts(_command, { client }) {
    await client.call("agents.look", {});
  },
  async findAccounts(_command, { client }) {
    await client.call("agents.look", {});
  },
} satisfies Handlers;
