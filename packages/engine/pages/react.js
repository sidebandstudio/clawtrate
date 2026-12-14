// Bundle these two modules once at build time. A downloaded page has no CDN dependency.
import React from "react";
import { createRoot } from "react-dom/client";
globalThis.React = React;
globalThis.ReactDOM = { createRoot };
