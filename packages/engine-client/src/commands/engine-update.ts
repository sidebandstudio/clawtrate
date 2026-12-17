// The engine's own update, from the screens that show `engineUpdate`: the flow is the client's
// (`engine-update.ts`), and each command only starts or ends a step of it.
import type { Handlers } from "../session.ts";

export const ENGINE_UPDATE_COMMANDS = {
  async checkEngineUpdate(_command, { client }) {
    client.engineUpdate.check();
  },
  async updateEngine({ now }, { client }) {
    client.engineUpdate.update(now === true);
  },
  async dismissEngineUpdate(_command, { client }) {
    client.engineUpdate.dismiss();
  },
} satisfies Handlers;
