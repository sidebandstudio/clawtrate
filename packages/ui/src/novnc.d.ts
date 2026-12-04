// The part of noVNC's RFB client (MPL-2.0, `@novnc/novnc`) the Computer tab uses.
declare module "@novnc/novnc" {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, channel: object, options?: { shared?: boolean });
    viewOnly: boolean;
    scaleViewport: boolean;
    resizeSession: boolean;
    focusOnClick: boolean;
    background: string;
    focus(): void;
    disconnect(): void;
  }
}
