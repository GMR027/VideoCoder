import ReactDOM from "react-dom/client";
import App from "./App";
import { initMediaServer } from "./lib/media";
import "./App.css";
import "./stitch.css";

void initMediaServer().finally(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <App />,
  );
});
