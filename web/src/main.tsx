import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/im-fell-english/latin-400.css";
import "@fontsource/courier-prime/latin-400.css";
import "@fontsource/courier-prime/latin-700.css";
import "@fontsource/caveat/latin-500.css";
import "./styles/tokens.css";
import "./styles/app.css";
import App from "./App";

// Unlisted operator page: loaded only on /ops or ?ops=1, never part of the game bundle
const OpsView = lazy(() => import("./ops/OpsView"));
const isOps =
  new URLSearchParams(window.location.search).get("ops") === "1" ||
  /\/ops\/?$/.test(window.location.pathname);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isOps ? (
      <Suspense fallback={null}>
        <OpsView />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>
);
