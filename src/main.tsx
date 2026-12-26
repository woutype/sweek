import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/unbounded";
import "@fontsource-variable/manrope";
import "@fontsource-variable/comfortaa";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "@fontsource/ibm-plex-mono/700.css";
import App from "./App";
import { HudOverlay } from "./components/HudOverlay";
import "./index.css";

const isHudWindow =
  typeof window !== "undefined" && new URLSearchParams(window.location.search).get("hud") === "1";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>{isHudWindow ? <HudOverlay /> : <App />}</React.StrictMode>
);
