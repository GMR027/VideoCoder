export type InspectorTabItem = {
  id: string;
  label: string;
  badge?: boolean;
  title?: string;
};

type Props = {
  tabs: InspectorTabItem[];
  active: string;
  onChange: (tabId: string) => void;
};

export function InspectorTabs({ tabs, active, onChange }: Props) {
  return (
    <div
      className="inspector-tabs"
      role="tablist"
      aria-label="Secciones del inspector"
    >
      {tabs.map((tab) => {
        const selected = tab.id === active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={selected}
            title={tab.title}
            className={`inspector-tab ${selected ? "is-active" : ""}`}
            onClick={() => onChange(tab.id)}
          >
            <span>{tab.label}</span>
            {tab.badge && <span className="inspector-tab-dot" />}
          </button>
        );
      })}
    </div>
  );
}
