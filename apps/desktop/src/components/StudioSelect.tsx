import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface StudioOption {
  value: string;
  label: string;
  meta?: string;
}

export interface StudioFooterAction {
  label: string;
  onClick: () => void;
  testId?: string;
}

interface StudioSelectProps {
  value: string;
  options: StudioOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  prefix?: string;
  footerAction?: StudioFooterAction;
  footerActions?: StudioFooterAction[];
  align?: "left" | "right";
  direction?: "down" | "up";
  minMenuWidth?: number;
}

export function StudioSelect({
  value,
  options,
  onChange,
  ariaLabel,
  prefix,
  footerAction,
  footerActions,
  align = "left",
  direction = "down",
  minMenuWidth = 176,
}: StudioSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const active = options.find((o) => o.value === value) ?? options[0];
  const resolvedFooterActions = footerActions ?? (footerAction ? [footerAction] : []);

  return (
    <div ref={rootRef} className="studio-select">
      <button
        type="button"
        className={`btn btn-sm studio-select-trigger ${open ? "open" : ""}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {prefix && <span style={{ color: "var(--text-3)" }}>{prefix}</span>}
        <span className="studio-select-label">{active?.label ?? value}</span>
        <ChevronDown
          size={12}
          color="var(--text-3)"
          style={{
            transform: open ? "rotate(180deg)" : "none",
            transition: "transform 0.14s ease",
            flexShrink: 0,
          }}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className={`studio-select-menu ${direction === "up" ? "up" : ""}`}
          style={{
            minWidth: minMenuWidth,
            left: align === "left" ? 0 : undefined,
            right: align === "right" ? 0 : undefined,
          }}
        >
          {options.map((opt) => {
            const isSelected = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                className={`studio-select-item ${isSelected ? "selected" : ""}`}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
              >
                <span className="studio-select-check">
                  {isSelected ? <Check size={12} color="var(--accent)" /> : null}
                </span>
                <span style={{ flex: 1, textAlign: "left" }}>{opt.label}</span>
                {opt.meta && (
                  <span style={{ fontSize: 10.5, color: "var(--text-3)" }}>{opt.meta}</span>
                )}
              </button>
            );
          })}
          {resolvedFooterActions.length > 0 && (
            <>
              <div className="studio-select-divider" />
              {resolvedFooterActions.map((act) => (
                <button
                  key={act.label}
                  type="button"
                  className="studio-select-item footer"
                  data-testid={act.testId}
                  onClick={() => {
                    setOpen(false);
                    act.onClick();
                  }}
                >
                  {act.label}
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
