// The system's action sheet, one for the whole app. iOS shows one at a time, and
// `dismissActionSheet` closes whichever is up, so on iPhone Duo unfolded the task list's sheet and
// the chat's would close each other's. Each sheet is opened for an owner, and only that owner puts
// it away; a newer sheet takes an older one's place, whose choice then never comes.

import { ActionSheetIOS, type ActionSheetIOSOptions } from "react-native";

let current: { owner: object } | null = null;

/** Show a sheet for `owner`; `chosen` hears its choice, unless another sheet took its place. */
export function showSheet(
  owner: object,
  options: ActionSheetIOSOptions,
  chosen: (index: number) => void,
): void {
  if (current) ActionSheetIOS.dismissActionSheet();
  const shown = { owner };
  current = shown;
  ActionSheetIOS.showActionSheetWithOptions(options, (index) => {
    if (current !== shown) return;
    current = null;
    chosen(index);
  });
}

/** Put away `owner`'s sheet, if it is the one up; another owner's stays. */
export function dismissSheet(owner: object): void {
  if (current?.owner !== owner) return;
  current = null;
  ActionSheetIOS.dismissActionSheet();
}
