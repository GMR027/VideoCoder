import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Tool, ToolStatus } from "../types";

const TOOLS_CHANGED = "vc-tools-changed";

/** Avisa a los componentes suscritos de que el estado de herramientas cambió. */
export function notifyToolsChanged() {
  window.dispatchEvent(new Event(TOOLS_CHANGED));
}

/** Estado compartido de las herramientas descargables (Ajustes → Herramientas). */
export function useToolsStatus() {
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(() => {
    invoke<ToolStatus[]>("tools_status")
      .then((status) => {
        setTools(status);
        setLoaded(true);
      })
      .catch(() => {
        setTools([]);
        setLoaded(true);
      });
  }, []);

  useEffect(() => {
    refresh();
    const onChange = () => refresh();
    window.addEventListener(TOOLS_CHANGED, onChange);
    return () => window.removeEventListener(TOOLS_CHANGED, onChange);
  }, [refresh]);

  const statusFor = useCallback(
    (tool: Tool) => tools.find((item) => item.tool === tool) ?? null,
    [tools],
  );

  return {
    tools,
    loaded,
    refresh,
    statusFor,
    rnnoiseInstalled: statusFor("rnnoiseModel")?.installed ?? false,
    ytdlpInstalled: statusFor("ytDlp")?.installed ?? false,
  };
}
