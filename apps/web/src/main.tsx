import "@fontsource-variable/geist";
import "@fontsource/silkscreen/400.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./App";
import { Pageviews } from "./pageviews";
import "./styles.css";

const root = document.getElementById("root");
if (!root) throw new Error("Missing root");

createRoot(root).render(
  <StrictMode>
    <BrowserRouter>
      <Pageviews />
      <App />
    </BrowserRouter>
  </StrictMode>,
);
