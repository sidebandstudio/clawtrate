// The machines' outline icons, from Rune Icons (Runeicons/runeicons, `public/normal/`, Apache
// License 2.0), on its 24-unit grid. The stroke is a tenth of the grid, as the app's own icons draw
// 1.6 on their 16 (`icons.tsx`), so at any size both strokes are the same: 2px in the machines'
// 20px tiles, as the laptop of the other computer's rows (`.other-mark`).
import type { SVGProps } from "react";

type IconProps = SVGProps<SVGSVGElement>;

function RuneIcon({ children, className, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className ? `icon ${className}` : "icon"}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

/** `code/server.svg`: a machine reached over SSH. */
export const ServerIcon = (props: IconProps) => (
  <RuneIcon {...props}>
    <path d="M6 6H6.01M6 18H6.01M4 2H20C21.1046 2 22 2.89543 22 4V8C22 9.10457 21.1046 10 20 10H4C2.89543 10 2 9.10457 2 8V4C2 2.89543 2.89543 2 4 2ZM4 14H20C21.1046 14 22 14.8954 22 16V20C22 21.1046 21.1046 22 20 22H4C2.89543 22 2 21.1046 2 20V16C2 14.8954 2.89543 14 4 14Z" />
  </RuneIcon>
);

/** `gadgets/laptop.svg`: this computer. */
export const LaptopIcon = (props: IconProps) => (
  <RuneIcon {...props}>
    <path d="M20.054 15.9871H3.94604M18 5C18.5305 5 19.0392 5.21071 19.4142 5.58579C19.7893 5.96086 20 6.46957 20 7V15.526C19.9999 15.8374 20.0725 16.1446 20.212 16.423L21.28 18.55C21.3571 18.703 21.3936 18.8732 21.386 19.0444C21.3784 19.2155 21.327 19.3818 21.2366 19.5274C21.1463 19.6729 21.0201 19.7928 20.8701 19.8756C20.7201 19.9584 20.5513 20.0012 20.38 20H3.62002C3.44871 20.0012 3.27997 19.9584 3.12997 19.8756C2.97997 19.7928 2.85374 19.6729 2.7634 19.5274C2.67305 19.3818 2.62162 19.2155 2.61402 19.0444C2.60643 18.8732 2.64293 18.703 2.72002 18.55L3.78802 16.423C3.92756 16.1446 4.00016 15.8374 4.00002 15.526V7C4.00002 6.46957 4.21073 5.96086 4.58581 5.58579C4.96088 5.21071 5.46959 5 6.00002 5H18Z" />
  </RuneIcon>
);

/** `indicators/plus.svg`: another machine. */
export const AddIcon = (props: IconProps) => (
  <RuneIcon {...props}>
    <path d="M5 12H19M12 5V19" />
  </RuneIcon>
);
