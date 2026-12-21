// Get help on the engine (#1649), opened from a failed run's card: the engine's own facts
// (`help.check`, put into words by `@clawtrate/engine-client/help`) in a system list, each check its
// line with its reason and where it came from under it, since a phone has no "i" to hover. Check
// again asks the engine again; it repairs nothing. Closing drops what it found, as the Mac's does.
import type { HelpCheck, HelpSubject } from "@clawtrate/core";
import { HStack, Host, Image, List, Section, Text as UIText, VStack } from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  background,
  font,
  foregroundStyle,
  listRowBackground,
  listStyle,
  scrollContentBackground,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useEffect, type ComponentProps } from "react";
import { Modal } from "react-native";
import { HELP_WORDS, OUTCOME_WORDS } from "../../../../packages/ui/src/help-prompt.ts";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { useSheetAnimation } from "./motion.ts";
import { ScreenFrame } from "./ScreenFrame.tsx";
import { SheetHeader } from "./SheetHeader.tsx";
import { SHEET_TURNS } from "./ui.tsx";

const MARKS: Record<
  HelpCheck["outcome"],
  { symbol: NonNullable<ComponentProps<typeof Image>["systemName"]>; color: ColorToken }
> = {
  ok: { symbol: "checkmark.circle.fill", color: "accent" },
  problem: { symbol: "exclamationmark.triangle.fill", color: "danger" },
  waiting: { symbol: "clock", color: "text-muted" },
  unknown: { symbol: "questionmark.circle", color: "text-muted" },
  note: { symbol: "info.circle", color: "text-muted" },
};

export function HelpSheet({ subject, onClose }: { subject: HelpSubject; onClose: () => void }) {
  const { c, scheme } = useTheme();
  const sheet = useSheetAnimation();
  const { send } = useRuntime();
  const help = useClawtrateState().help ?? null;
  const busy = !help || help.status !== "ready";
  useEffect(() => {
    void send({ type: "helpCheck", subject }).catch(() => {});
    // The subject is the one the sheet opened with: another opens another sheet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [send]);
  const close = () => {
    void send({ type: "helpClose" }).catch(() => {});
    onClose();
  };
  const muted = foregroundStyle(c["text-muted"]);
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      presentationStyle="pageSheet"
      animationType={sheet}
      allowSwipeDismissal
      onRequestClose={close}
    >
      <ScreenFrame
        testID="help-sheet"
        top={false}
        accessibilityViewIsModal
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        <SheetHeader
          id="help"
          bodyID="help-body"
          title={HELP_WORDS.title}
          cancel={{ testID: "help-close", label: "Close", onPress: close }}
          action={{
            testID: "help-check",
            label: HELP_WORDS.checkAgain,
            disabled: busy,
            busy,
            onPress: () => void send({ type: "helpCheck" }).catch(() => {}),
          }}
        />
        <Host testID="help-body" style={{ flex: 1 }} colorScheme={scheme}>
          <List
            modifiers={[
              listStyle("insetGrouped"),
              scrollContentBackground("hidden"),
              background(c.bg),
              tint(c.accent),
            ]}
          >
            <Section
              header={<UIText modifiers={[muted]}>{HELP_WORDS.engineLead}</UIText>}
              footer={
                busy ? (
                  <UIText testID="help-status" modifiers={[muted]}>
                    {HELP_WORDS.checking}
                  </UIText>
                ) : undefined
              }
              modifiers={[listRowBackground(c["bg-bubble"])]}
            >
              {(help?.checks ?? []).map((check, index) => {
                const mark = MARKS[check.outcome];
                const from = HELP_WORDS.from(check.source);
                return (
                  <HStack
                    // The engine checks each of its programs under one id.
                    key={`${check.id}:${index}`}
                    testID={`help-${check.id}`}
                    alignment="top"
                    spacing={12}
                    modifiers={[
                      accessibilityElement("ignore"),
                      accessibilityLabel(
                        `${OUTCOME_WORDS[check.outcome]}: ${check.line} ${check.reason} ${from}`,
                      ),
                    ]}
                  >
                    <Image systemName={mark.symbol} color={c[mark.color]} />
                    <VStack alignment="leading" spacing={2}>
                      <UIText modifiers={[foregroundStyle(c.text)]}>{check.line}</UIText>
                      <UIText modifiers={[font({ textStyle: "subheadline" }), muted]}>
                        {check.reason}
                      </UIText>
                      <UIText modifiers={[font({ textStyle: "footnote" }), muted]}>{from}</UIText>
                    </VStack>
                  </HStack>
                );
              })}
            </Section>
          </List>
        </Host>
      </ScreenFrame>
    </Modal>
  );
}
