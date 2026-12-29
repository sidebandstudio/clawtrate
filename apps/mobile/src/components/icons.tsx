// The app's icons are the system's own symbols, drawn by iOS at the weight of the text beside
// them, larger with Dynamic Type and heavier with Bold Text. Drawings with no symbol of the
// same meaning, a bot's picture and the Clawtrate mark, stay SVG in their own components.

import type { ActionIcon } from "@clawtrate/core";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useWindowDimensions } from "react-native";

type IconProps = { color: string; size?: number };
type SymbolName = Extract<SymbolViewProps["name"], string>;

// A 16-point icon in a 44-point button still fits at twice the size, as the headers' text stops.
const MOST_SCALE = 2;

function SystemIcon({ name, color, size = 16 }: IconProps & { name: SymbolName }) {
  const { fontScale } = useWindowDimensions();
  return (
    <SymbolView
      name={name}
      tintColor={color}
      size={size * Math.min(fontScale, MOST_SCALE)}
      // No weight: the symbol is regular, and iOS draws it heavier itself with Bold Text on.
      scale="medium"
    />
  );
}

export const BackIcon = (props: IconProps) => <SystemIcon name="chevron.left" {...props} />;
export const ChevronIcon = (props: IconProps) => <SystemIcon name="chevron.right" {...props} />;
export const ChevronDownIcon = (props: IconProps) => <SystemIcon name="chevron.down" {...props} />;
export const ChevronUpIcon = (props: IconProps) => <SystemIcon name="chevron.up" {...props} />;
export const CheckIcon = (props: IconProps) => <SystemIcon name="checkmark" {...props} />;
export const CloseIcon = (props: IconProps) => <SystemIcon name="xmark" {...props} />;
export const CopyIcon = (props: IconProps) => <SystemIcon name="doc.on.doc" {...props} />;
export const FileIcon = (props: IconProps) => <SystemIcon name="doc" {...props} />;
export const FolderIcon = (props: IconProps) => <SystemIcon name="folder" {...props} />;
export const ArrowUpIcon = (props: IconProps) => <SystemIcon name="arrow.up" {...props} />;
export const AppsIcon = (props: IconProps) => <SystemIcon name="square.grid.2x2" {...props} />;
export const ClockIcon = (props: IconProps) => <SystemIcon name="clock" {...props} />;
export const HouseIcon = (props: IconProps) => <SystemIcon name="house" {...props} />;
export const SortIcon = (props: IconProps) => (
  <SystemIcon name="line.3.horizontal.decrease" {...props} />
);
export const SidebarIcon = (props: IconProps) => <SystemIcon name="sidebar.left" {...props} />;
export const MoreIcon = (props: IconProps) => <SystemIcon name="ellipsis" {...props} />;
export const ShareIcon = (props: IconProps) => <SystemIcon name="square.and.arrow.up" {...props} />;
export const HandleIcon = (props: IconProps) => <SystemIcon name="line.3.horizontal" {...props} />;
export const ComposeIcon = (props: IconProps) => <SystemIcon name="square.and.pencil" {...props} />;
export const PencilIcon = (props: IconProps) => <SystemIcon name="pencil" {...props} />;
export const PinIcon = (props: IconProps) => <SystemIcon name="pin" {...props} />;
export const PlusIcon = (props: IconProps) => <SystemIcon name="plus" {...props} />;
export const LinkIcon = (props: IconProps) => <SystemIcon name="link" {...props} />;
export const WarnIcon = (props: IconProps) => (
  <SystemIcon name="exclamationmark.triangle" {...props} />
);
export const SearchIcon = (props: IconProps) => <SystemIcon name="magnifyingglass" {...props} />;
export const SettingsIcon = (props: IconProps) => (
  <SystemIcon name="slider.horizontal.3" {...props} />
);
export const EyeIcon = (props: IconProps) => <SystemIcon name="eye" {...props} />;
export const StarIcon = (props: IconProps) => <SystemIcon name="star.fill" {...props} />;
/** A task's settle circle: open, or filled with a check once settled. */
export const SettleIcon = ({
  checked = false,
  size = 20,
  ...props
}: IconProps & { checked?: boolean }) => (
  <SystemIcon name={checked ? "checkmark.circle.fill" : "circle"} size={size} {...props} />
);

const KIND_SYMBOLS: Record<ActionIcon, SymbolName> = {
  read: "doc.text",
  list: "folder",
  write: "pencil",
  memory: "bookmark",
  recall: "text.magnifyingglass",
  command: "apple.terminal",
  search: "magnifyingglass",
  web: "globe",
  window: "macwindow",
  screen: "display",
  clock: "clock",
  tasks: "square.on.square",
  helpers: "person.2",
  question: "questionmark.circle",
  plan: "checklist",
  image: "photo",
  film: "film",
  note: "music.note",
  wave: "waveform",
  message: "message",
  plug: "powerplug",
  tool: "wrench.and.screwdriver",
};

/** An action's kind, as the desktop's card draws it (`KindIcon`). */
export const KindIcon = ({ icon, ...props }: IconProps & { icon: ActionIcon }) => (
  <SystemIcon name={KIND_SYMBOLS[icon]} {...props} />
);
