// Line icons drawn for this app: a 16px grid and a 1.6px round stroke. Settings' list draws its own on
// a 24px grid with a finer stroke; those marked Lucide are its icons, unchanged (tools/credits).

import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function Icon({ children, className, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      className={className ? `icon ${className}` : "icon"}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

/** An icon of Settings' list, on a 24px grid (app.css draws its stroke). */
function Icon24({ className, ...props }: IconProps) {
  return (
    <Icon
      viewBox="0 0 24 24"
      className={className ? `icon-24 ${className}` : "icon-24"}
      strokeWidth={1.82}
      {...props}
    />
  );
}

export const PanelIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2" y="2.75" width="12" height="10.5" rx="2.5" />
    <path d="M10 2.75v10.5" />
  </Icon>
);

export const ChevronIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="m6 3.5 4.5 4.5L6 12.5" />
  </Icon>
);

export const CopyIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="5.25" y="5.25" width="8" height="8" rx="2" />
    <path d="M10.75 5.25V4a1.25 1.25 0 0 0-1.25-1.25H4A1.25 1.25 0 0 0 2.75 4v5.5A1.25 1.25 0 0 0 4 10.75h1.25" />
  </Icon>
);

export const CheckIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="m3.25 8.5 3 3 6.5-7" />
  </Icon>
);

export const EyeIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8Z" />
    <circle cx="8" cy="8" r="1.9" />
  </Icon>
);

export const CloseIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="m4 4 8 8M12 4l-8 8" />
  </Icon>
);

export const BackIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10 3.5 5.5 8l4.5 4.5" />
  </Icon>
);

export const ArrowLeftIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12.75 8H3.5M7.25 4.25 3.5 8l3.75 3.75" />
  </Icon>
);

export const ArrowDownIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 3.25v9.25M4.25 8.75 8 12.5l3.75-3.75" />
  </Icon>
);

export const ArrowUpIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 12.75V3.5M4.25 7.25 8 3.5l3.75 3.75" />
  </Icon>
);

/** Dictate: a microphone on its stand. */
export const MicIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="5.75" y="1.75" width="4.5" height="8" rx="2.25" />
    <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.25" />
  </Icon>
);

export const SearchIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="7.1" cy="7.1" r="4.35" />
    <path d="m10.4 10.4 3.1 3.1" />
  </Icon>
);

export const PlusIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 3v10M3 8h10" />
  </Icon>
);

export const SettingsIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M3 6h5m5 0h8M3 12h10m5 0h3M3 18h3m5 0h10" />
    <circle cx="10.4" cy="6" r="2.2" />
    <circle cx="15.5" cy="12" r="2.2" />
    <circle cx="8.4" cy="18" r="2.2" />
  </Icon24>
);

/** A gear: the desktop's Settings button (docs/design/titlebar.md). */
export const GearIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12.79 6.95L14.36 7.25L14.36 8.75L12.79 9.05L12.13 10.64L13.03 11.96L11.96 13.03L10.64 12.13L9.05 12.79L8.75 14.36L7.25 14.36L6.95 12.79L5.36 12.13L4.04 13.03L2.97 11.96L3.87 10.64L3.21 9.05L1.64 8.75L1.64 7.25L3.21 6.95L3.87 5.36L2.97 4.04L4.04 2.97L5.36 3.87L6.95 3.21L7.25 1.64L8.75 1.64L9.05 3.21L10.64 3.87L11.96 2.97L13.03 4.04L12.13 5.36Z" />
    <circle cx="8" cy="8" r="2" />
  </Icon>
);

export const FileIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 2.75h5.25L12 5.5v7.75H4V2.75ZM9 2.75V5.5h3" />
  </Icon>
);

export const ScreenIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.25" y="3" width="11.5" height="8" rx="1.75" />
    <path d="M6 13.5h4M8 11v2.5" />
  </Icon>
);

/** A setting's explanation, behind it (InfoTip.tsx). */
export const InfoIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 7.2V11" />
    <path d="M8 5v.1" />
  </Icon>
);

export const WarnIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 2.5 14 13H2L8 2.5Z" />
    <path d="M8 6.5v3" />
    <path d="M8 11.4v.1" />
  </Icon>
);

export const PinIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5.75 2.75h4.5M6.75 2.75v3.5L4.5 9.25h7l-2.25-3v-3.5M8 9.25v4" />
  </Icon>
);

export const HideIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6.4 3.6A6.7 6.7 0 0 1 8 3.4c3.4 0 5.6 3 6 4.6-.2.6-.6 1.4-1.3 2.2M4.3 4.6C3 5.5 2.2 6.9 2 8c.4 1.6 2.6 4.6 6 4.6 1.2 0 2.2-.4 3.1-.9" />
    <path d="M6.6 6.6a2 2 0 0 0 2.8 2.8M2.75 2.75l10.5 10.5" />
  </Icon>
);

export const SortIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 4.5h10M3 8h7M3 11.5h4" />
  </Icon>
);

/** A filled five-pointed star, for the primary bot's badge. */
export const StarIcon = (props: IconProps) => (
  <Icon {...props} fill="currentColor" stroke="none">
    <path d="m8 1.9 1.8 3.8 4.1.5-3 2.9.8 4.1L8 11.2l-3.7 2 .8-4.1-3-2.9 4.1-.5L8 1.9Z" />
  </Icon>
);

/** Something to start: a four-pointed star with a small one beside it. */
export const SparkleIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6.9 3 8 6.3a1.6 1.6 0 0 0 1 1L12.3 8.4 9 9.5a1.6 1.6 0 0 0-1 1l-1.1 3.3-1.1-3.3a1.6 1.6 0 0 0-1-1L1.5 8.4l3.3-1.1a1.6 1.6 0 0 0 1-1L6.9 3Z" />
    <path d="M12.75 1.75v3M11.25 3.25h3" />
  </Icon>
);

/** Two files side by side, compared: arrows each way. */
export const CompareIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 5.25h9.5M10 2.75l2.5 2.5L10 7.75M13 10.75H3.5M6 8.25l-2.5 2.5L6 13.25" />
  </Icon>
);

export const DownloadIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 2.75v7.5M4.75 7 8 10.25 11.25 7M3 13.25h10" />
  </Icon>
);

export const RefreshIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M13 8a5 5 0 1 1-1.46-3.54M13 2.75v2.5h-2.5" />
  </Icon>
);

/** Two arrows that turn back on each other: something that repeats. */
export const RepeatIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.75 7.25v-.5a2.5 2.5 0 0 1 2.5-2.5h7.5M10.75 2.25l2 2-2 2M13.25 8.75v.5a2.5 2.5 0 0 1-2.5 2.5h-7.5M5.25 13.75l-2-2 2-2" />
  </Icon>
);

export const FolderIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.25 4.25c0-.55.45-1 1-1h3l1.5 1.5h5c.55 0 1 .45 1 1v6c0 .55-.45 1-1 1h-9.5c-.55 0-1-.45-1-1v-7.5Z" />
  </Icon>
);

export const PictureIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.25" y="3" width="11.5" height="10" rx="1.75" />
    <circle cx="6" cy="6.5" r="1" />
    <path d="m2.75 11.5 3.5-3 2.5 2 1.75-1.5 2.75 2.5" />
  </Icon>
);

export const DocumentIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 2.75h5.25L12 5.5v7.75H4V2.75ZM9 2.75V5.5h3M6 8.25h4M6 10.75h4" />
  </Icon>
);

export const MediaIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.25" y="3" width="11.5" height="10" rx="1.75" />
    <path d="m6.75 6 3.25 2-3.25 2V6Z" />
  </Icon>
);

export const LockIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.75" />
    <path d="M5.5 7V5.25a2.5 2.5 0 0 1 5 0V7" />
  </Icon>
);

/** A person: a head over shoulders. */
export const PersonIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="5.5" r="2.75" />
    <path d="M3 13.5c.6-2.4 2.6-3.75 5-3.75s4.4 1.35 5 3.75" />
  </Icon>
);

/** What happened before: a clock turning back. */
export const HistoryIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.5 8a5.5 5.5 0 1 0 1.75-4L2.5 5.5" />
    <path d="M2.5 2.5v3h3M8 5v3l2 1.5" />
  </Icon>
);

/** The connected apps, one tile each. */
export const AppsIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.5" y="2.5" width="4.25" height="4.25" rx="1.25" />
    <rect x="9.25" y="2.5" width="4.25" height="4.25" rx="1.25" />
    <rect x="2.5" y="9.25" width="4.25" height="4.25" rx="1.25" />
    <rect x="9.25" y="9.25" width="4.25" height="4.25" rx="1.25" />
  </Icon>
);

/** The apps made with the bots, each its own thing: a triangle, a square and a circle. */
export const ShapesIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 2.5 5.35 6.9h5.3Z" />
    <rect x="2.5" y="9.25" width="4.25" height="4.25" rx="1" />
    <circle cx="11.4" cy="11.4" r="2.15" />
  </Icon>
);

/** A bot: a head with two eyes and an antenna. */
export const BotIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.75" y="5.5" width="10.5" height="7.75" rx="2" />
    <path d="M8 5.5V2.75H6M6.25 8.75v1M9.75 8.75v1" />
  </Icon>
);

export const ClockIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M8 4.75V8l2.25 1.5" />
  </Icon>
);

/** A table: View data. */
export const RowsIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2.25" />
    <path d="M2.25 6.1h11.5M2.25 9.9h11.5" />
  </Icon>
);

/** A stopwatch: how long something may run. */
export const TimerIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="9.25" r="5" />
    <path d="M6.75 1.75h2.5M8 9.25l1.75-1.75" />
  </Icon>
);

/** Lucide shield-check: what each bot may do. */
export const ShieldIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    <path d="m9 12 2 2 4-4" />
  </Icon24>
);

export const ExternalIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6.75 3.25h-3.5v9.5h9.5v-3.5M9.5 3.25h3.25V6.5M12.5 3.5 7.75 8.25" />
  </Icon>
);

export const EditIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M9.75 3.75 12.25 6.25M3 13l.6-2.9 7.15-7.15a1.4 1.4 0 0 1 2 0l.3.3a1.4 1.4 0 0 1 0 2L5.9 12.4z" />
  </Icon>
);

export const ArchiveIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.25" y="3" width="11.5" height="3" rx="1" />
    <path d="M3.25 6v5.5a1.5 1.5 0 0 0 1.5 1.5h6.5a1.5 1.5 0 0 0 1.5-1.5V6M6.5 8.75h3" />
  </Icon>
);

export const RestoreIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.25 6v5.5a1.5 1.5 0 0 0 1.5 1.5h6.5a1.5 1.5 0 0 0 1.5-1.5V6M8 11V5.25M5.75 7.5 8 5.25l2.25 2.25M2.25 3h11.5" />
  </Icon>
);

/** Undo: an arrow that turns back on itself. */
export const UndoIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6 3.5 2.75 6.75 6 10M3 6.75h6.75a3.25 3.25 0 0 1 0 6.5H8.5" />
  </Icon>
);

export const TrashIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.75 4.25h10.5M6.25 4.25V3a.75.75 0 0 1 .75-.75h2a.75.75 0 0 1 .75.75v1.25M4 4.25l.6 8.1a1.5 1.5 0 0 0 1.5 1.4h3.8a1.5 1.5 0 0 0 1.5-1.4l.6-8.1" />
  </Icon>
);

export const UnreadIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="5.25" />
    <circle cx="8" cy="8" r="1.75" fill="currentColor" stroke="none" />
  </Icon>
);

export const SectionIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.75 4.25h10.5M2.75 8h6.5M2.75 11.75h6.5M11.75 9.5v4M9.75 11.5h4" />
  </Icon>
);

/** A document's outline: headings set in by their level. */
export const OutlineIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.75 3.75h10.5M5.25 8h8M5.25 12.25h8" />
  </Icon>
);

export const MoreIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="3.5" cy="8" r="0.6" fill="currentColor" />
    <circle cx="8" cy="8" r="0.6" fill="currentColor" />
    <circle cx="12.5" cy="8" r="0.6" fill="currentColor" />
  </Icon>
);

export const ExpandIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M9.5 2.75h3.75V6.5M6.5 13.25H2.75V9.5M13.25 2.75 9 7M2.75 13.25 7 9" />
  </Icon>
);

export const CollapseIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M13 6.75H9.25V3M3 9.25h3.75V13M9.25 6.75l4-4M6.75 9.25l-4 4" />
  </Icon>
);

/** A screen that is shown to somebody: what Screen Recording lets a bot see. */
export const ScreenShareIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8.5 3H4a1.75 1.75 0 0 0-1.75 1.75v4.5C2.25 10.2 3 11 4 11h8a1.75 1.75 0 0 0 1.75-1.75V7.5" />
    <path d="M6 13.5h4M8 11v2.5M10 6l3.75-3.5M10.75 2.5h3v3" />
  </Icon>
);

/** The pointer: what a bot moves when it clicks and types. */
export const PointerIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.5 2.5l9 4.25-3.9 1.35-1.35 3.9z" />
  </Icon>
);

export const MachineIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.5" y="2.75" width="11" height="4.25" rx="1.5" />
    <rect x="2.5" y="9" width="11" height="4.25" rx="1.5" />
    <path d="M5 4.9h.05M5 11.1h.05" />
  </Icon>
);

export const PhoneIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="4.25" y="1.75" width="7.5" height="12.5" rx="2" />
    <path d="M7.25 11.5h1.5" />
  </Icon>
);

export const KeyboardIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="1.75" y="4" width="12.5" height="8" rx="1.75" />
    <path d="M4.5 6.5h.05M6.75 6.5h.05M9 6.5h.05M11.25 6.5h.05M5.5 9.5h5" />
  </Icon>
);

export const MinusIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.5 8h9" />
  </Icon>
);

export const SmileIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="5.75" />
    <path d="M5.6 9.4c.6.9 1.4 1.35 2.4 1.35s1.8-.45 2.4-1.35" />
    <circle cx="6" cy="6.6" r="0.5" fill="currentColor" />
    <circle cx="10" cy="6.6" r="0.5" fill="currentColor" />
  </Icon>
);

export const ReplyIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6.5 4 3 7.5 6.5 11" />
    <path d="M3.5 7.5h5.75A3.75 3.75 0 0 1 13 11.25V12.5" />
  </Icon>
);

/** Usage: three bars of different heights. */
export const UsageIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3.5 13V8.5M8 13V3M12.5 13V6" />
  </Icon>
);

/** A number sign: a channel. */
export const HashIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.75 6h10.5M2.75 10h10.5M6.6 2.75 5.4 13.25M10.6 2.75 9.4 13.25" />
  </Icon>
);

export const LinkIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M6.75 9.25a2.75 2.75 0 0 0 3.9 0l2-2a2.75 2.75 0 0 0-3.9-3.9l-.75.75M9.25 6.75a2.75 2.75 0 0 0-3.9 0l-2 2a2.75 2.75 0 0 0 3.9 3.9l.75-.75" />
  </Icon>
);

/** A link taken apart. */
export const UnlinkIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="m8 4.8 1.5-1.5a2.26 2.26 0 0 1 3.2 3.2L11.2 8M8 11.2l-1.5 1.5a2.26 2.26 0 0 1-3.2-3.2L4.8 8" />
    <path d="M5 1.9v1.7M1.9 5h1.7M11 14.1v-1.7M14.1 11h-1.7" />
  </Icon>
);

/** Reading mail: an envelope. */
export const MailIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.25" y="3.5" width="11.5" height="9" rx="2" />
    <path d="m2.75 5 5.25 3.75L13.25 5" />
  </Icon>
);

/** Reading a calendar: a page with its rings and one day marked. */
export const CalendarIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="2.25" y="3.25" width="11.5" height="10.25" rx="2" />
    <path d="M2.25 6.75h11.5M5.5 2v2.5M10.5 2v2.5M5.25 9.5h1.5" />
  </Icon>
);

/** New work paused: two bars. */
export const PauseIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="4" y="3" width="2.75" height="10" rx="1" />
    <rect x="9.25" y="3" width="2.75" height="10" rx="1" />
  </Icon>
);

/** A limit a person sets: two sliders. */
export const SlidersIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.25 5h5.5M11.25 5h2.5M2.25 11h2.5M8.25 11h5.5" />
    <circle cx="9.5" cy="5" r="1.75" />
    <circle cx="6.5" cy="11" r="1.75" />
  </Icon>
);

/** Sending mail: a paper plane. */
export const SendIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M13.75 2.25 2.25 7l4.5 1.75L8.5 13.25z" />
    <path d="M13.75 2.25 6.75 8.75" />
  </Icon>
);

/** Settings › Appearance: a painter's palette. */
export const PaletteIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M20.7 14.1c-.9 1.4-2.5 2.1-4.4 2.1h-1.1a2.3 2.3 0 0 0-2.2 3c.4 1.5-.2 2.8-2 2.6A9.9 9.9 0 1 1 21.8 12a4.3 4.3 0 0 1-1.1 2.1Z" />
    <g fill="currentColor" stroke="none">
      <circle cx="6.7" cy="12.6" r="1.35" />
      <circle cx="9.2" cy="8.2" r="1.35" />
      <circle cx="14.3" cy="7.9" r="1.35" />
      <circle cx="17.4" cy="11.4" r="1.35" />
    </g>
  </Icon24>
);

export const SunIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="2.75" />
    <path d="M8 1.5v1.25M8 13.25v1.25M1.5 8h1.25M13.25 8h1.25M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" />
  </Icon>
);

export const MoonIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M13.75 9.6A6 6 0 1 1 6.4 2.25a4.75 4.75 0 0 0 7.35 7.35Z" />
  </Icon>
);

/** A saved theme's mark. */
export const BookmarkIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4.25 2.75h7.5v10.5L8 10.75l-3.75 2.5Z" />
  </Icon>
);

/** Bring a file in: an arrow up out of a tray. */
export const UploadIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 10.25v-7.5M4.75 6 8 2.75 11.25 6M3 13.25h10" />
  </Icon>
);

/** Call: a short waveform. */
export const WaveIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.5 7v2M5 5v6M7.75 3v10M10.5 5.5v5M13.25 7v2" />
  </Icon>
);

/** A language. */
export const GlobeIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="8" r="6" />
    <path d="M2 8h12M8 2c2.25 1.75 2.5 4 2.5 6S10.25 12.25 8 14C5.75 12.25 5.5 10 5.5 8S5.75 3.75 8 2z" />
  </Icon>
);

/** How fast: a stopwatch. */
export const SpeedIcon = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="8" cy="9" r="5.25" />
    <path d="M6.5 1.75h3M8 9l2-2.25" />
  </Icon>
);

/** Play a sound, and stop it. */
export const PlayIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5.25 3.25v9.5L12.5 8z" fill="currentColor" />
  </Icon>
);

export const StopIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="4.5" y="4.5" width="7" height="7" rx="1" fill="currentColor" />
  </Icon>
);

/** Call: a handset, held to talk. */
export const CallIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5.3 2.3 3.2 2.7c-.6.1-1 .6-1 1.2 0 5.2 4.7 9.9 9.9 9.9.6 0 1.1-.4 1.2-1l.4-2.1c.1-.5-.2-1-.7-1.2l-2-.8c-.4-.2-.9 0-1.2.3l-.8 1a8 8 0 0 1-3.8-3.8l1-.8c.3-.3.5-.8.3-1.2l-.8-2c-.2-.5-.7-.8-1.2-.7Z" />
  </Icon>
);

/** Hang up: a handset turned down. */
export const HangUpIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M2.2 9.6c-.4-.9-.2-1.6.6-2.2C4.3 6.3 6.1 5.75 8 5.75s3.7.55 5.2 1.65c.8.6 1 1.3.6 2.2l-.35.75c-.25.55-.8.8-1.35.65l-1.6-.45a1 1 0 0 1-.72-.85l-.13-1.05a6 6 0 0 0-3.3 0l-.13 1.05a1 1 0 0 1-.72.85l-1.6.45c-.55.15-1.1-.1-1.35-.65Z" />
  </Icon>
);

/** Good call: a thumb up. */
export const ThumbUpIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5 7.25v6H3a.75.75 0 0 1-.75-.75V8a.75.75 0 0 1 .75-.75Zm0 0 2.6-4.5a1.4 1.4 0 0 1 2.2 1.5l-.6 2.25h2.9a1.5 1.5 0 0 1 1.45 1.85l-1 4.1a1.5 1.5 0 0 1-1.45 1.15H5" />
  </Icon>
);

/** Bad call: a thumb down. */
export const ThumbDownIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M11 8.75v-6h2a.75.75 0 0 1 .75.75V8a.75.75 0 0 1-.75.75Zm0 0-2.6 4.5a1.4 1.4 0 0 1-2.2-1.5l.6-2.25H3.9a1.5 1.5 0 0 1-1.45-1.85l1-4.1A1.5 1.5 0 0 1 4.9 2.4H11" />
  </Icon>
);

/** A call's transcript: captions in a frame. */
export const CaptionsIcon = (props: IconProps) => (
  <Icon {...props}>
    <rect x="1.75" y="3.25" width="12.5" height="9.5" rx="2.25" />
    <path d="M4.5 8.75h3.25M9.5 8.75h2M4.5 6.5h1.75M8 6.5h3.5" />
  </Icon>
);

/** Lucide bell: notifications. */
export const BellIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M10.268 21a2 2 0 0 0 3.464 0" />
    <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
  </Icon24>
);

/** Lucide bell-off: notifications that are off. */
export const BellOffIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M10.268 21a2 2 0 0 0 3.464 0M17 17H4a1 1 0 0 1-.74-1.673C4.59 13.956 6 12.499 6 8a6 6 0 0 1 .258-1.742M2 2l20 20M8.668 3.01A6 6 0 0 1 18 8c0 2.687.77 4.653 1.707 6.05" />
  </Icon24>
);

/** Lucide blocks: the agent programs the bots run on. */
export const BlocksIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <rect width="7" height="7" x="14" y="3" rx="1" />
    <path d="M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3" />
  </Icon24>
);

/** A line that rises over a base line: how much was used over time. */
export const TrendIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="m3 16 5-6 5 4 7-9M3 20h18" />
  </Icon24>
);

/** Lucide users: who uses the bots. */
export const PeopleIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
    <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
    <circle cx="9" cy="7" r="4" />
  </Icon24>
);

/** One block joined to two others: what the bots are connected to. */
export const NodesIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <rect x="2" y="9" width="6" height="6" rx="1.8" />
    <rect x="16" y="3" width="6" height="6" rx="1.8" />
    <rect x="16" y="15" width="6" height="6" rx="1.8" />
    <path d="M8 12h1a3 3 0 0 0 3-3 3 3 0 0 1 3-3h1M8 12h1a3 3 0 0 1 3 3 3 3 0 0 0 3 3h1" />
  </Icon24>
);

/** A screen on its stand: the computers the bots live on. */
export const DevicesIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <rect x="2" y="4" width="20" height="13" rx="2.2" />
    <path d="M8.5 20.5h7M12 17v3" />
  </Icon24>
);

/** An open book: the skills the bots follow. */
export const BookIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 4.5C6.5 3.35 4.4 2.9 1.75 2.9v8.9C4.4 11.8 6.5 12.25 8 13.4c1.5-1.15 3.6-1.6 6.25-1.6V2.9C11.6 2.9 9.5 3.35 8 4.5Zm0 0v8.9" />
  </Icon>
);

/** The command key's loop: settings for people who want more. */
export const CommandIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M9 9V5.7A3.3 3.3 0 1 0 5.7 9h12.6A3.3 3.3 0 1 0 15 5.7v12.6a3.3 3.3 0 1 0 3.3-3.3H5.7A3.3 3.3 0 1 0 9 18.3z" />
  </Icon24>
);

/** A screen with a pointer on it: the bots that may use their Mac. */
export const ScreenPointerIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M9 18H5a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v6M7 21h4M12 10l9 6-4 .7-1.3 4.7Z" />
  </Icon24>
);

/** Lucide audio-lines: a voice. */
export const AudioLinesIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M2 10v3" />
    <path d="M6 6v11" />
    <path d="M10 3v18" />
    <path d="M14 8v7" />
    <path d="M18 5v13" />
    <path d="M22 10v3" />
  </Icon24>
);

/** Lucide key-round: a key of the person's own. */
export const KeyIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z" />
    <circle cx="16.5" cy="7.5" r=".5" fill="currentColor" />
  </Icon24>
);

/** Lucide cloud: a service somewhere else. */
export const CloudIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9" />
  </Icon24>
);

/** Lucide wallet: what the person pays for. */
export const WalletIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1" />
    <path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4" />
  </Icon24>
);

/** Lucide mic-off: no dictation. */
export const MicOffIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="m2 2 20 20" />
    <path d="M18.89 13.23A7.12 7.12 0 0 0 19 12v-2" />
    <path d="M5 10v2a7 7 0 0 0 12 5" />
    <path d="M15 9.34V5a3 3 0 0 0-5.68-1.33" />
    <path d="M9 9v3a3 3 0 0 0 5.12 2.12" />
    <path d="M12 19v3" />
  </Icon24>
);

/** Lucide circle-help: how something works. */
export const HelpIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <circle cx="12" cy="12" r="10" />
    <path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" />
    <path d="M12 17h.01" />
  </Icon24>
);

/** Lucide plug-zap: an app that isn't connected. */
export const PlugIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z" />
    <path d="m2 22 3-3" />
    <path d="M7.5 13.5 10 11" />
    <path d="M10.5 16.5 13 14" />
    <path d="m18 3-4 4h6l-4 4" />
  </Icon24>
);

/** Lucide refresh-ccw, two arrows in a circle: updates. */
export const UpdatesIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
    <path d="M3 3v5h5" />
    <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
    <path d="M16 16h5v5" />
  </Icon24>
);

/** Lucide arrow-left: the way back out of Settings, and from a page to its list. */
export const ArrowBackIcon = (props: IconProps) => (
  <Icon24 {...props}>
    <path d="m12 19-7-7 7-7" />
    <path d="M19 12H5" />
  </Icon24>
);

/** Two speech bubbles, one behind the other: several bots talking together. */
export const ChatsIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M9.5 6.75c0 .7-.6 1.25-1.35 1.25H4.4L2 10V3.25C2 2.55 2.6 2 3.35 2h4.8C8.9 2 9.5 2.55 9.5 3.25Z" />
    <path d="M12.15 6h.5C13.4 6 14 6.55 14 7.25V14l-2.4-2H7.85c-.75 0-1.35-.55-1.35-1.25v-.25" />
  </Icon>
);

/** One speech bubble with words in it: how messages go. */
export const MessageIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5.25 13.1A5.75 5.75 0 1 0 2.9 10.75L2 14ZM5.4 8h.01M8 8h.01M10.6 8h.01" />
  </Icon>
);

/** One speech bubble with nothing in it: a chat to begin. */
export const ChatIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5.25 13.1A5.75 5.75 0 1 0 2.9 10.75L2 14Z" />
  </Icon>
);

/** Two sparks: an example to try. */
export const SparkIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M7 2.5 8.3 6.2 12 7.5 8.3 8.8 7 12.5 5.7 8.8 2 7.5 5.7 6.2ZM12.75 10.75v3M11.25 12.25h3" />
  </Icon>
);

/** Try something in a chat: an outline, where `PlayIcon` plays a sound. */
export const TryIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4.5 3v10l8-5Z" />
  </Icon>
);
