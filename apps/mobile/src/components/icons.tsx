// The app's line icons, the same drawings as the desktop's (`packages/ui/src/icons.tsx`):
// a 16-unit grid and a 1.6 stroke with round ends.

import type { ActionIcon } from "@clawtrate/core";
import type { ReactNode } from "react";
import Svg, { Circle, Path } from "react-native-svg";
import { KIND_ICON_PATHS } from "../../../../packages/ui/src/actions/icon-paths.ts";
import { ICON_PATHS } from "./icon-paths.ts";

type IconProps = { color: string; size?: number };

function Line({ d, color, size = 16, children }: IconProps & { d: string; children?: ReactNode }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
      <Path d={d} stroke={color} strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      {children}
    </Svg>
  );
}

export const BackIcon = (props: IconProps) => <Line d={ICON_PATHS.back} {...props} />;
export const ChevronIcon = (props: IconProps) => <Line d={ICON_PATHS.chevron} {...props} />;
export const CheckIcon = (props: IconProps) => <Line d={ICON_PATHS.check} {...props} />;
export const CloseIcon = (props: IconProps) => <Line d={ICON_PATHS.close} {...props} />;
export const CopyIcon = (props: IconProps) => <Line d="M6 6h7v7H6zM3 10V3h7" {...props} />;
export const FileIcon = (props: IconProps) => <Line d={ICON_PATHS.file} {...props} />;
export const FolderIcon = (props: IconProps) => <Line d={ICON_PATHS.folder} {...props} />;
export const ArrowUpIcon = (props: IconProps) => <Line d={ICON_PATHS.arrowUp} {...props} />;
export const HouseIcon = (props: IconProps) => (
  <Line d="M2.5 7.5 8 2.8l5.5 4.7M4 6.3v7.2h8V6.3" {...props} />
);
export const SortIcon = (props: IconProps) => <Line d="M3 4.5h10M3 8h7M3 11.5h4" {...props} />;
export const SidebarIcon = (props: IconProps) => <Line d="M2 3h12v10H2zM6 3v10" {...props} />;
export const MoreIcon = ({ color, size = 16 }: IconProps) => (
  <Svg width={size} height={size} viewBox="0 0 16 16">
    {[3, 8, 13].map((x) => (
      <Circle key={x} cx={x} cy={8} r={1} fill={color} />
    ))}
  </Svg>
);
export const HandleIcon = (props: IconProps) => <Line d="M2 4.5h12M2 8h12M2 11.5h12" {...props} />;
export const ComposeIcon = (props: IconProps) => (
  <Line
    d="M8 3H3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1V8M6 10l.5-2.5L12 2a1.4 1.4 0 0 1 2 2L8.5 9.5Z"
    {...props}
  />
);
export const PinIcon = (props: IconProps) => (
  <Line d="M5.75 2.75h4.5M6.75 2.75v3.5L4.5 9.25h7l-2.25-3v-3.5M8 9.25v4" {...props} />
);
export const PlusIcon = (props: IconProps) => <Line d={ICON_PATHS.plus} {...props} />;
export const LinkIcon = (props: IconProps) => <Line d={ICON_PATHS.link} {...props} />;
export const KeyboardIcon = (props: IconProps) => (
  <Line d="M2 4h12v8H2zM4 7h.1M6.6 7h.1M9.3 7h.1M12 7h.1M5.5 9.5h5" {...props} />
);
export const WarnIcon = (props: IconProps) => (
  <Line d={ICON_PATHS.warn} {...props}>
    {[ICON_PATHS.warnBar, ICON_PATHS.warnDot].map((d) => (
      <Path
        key={d}
        d={d}
        stroke={props.color}
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ))}
  </Line>
);

export const SearchIcon = ({ color, size = 16 }: IconProps) => (
  <Line d={ICON_PATHS.search} color={color} size={size}>
    <Circle cx="7.1" cy="7.1" r="4.35" stroke={color} strokeWidth={1.6} />
  </Line>
);

export const SettingsIcon = ({ color, size = 16 }: IconProps) => (
  <Line d={ICON_PATHS.settings} color={color} size={size}>
    <Circle cx="10" cy="5" r="1.75" stroke={color} strokeWidth={1.6} />
    <Circle cx="6" cy="11" r="1.75" stroke={color} strokeWidth={1.6} />
  </Line>
);

export const EyeIcon = ({ color, size = 16 }: IconProps) => (
  <Line d={ICON_PATHS.eye} color={color} size={size}>
    <Circle cx="8" cy="8" r="1.9" stroke={color} strokeWidth={1.6} />
  </Line>
);

export const StarIcon = ({ color, size = 16 }: IconProps) => (
  <Svg width={size} height={size} viewBox="0 0 16 16">
    <Path d={ICON_PATHS.star} fill={color} />
  </Svg>
);

/** An action's kind, as the desktop's card draws it (`KindIcon`): a 1.4 stroke. */
export const KindIcon = ({ icon, color, size = 16 }: IconProps & { icon: ActionIcon }) => (
  <Svg width={size} height={size} viewBox="0 0 16 16" fill="none">
    <Path
      d={KIND_ICON_PATHS[icon]}
      stroke={color}
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </Svg>
);
