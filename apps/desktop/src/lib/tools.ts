import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { AiTool, AiToolStatus, Tool, ToolStatus } from "../types";

const TOOLS_CHANGED = "vc-tools-changed";

/** Avisa a los componentes suscritos de que el estado de herramientas cambió. */
export function notifyToolsChanged() {
  window.dispatchEvent(new Event(TOOLS_CHANGED));
}

/** Estado compartido de las herramientas descargables (Ajustes → Herramientas). */
export function useToolsStatus() {
  const [tools, setTools] = useState<ToolStatus[]>([]);
  const [aiTools, setAiTools] = useState<AiToolStatus[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(() => {
    void Promise.all([
      invoke<ToolStatus[]>("tools_status").catch(() => []),
      invoke<AiToolStatus[]>("ai_tools_status").catch(() => []),
    ]).then(([nextTools, nextAiTools]) => {
      setTools(nextTools);
      setAiTools(nextAiTools);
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
  const aiStatusFor = useCallback(
    (tool: AiTool) => aiTools.find((item) => item.tool === tool) ?? null,
    [aiTools],
  );

  return {
    tools,
    aiTools,
    loaded,
    refresh,
    statusFor,
    aiStatusFor,
    rnnoiseInstalled: statusFor("rnnoiseModel")?.installed ?? false,
    ytdlpInstalled: statusFor("ytDlp")?.installed ?? false,
  };
}
