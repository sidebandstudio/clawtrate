// Row icons General and Advanced need that the app's set (icons.tsx) doesn't have, drawn the same
// way: a 16px grid and a 1.6px round stroke.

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

export const BrainIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 3.75v9" />
    <path d="M8 3.75a2 2 0 0 0-3.5-.5A2 2 0 0 0 3 6.5a2.1 2.1 0 0 0 .5 3.75A2.25 2.25 0 0 0 8 12.75" />
    <path d="M8 3.75a2 2 0 0 1 3.5-.5A2 2 0 0 1 13 6.5a2.1 2.1 0 0 1-.5 3.75A2.25 2.25 0 0 1 8 12.75" />
  </Icon>
);

export const BookIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M8 4.5C6.5 3.3 4.5 3 2 3.25v9c2.5-.25 4.5.05 6 1.25 1.5-1.2 3.5-1.5 6-1.25v-9C11.5 3 9.5 3.3 8 4.5Z" />
    <path d="M8 4.5v9" />
  </Icon>
);

/** A cup with steam over it: what keeps a computer awake. */
export const AwakeIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 6.75h8v3.5a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z" />
    <path d="M11 7.75h.75a1.75 1.75 0 0 1 0 3.5H11M5.5 2.5v1.75M8.5 2.5v1.75" />
  </Icon>
);

/** A small book of its own with a person on its cover. */
export const AboutYouIcon = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 12.5v-9A1.5 1.5 0 0 1 4.5 2H13v12H4.5a1.5 1.5 0 0 1 0-3H13" />
    <circle cx="8" cy="5.25" r="1.25" />
    <path d="M5.9 8.75a2.1 2.1 0 0 1 4.2 0" />
  </Icon>
);
