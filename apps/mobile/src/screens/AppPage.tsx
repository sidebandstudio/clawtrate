// One app, whole: its page under a slim bar with Back, Edit with its bot and a menu, and above it a
// design its bot proposes. The page is `AppFrame`'s and stays mounted through a fold.

import { gatewayStamp, type AppSummary, type ClawtrateState } from "@clawtrate/core";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import { useWindowDimensions, View } from "react-native";
import type { AppActions } from "../app-actions.ts";
import { ChatBackdrop } from "../components/ChatBackdrop.tsx";
import { ChatMenuButton } from "../components/ChatMenuButton.tsx";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { ComposeIcon } from "../components/icons.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { BackButton } from "../components/Top.tsx";
import { Button, Name, RoundButton, Txt } from "../components/ui.tsx";
import { useFoldedVerticalBar, useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { appRights, APPS_WORDS as W } from "../presentation/apps.ts";
import type { ChatMenu, ChatMenuChoice } from "../presentation/chat-menu.ts";
import { barAction, barBack, type BarAction } from "../presentation/vertical-bar.ts";
import { AppSlot } from "../components/AppPages.tsx";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";

// The page host is large, and evaluated only once an app opens.
const AppFrame = lazy(() => import("../components/AppFrame.tsx"));

export function AppPage({
  state,
  app,
  pane,
  actions,
  covered,
  onBack,
  backLabel,
  barActions = [],
  onEdit,
  onAccess,
  onHistory,
}: {
  state: ClawtrateState;
  app: AppSummary;
  pane?: "detail" | undefined;
  actions: AppActions;
  covered: boolean;
  /** Absent beside the list the app was opened from. */
  onBack: (() => void) | undefined;
  backLabel: string;
  /** The open Duo's own items for the vertical bar while the app holds it. */
  barActions?: BarAction[] | undefined;
  onEdit: () => void;
  onAccess: () => void;
  onHistory: (page: typeof W.designs | typeof W.activity, previewing: boolean) => void;
}) {
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const { client, send, redact } = useRuntime();
  const navBar = useNavBar();
  // On the folded Duo iOS draws the system bar's items in the vertical bar: the rail is there
  // either way, and the page keeps clear of it.
  const folded = useFoldedVerticalBar();
  const vertical = useVerticalBar(!covered && !navBar);
  const name = redact(app.name);
  const bot = state.bots.find((each) => each.id === app.botId);
  const { use, manage } = appRights(state);
  const edit = use && bot && !bot.cantChat ? W.editWith(redact(bot.name)) : null;
  const pinned = app.pinnedAt !== null;
  // The order of recent apps follows; one that doesn't get there is no loss.
  useEffect(() => {
    if (use)
      void send({
        type: "openedApp",
        appId: app.id,
        stamp: gatewayStamp(client.store.get().connection),
      }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once each time it opens
  }, [app.id]);
  const [preview, setPreview] = useState<number | null>(null);
  // Using an earlier design can leave the proposal waiting.
  useLayoutEffect(() => setPreview(null), [app.version]);
  const trying = preview !== null && preview === app.proposed;
  // The system bar reports a menu position. Keep both positions even when neither is offered.
  const rows = [
    {
      id: "app-pin" as const,
      label: W.pin,
      symbol: "pin",
      hidden: !use || pinned,
      onPress: () => actions.pin(app),
    },
    {
      id: "app-unpin" as const,
      label: W.unpin,
      symbol: "pin.slash",
      hidden: !use || !pinned,
      onPress: () => actions.pin(app),
    },
    {
      id: "app-designs" as const,
      label: W.designs,
      symbol: "paintpalette",
      onPress: () => onHistory(W.designs, trying),
    },
    {
      id: "app-activity" as const,
      label: W.activity,
      symbol: "clock.arrow.circlepath",
      onPress: () => onHistory(W.activity, trying),
    },
    ...(manage
      ? [
          {
            id: "app-rename" as const,
            label: W.rename,
            symbol: "pencil",
            onPress: () => actions.rename(app),
          },
          { id: "app-who" as const, label: W.who, symbol: "person.2", onPress: onAccess },
          {
            id: "app-delete" as const,
            label: W.delete,
            symbol: "trash",
            destructive: true as const,
            onPress: () => actions.remove(app),
          },
        ]
      : []),
  ];
  const visible = rows.filter((row) => !("hidden" in row && row.hidden));
  const menu: ChatMenu = {
    offer: state.connection.target,
    rows: visible.map(({ label, onPress: _press, ...row }) => ({ ...row, title: label })),
  };
  const choose = ({ id }: Pick<ChatMenuChoice, "id">) =>
    visible.find((row) => row.id === id)?.onPress();
  return (
    <ScreenFrame
      top={!navBar}
      bottom={false}
      rail={folded || !!pane}
      pane={pane}
      style={{ flex: 1, backgroundColor: c.bg }}
      testID="app-screen"
    >
      {navBar && (
        <NavBar
          title={name}
          items={[
            ...(edit
              ? [
                  {
                    id: "app-edit",
                    label: W.edit,
                    spoken: edit,
                    symbol: "square.and.pencil",
                    onPress: onEdit,
                  },
                ]
              : []),
            { id: "app-more", label: W.more, symbol: "ellipsis.circle", menu: rows },
          ]}
        />
      )}
      {vertical && (
        <VerticalBar
          actions={[
            ...(barActions.length ? barActions : onBack ? [barBack(backLabel, onBack)] : []),
            ...(edit
              ? [
                  barAction("app-edit", "square.and.pencil", W.edit, "pinned", onEdit, {
                    label: edit,
                  }),
                ]
              : []),
            {
              id: "app-more",
              symbol: "ellipsis",
              title: W.more,
              group: "leading" as const,
              enabled: true,
              menu,
              choose,
            },
          ]}
        />
      )}
      {!navBar && (
        <ClockRow
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: S["space-3"],
            paddingHorizontal: S["space-4"],
            paddingVertical: S["space-3"],
          }}
        >
          {onBack && (!vertical || barActions.length > 0) && (
            <BackButton label={backLabel} onPress={onBack} />
          )}
          <Name
            accessibilityRole="header"
            size={TOUCH.bodyText}
            weight="medium"
            testID="app-title"
            numberOfLines={1}
            style={{ flex: 1 }}
          >
            {name}
          </Name>
          {!vertical && edit && (
            <RoundButton label={edit} testID="app-edit" onPress={onEdit}>
              <ComposeIcon color={c.text} />
            </RoundButton>
          )}
          {!vertical && (
            <ChatMenuButton
              round
              buttonId="app-more"
              buttonLabel={W.more}
              tint={c.text}
              focus={false}
              menu={menu}
              onChoose={({ nativeEvent }) => choose(nativeEvent)}
              style={{ width: 44, height: 44 }}
            />
          )}
        </ClockRow>
      )}
      {!app.botId && (
        <Txt
          color="text-muted"
          size={14}
          style={{ textAlign: "center", paddingVertical: S["space-2"] }}
        >
          {W.botDeleted}
        </Txt>
      )}
      {(trying || (manage && app.proposed !== null)) && (
        <View
          testID="app-design"
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: S["space-2"],
            paddingHorizontal: S["space-4"],
            paddingVertical: S["space-2"],
            backgroundColor: c["bg-inset"],
          }}
        >
          <Txt
            weight="medium"
            accessibilityLiveRegion="polite"
            maxFontSizeMultiplier={1.6}
            style={
              trying || stacked(fontScale) ? { width: "100%" } : { flexGrow: 1, flexBasis: 120 }
            }
          >
            {trying ? W.tryingDesign : W.newDesign}
          </Txt>
          <Button
            small
            label={trying ? W.endPreview : W.preview}
            labelProps={{ maxFontSizeMultiplier: 1.6 }}
            testID="app-design-preview"
            onPress={() => setPreview(trying ? null : app.proposed)}
          />
          {manage && (
            <>
              <Button
                small
                labelProps={{ maxFontSizeMultiplier: 1.6 }}
                variant="primary"
                label={W.use}
                testID="app-design-use"
                onPress={() => actions.answerDesign(app, true)}
              />
              <Button
                small
                labelProps={{ maxFontSizeMultiplier: 1.6 }}
                variant="quiet"
                label={W.discard}
                testID="app-design-discard"
                onPress={() => actions.answerDesign(app, false)}
              />
            </>
          )}
        </View>
      )}
      <KeyboardPadding automaticOffset style={{ flex: 1 }}>
        <View style={{ flex: 1 }}>
          <Suspense fallback={null}>
            {/* Under a design being tried, so what is half typed in it is still there after. */}
            <View
              style={{ flex: 1 }}
              accessibilityElementsHidden={trying}
              pointerEvents={trying ? "none" : "auto"}
            >
              <AppSlot key={app.id} app={app} covered={covered} />
            </View>
            {trying && (
              <View
                testID="app-trial"
                style={{
                  ...{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
                  backgroundColor: c.bg,
                }}
              >
                <AppFrame trial appId={app.id} title={name} version={preview} />
              </View>
            )}
          </Suspense>
          {!navBar && (
            <View pointerEvents="none" style={{ position: "absolute", top: 0, left: 0, right: 0 }}>
              <ChatBackdrop />
            </View>
          )}
        </View>
      </KeyboardPadding>
    </ScreenFrame>
  );
}
