import {
  botIdFromSessionKey,
  ClawtrateClient,
  createStore,
  gatewayStamp,
  initialState,
  MAX_SNIPPET_CHARS,
  MESSAGE_SEARCH_LIMIT,
  parseBridgeCommand,
  type BridgeCommand,
  type BridgeResultFor,
  type ClawtrateHost,
  type MessageSearch,
} from "@clawtrate/core";
import { createDrafts } from "./drafts.ts";
import { sampleJob, sampleMessage, sampleState } from "./sample-bot-data.ts";

export const SAMPLE_READ_ONLY =
  "Sample bots can't be changed. Connect your gateway to make your own.";
export const SAMPLE_REPLY =
  "I'm a sample bot, so I can't do real work here. Connect your OpenClaw gateway and a bot of your own will take this on.";
const SAMPLE_HISTORY_ITEMS = 100;

const unavailable = (): never => {
  throw new Error(SAMPLE_READ_ONLY);
};

const host: ClawtrateHost = {
  client: { displayName: "Clawtrate iPhone", version: "", platform: "ios" },
  storage: {
    get: async () => null,
    set: async () => {},
    delete: async () => {},
  },
  createWebSocket: unavailable,
  signer: { loadIdentity: unavailable, sign: unavailable },
};

/** Profile reads that use the client directly, with no files or model configured. */
class SampleClient extends ClawtrateClient {
  // Every sample chat is already loaded. The gateway client only keeps a few
  // transcripts open at once, and looks up names by the gateway's address.
  override readonly store = createStore(initialState);

  override async refreshProfileBot() {}
  override async readProfileSettings() {
    const empty = { text: "", cut: false };
    return { model: empty, hasOwnModel: false, fast: null, gatewayFast: null, effort: empty };
  }
  override async readProfileInstruction() {
    return null;
  }
  override async readProfileSkills() {
    return { rows: [], truncated: false };
  }
}

let visits = 0;

/** One visit owns its own state and drafts, with no real gateway host or storage. */
export function createSampleBots(now = Date.now, rowProof = false) {
  const client = new SampleClient(host, { readOnly: true });
  client.store.set(sampleState(now(), ++visits, rowProof));
  const drafts = createDrafts(host.storage, client.store);
  let message = 0;
  let left = false;

  const search = (query: string, botId: string | null): MessageSearch => {
    const hits: MessageSearch["hits"] = [];
    const titles: MessageSearch["titles"] = {};
    const needle = query.toLowerCase();
    const { tasksByBot, transcripts } = client.state;
    for (const [id, tasks] of Object.entries(tasksByBot)) {
      if (botId !== null && botId !== id) continue;
      for (const task of tasks) {
        for (const item of transcripts[task.key]!.items) {
          if (item.role === "system") continue;
          const block = item.blocks.find((entry) => entry.kind === "text");
          if (!block) continue;
          const index = block.text.toLowerCase().indexOf(needle);
          if (index === -1) continue;
          titles[task.key] = task.title;
          const start = Math.max(0, index - 80);
          hits.push({
            sessionKey: task.key,
            sessionId: null,
            messageId: item.id,
            botId: id,
            role: item.role,
            timestamp: item.timestamp,
            snippet: block.text.slice(start, start + MAX_SNIPPET_CHARS),
          });
        }
      }
    }
    hits.sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0));
    return {
      hits: hits.slice(0, MESSAGE_SEARCH_LIMIT),
      titles,
      truncated: hits.length > MESSAGE_SEARCH_LIMIT,
      indexing: false,
      archivedExcluded: 0,
    };
  };

  function apply(command: BridgeCommand) {
    if (left) return unavailable();
    // This allowlist never forwards a command to core's gateway methods.
    switch (command.type) {
      case "openSession":
      case "closeSession":
      case "reloadSession":
      case "refreshRoutines":
      case "retry":
        return;
      case "sendMessage": {
        const { key, text, attachmentIds, replyToId } = command;
        const transcript = client.state.transcripts[key];
        if (!transcript || attachmentIds?.length || replyToId) return unavailable();
        const words = text.trim();
        if (!words) throw new Error("Write a message first.");
        const at = now();
        const id = `${key}:message-${++message}`;
        const items = [
          ...transcript.items.slice(-(SAMPLE_HISTORY_ITEMS - 2)),
          sampleMessage(id, "user", words, at),
          sampleMessage(`${id}:reply`, "assistant", SAMPLE_REPLY, at),
        ];
        const listedAs = { updatedAt: at, preview: SAMPLE_REPLY };
        const botId = botIdFromSessionKey(key)!;
        client.store.update((state) => ({
          ...state,
          // As a gateway lists a task after its reply, so Home and the task list show it.
          tasksByBot: {
            ...state.tasksByBot,
            [botId]: state.tasksByBot[botId]!.map((task) =>
              task.key === key ? { ...task, ...listedAs } : task,
            ).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.key.localeCompare(b.key)),
          },
          transcripts: { ...state.transcripts, [key]: { ...transcript, items, listedAs } },
        }));
        return { messageId: id };
      }
      case "readBotJob":
        return { job: sampleJob(command.botId), stamp: gatewayStamp(client.state.connection) };
      case "listArchived":
        return { tasks: [], more: false };
      case "listTaskFiles":
        return {
          key: command.key,
          root: null,
          folder: { kind: "unknown", sameAsWorkspace: false },
          gitCheckout: null,
          files: [],
          omitted: 0,
          checkedAt: now(),
        } satisfies BridgeResultFor<typeof command>;
      case "listWorkspace":
        return {
          botId: command.botId,
          path: command.path,
          entries: [],
          totalEntries: 0,
          offset: command.offset,
          nextOffset: command.offset,
          checkedAt: now(),
          missing: false,
        } satisfies BridgeResultFor<typeof command>;
      case "listMemory":
        return { files: [], notesError: null, truncated: false };
      case "readMemory":
        return { path: command.path, hash: null, modifiedAt: null, content: "" };
      case "readStepRaw":
      case "readRunRaw":
        return null;
      case "searchMessages":
        return search(command.query, command.botId);
      case "readUsage":
      case "readUsageLimits":
        throw new Error("Unsupported method");
      default:
        return unavailable();
    }
  }

  return {
    client,
    drafts,
    storage: host.storage,
    async send<C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> {
      return apply(parseBridgeCommand(command)) as BridgeResultFor<C>;
    },
    leave() {
      left = true;
      void drafts.forget();
      client.store.set(initialState);
    },
  };
}
