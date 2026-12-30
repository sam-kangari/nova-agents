// Draws the window. The app's entry and the preview page both use it.
import { createRoot } from "react-dom/client";
import type { Bridge } from "../shared/types.ts";
import { App } from "./app.tsx";
import { ErrorScreen } from "./components/error-screen.tsx";
import type { Start } from "./app.tsx";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/app.css";
import "./styles/nudges.css";
import "./styles/conversation.css";
import "./styles/icons.css";
import "./styles/insights.css";
import "./styles/local-match.css";

export function render(bridge: Bridge, start?: Start): void {
  document.documentElement.dataset.platform = bridge.platform;
  createRoot(document.getElementById("app")!).render(
    <ErrorScreen>
      <App bridge={bridge} start={start} />
    </ErrorScreen>,
  );
}
