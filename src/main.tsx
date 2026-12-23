import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { reloadOnceForFreshCode } from "./lib/lazyPage";
import { clearPrerender } from "./lib/prerender";
import { stripDriveReturn } from "./lib/driveModel";
import "./styles/site.css";
import "./styles/app.css";
import "./styles/zin.css";

// Production builds: Vite fires this when a chunk/CSS preload fails (usually an old tab after a
// deploy). Reload once for fresh code; if that already happened, let the error boundary handle it.
window.addEventListener("vite:preloadError", (event) => {
  if (reloadOnceForFreshCode()) event.preventDefault();
});

clearPrerender(); // undo server pre-rendered head tags (/blog pages) before the app takes over

// v1.8 (spec v18 §3.3): back from Google, the one-time `pending` id leaves the address bar BEFORE the router, the
// analytics tracker or PostHog can read it; it waits in this tab's sessionStorage for the owner's tap on Connect.
stripDriveReturn(window);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
