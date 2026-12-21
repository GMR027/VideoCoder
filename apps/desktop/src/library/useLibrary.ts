import { useCallback, useEffect, useRef, useState } from "react";
import {
  libraryScan,
  subscribeLibraryChanged,
  type LibraryItem,
} from "./library";

/**
 * Carga la biblioteca permanente y se mantiene al día cuando se importan,
 * mueven o eliminan recursos en cualquier parte de la app.
 */
export function useLibrary(active: boolean) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const reload = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setLoading(true);
    try {
      const next = await libraryScan();
      if (requestRef.current === requestId) {
        setItems(next.items);
        setFolders(next.folders);
        setError(null);
      }
    } catch (reason) {
      if (requestRef.current === requestId) {
        setError(String(reason));
      }
    } finally {
      if (requestRef.current === requestId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (!active) {
      return;
    }
    void reload();
    return subscribeLibraryChanged(() => {
      void reload();
    });
  }, [active, reload]);

  return { items, folders, loading, error, reload };
}
