import { useEffect, useState, type ReactNode } from "react";

const STORAGE_KEY = "vc-editor-inspector-panels-v1";

type StoredOrders = Record<string, string[]>;

function readOrders(): StoredOrders {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") {
      return {};
    }
    const orders: StoredOrders = {};
    for (const [scope, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      if (Array.isArray(value)) {
        orders[scope] = value.filter(
          (entry): entry is string => typeof entry === "string",
        );
      }
    }
    return orders;
  } catch {
    return {};
  }
}

function mergeOrder(
  stored: string[] | undefined,
  defaults: string[],
): string[] {
  const known = new Set(defaults);
  const base = (stored ?? []).filter((id) => known.has(id));
  return [...base, ...defaults.filter((id) => !base.includes(id))];
}

export type InspectorPanelLayout = {
  orderOf: (id: string) => number;
  canMoveUp: (id: string) => boolean;
  canMoveDown: (id: string) => boolean;
  moveUp: (id: string) => void;
  moveDown: (id: string) => void;
  reset: () => void;
};

/**
 * Guarda el orden de los paneles del inspector por pestaña. Los paneles
 * condicionales (por ejemplo, Auto-reframe solo en la pista base) se omiten
 * automáticamente al calcular los movimientos disponibles.
 */
export function useInspectorPanelLayout(
  scope: string,
  defaults: string[],
  visible: string[],
): InspectorPanelLayout {
  const [orders, setOrders] = useState<StoredOrders>(readOrders);
  const order = mergeOrder(orders[scope], defaults);
  const visibleOrder = order.filter((id) => visible.includes(id));

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(orders));
    } catch {
      // Sin persistencia local disponible.
    }
  }, [orders]);

  const orderOf = (id: string) => {
    const index = order.indexOf(id);
    return index < 0 ? defaults.length : index;
  };

  const canMoveUp = (id: string) => visibleOrder.indexOf(id) > 0;

  const canMoveDown = (id: string) => {
    const index = visibleOrder.indexOf(id);
    return index >= 0 && index < visibleOrder.length - 1;
  };

  const move = (id: string, direction: -1 | 1) => {
    const index = visibleOrder.indexOf(id);
    const target = visibleOrder[index + direction];
    if (index < 0 || !target) {
      return;
    }
    setOrders((current) => {
      const next = [...mergeOrder(current[scope], defaults)];
      const from = next.indexOf(id);
      const to = next.indexOf(target);
      if (from < 0 || to < 0) {
        return current;
      }
      [next[from], next[to]] = [next[to], next[from]];
      return { ...current, [scope]: next };
    });
  };

  const reset = () => {
    setOrders((current) => {
      if (!(scope in current)) {
        return current;
      }
      const next = { ...current };
      delete next[scope];
      return next;
    });
  };

  return {
    orderOf,
    canMoveUp,
    canMoveDown,
    moveUp: (id) => move(id, -1),
    moveDown: (id) => move(id, 1),
    reset,
  };
}

type SectionProps = {
  id: string;
  title: string;
  layout: InspectorPanelLayout;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
};

export function InspectorSection({
  id,
  title,
  layout,
  hint,
  className,
  children,
}: SectionProps) {
  return (
    <section
      className={`inspector-section${className ? ` ${className}` : ""}`}
      style={{ order: layout.orderOf(id) }}
      data-inspector-panel={id}
    >
      <div className="inspector-section-head">
        <div className="inspector-section-heading">
          <h3 className="inspector-section-title">{title}</h3>
          {hint && <span className="inspector-section-hint">{hint}</span>}
        </div>
        <div className="inspector-section-move">
          <button
            type="button"
            className="inspector-section-move-button"
            title={`Subir panel: ${title}`}
            aria-label={`Subir panel ${title}`}
            disabled={!layout.canMoveUp(id)}
            onClick={() => layout.moveUp(id)}
          >
            ↑
          </button>
          <button
            type="button"
            className="inspector-section-move-button"
            title={`Bajar panel: ${title}`}
            aria-label={`Bajar panel ${title}`}
            disabled={!layout.canMoveDown(id)}
            onClick={() => layout.moveDown(id)}
          >
            ↓
          </button>
        </div>
      </div>
      <div className="inspector-section-body">{children}</div>
    </section>
  );
}
