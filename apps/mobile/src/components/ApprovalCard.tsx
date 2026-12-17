import {
  approvalHeadline,
  decisionRefusal,
  type ApprovalCard as Approval,
  type Bot,
  type GatewayStamp,
} from "@clawtrate/core";
import * as Haptics from "expo-haptics";
import { useRef, useState } from "react";
import { View } from "react-native";
import { resolvedView, sendableDecisions } from "../../../../packages/ui/src/cards/model.ts";
import { refusalWords, sendWait } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH } from "../theme/index.ts";
import { RequestFrame } from "./QuestionCard.tsx";
import { Button, Txt } from "./ui.tsx";

export function ApprovalCard({
  card,
  bot,
  taskKey,
  opened,
  enabled,
}: {
  card: Approval;
  bot: Bot;
  taskKey: string;
  opened: GatewayStamp;
  enabled: boolean;
}) {
  const { client, send, redact } = useRuntime();
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const [busy, setBusy] = useState<"allow-once" | "deny" | null>(null);
  const prompt = card.plugin?.title ?? "";
  const headline = card.action ? approvalHeadline(card.action, prompt) : null;
  const title = redact(headline?.words ?? prompt);
  const call = headline && redact(headline.call);
  const callText = call && (
    <Txt testID="approval-call" size={S["text-sm"]} style={{ fontFamily: FONTS.mono }}>
      {call}
    </Txt>
  );
  if (card.status !== "pending") {
    const { tag } = resolvedView(card, [bot], bot, undefined);
    return (
      <RequestFrame
        testID="approval-folded"
        folded
        label={[`${tag}. ${title}`, call].filter(Boolean).join(". ")}
      >
        <Txt size={S["text-sm"]} weight="medium">
          {tag}
        </Txt>
        <Txt color="text-muted">{title}</Txt>
        {callText}
      </RequestFrame>
    );
  }

  const decisions = sendableDecisions(card, false);
  const decide = async (decision: "allow-once" | "deny") => {
    const state = client.store.get();
    if (
      !enabled ||
      pending.current ||
      !state.connection.canApprove ||
      sendWait(opened, state) !== null
    )
      return;
    if (!decisions.has(decision) || decisionRefusal(card, decision) !== null) return;
    pending.current = true;
    setBusy(decision);
    setError(null);
    try {
      await send({
        type: "resolveApproval",
        key: taskKey,
        approvalId: card.id,
        decision,
        expiresInDays: null,
        shownDigest: null,
      });
      void Haptics.notificationAsync(
        decision === "deny"
          ? Haptics.NotificationFeedbackType.Warning
          : Haptics.NotificationFeedbackType.Success,
      ).catch(() => {});
    } catch (reason) {
      setError(refusalWords(reason, redact));
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };
  return (
    <RequestFrame testID="approval-card">
      <Txt size={S["text-sm"]} weight="medium" color="warn">
        {redact(`Approval · ${bot.name}`)}
      </Txt>
      <Txt testID="approval-title" accessibilityRole="header" weight="strong" size={S["text-lg"]}>
        {title}
      </Txt>
      {callText}
      {card.action?.reason && (
        <Txt testID="approval-reason" size={S["text-sm"]} color="text-muted">
          {redact(card.action.reason)}
        </Txt>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
        {decisions.has("allow-once") && (
          <Button
            testID="approval-approve"
            label="Approve"
            style={{ minHeight: TOUCH.taskRow }}
            variant="primary"
            disabled={!enabled || busy !== null}
            busy={busy === "allow-once"}
            onPress={() => void decide("allow-once")}
          />
        )}
        <Button
          testID="approval-deny"
          label="Deny"
          style={{ minHeight: TOUCH.taskRow }}
          disabled={!enabled || busy !== null}
          busy={busy === "deny"}
          onPress={() => void decide("deny")}
        />
      </View>
      {error && (
        <Txt accessibilityRole="alert" size={S["text-sm"]} color="danger">
          {error}
        </Txt>
      )}
    </RequestFrame>
  );
}
