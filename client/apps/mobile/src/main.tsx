import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@radar/core/tokens.css";
import "./styles/mobile.css";
import App from "./App";
import { initMobileBridge } from "./native/bridge";
import { applyAppTheme } from "./theme";

applyAppTheme();

initMobileBridge().then((restored) => {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App initialSession={restored} />
    </StrictMode>,
  );
});
