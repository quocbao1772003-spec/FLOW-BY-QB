import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { installFetchRetry } from "./lib/fetchRetry";

installFetchRetry();
import "@xyflow/react/dist/style.css";
import "./styles.css";
import "./theme-studio.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
