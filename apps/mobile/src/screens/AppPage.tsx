// One app, whole: its page under a slim bar with Back, Edit with its bot and a menu, and above it a
// design its bot proposes. The page is `AppFrame`'s and stays mounted through a fold.

import type { AppSummary, ClawtrateState } from "@clawtrate/core";
import { View } from "react-native";
import type { AppActions } from "../app-actions.ts";
import { AppFrame } from "../components/AppFrame.tsx";
import { ChatMenuButton } from "../components/ChatMenuButton.tsx";
import { ComposeIcon } from "../components/icons.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { BackButton } from "../components/Top.tsx";
import { Name, RoundButton } from "../components/ui.tsx";
import { useFoldedVerticalBar, useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { appRights, APPS_WORDS as W } from "../presentation/apps.ts";
import type { ChatMenu, ChatMenuChoice } from "../presentation/chat-menu.ts";
import { barAction, barBack, type BarAction } from "../presentation/vertical-bar.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";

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
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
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
  const rows = [
    ...(use
      ? [
          {
            id: "app-pin" as const,
            label: pinned ? W.unpin : W.pin,
            symbol: pinned ? "pin.slash" : "pin",
            onPress: () => actions.pin(app),
          },
        ]
      : []),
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
  const menu: ChatMenu = {
    offer: state.connection.target,
    rows: rows.map(({ label, onPress: _press, ...row }) => ({ ...row, title: label })),
  };
  const choose = ({ id }: Pick<ChatMenuChoice, "id">) =>
    rows.find((row) => row.id === id)?.onPress();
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
            ...(rows.length
              ? [{ id: "app-more", label: W.more, symbol: "ellipsis.circle", menu: rows }]
              : []),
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
            ...(rows.length
              ? [
                  {
                    id: "app-more",
                    symbol: "ellipsis",
                    title: W.more,
                    group: "leading" as const,
                    enabled: true,
                    menu,
                    choose,
                  },
                ]
              : []),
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
          {!vertical && rows.length > 0 && (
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
      <View style={{ flex: 1 }}>
        <AppFrame state={state} app={app} />
      </View>
    </ScreenFrame>
  );
}
