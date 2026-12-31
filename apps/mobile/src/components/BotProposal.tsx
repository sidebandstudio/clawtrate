// A new bot the bot suggested (`bot-proposed`), as the desktop's `BotProposal` draws it, in its words
// (`bot-proposal-words.ts`): the name and the job with Set it up, which opens New bot filled in. Nothing
// is made here. Once a bot was made from it, by Create on any device, the card says so with Open.
import { botMainConversationKey } from "@clawtrate/core";
import { useContext } from "react";
import { useWindowDimensions, View } from "react-native";
import { BOT_PROPOSAL_WORDS as W } from "../../../../packages/ui/src/bots/bot-proposal-words.ts";
import type { SuggestedBot } from "../../../../packages/ui/src/bots/first-request.ts";
import { OPEN } from "../../../../packages/ui/src/bots/line-words.ts";
import { suggestedBotWords } from "../../../../packages/ui/src/engine-lines.ts";
import { unmarkedChangeWords } from "../../../../packages/ui/src/others-chat-words.ts";
import { makesBots } from "../../../../packages/ui/src/whose.ts";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { ThreadLinksContext } from "../thread-links.ts";
import { S, stacked, useTheme } from "../theme/index.ts";
import type { ChatRow } from "../transcript.ts";
import { CheckIcon } from "./icons.tsx";
import { RequestFrame } from "./QuestionCard.tsx";
import { Button, Txt } from "./ui.tsx";

export type SetUpBot = (suggested: Pick<SuggestedBot, "name" | "job" | "proposal">) => void;

export function BotProposal({
  row: { line, messageId },
  setUp,
}: {
  row: Extract<ChatRow, { kind: "bot-proposal" }>;
  /** Opens New bot filled in; not in a chat this person can't write in. */
  setUp: SetUpBot | undefined;
}) {
  const { redact } = useRuntime();
  const state = useClawtrateState();
  const links = useContext(ThreadLinksContext);
  const { c } = useTheme();
  const stack = stacked(useWindowDimensions().fontScale);
  const { connection, bots } = state;
  const { receipt } = line;
  if (receipt !== null) {
    const made = bots.find((each) => each.id === receipt.botId);
    return (
      <RequestFrame testID="bot-proposal">
        <View
          style={{
            flexDirection: stack ? "column" : "row",
            alignItems: stack ? "flex-start" : "center",
            gap: S["space-2"],
          }}
        >
          <CheckIcon color={c.text} />
          {/* Removed since, or still being made: only that it was made is known. */}
          <Txt style={!stack && { flex: 1 }}>
            {redact(made ? W.ready(made.name) : suggestedBotWords(line))}
          </Txt>
          {made && links && (
            <Button
              testID="bot-proposal-open"
              label={OPEN}
              spoken={`Open ${redact(made.name)}`}
              small
              onPress={() =>
                links.open({
                  gateway: connection.gatewayId ?? "",
                  key: botMainConversationKey(made.id, state.tasksByBot[made.id]),
                })
              }
            />
          )}
        </View>
      </RequestFrame>
    );
  }
  // New bot shows what the card shows, with any credential this phone holds scrubbed out.
  const name = redact(line.name);
  const job = redact(line.job);
  const may = connection.canManage && makesBots(state);
  return (
    <RequestFrame testID="bot-proposal">
      <Txt weight="strong" size={S["text-lg"]} accessibilityRole="header">
        {W.title(name)}
      </Txt>
      <Txt testID="bot-proposal-job">{job}</Txt>
      {!may ? (
        <Txt testID="bot-proposal-note" color="text-muted">
          {connection.onlyReads ? unmarkedChangeWords(connection) : W.notYours}
        </Txt>
      ) : (
        setUp &&
        messageId !== undefined && (
          <Button
            testID="bot-proposal-set-up"
            label={W.setUp}
            variant="primary"
            disabled={connection.status !== "connected"}
            onPress={() =>
              setUp({ name, job, proposal: { messageId, proposalId: line.proposalId } })
            }
          />
        )
      )}
    </RequestFrame>
  );
}
