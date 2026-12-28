import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  disabled?: boolean;
  onOpen?: () => void;
}

interface FloatingMenuPos {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxHeight: number;
  resolvedDir: "down" | "up";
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
  disabled = false,
  onOpen,
}: StudioSelectProps) {
  const [open, setOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<FloatingMenuPos | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const computePos = useCallback((): FloatingMenuPos | null => {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    const rect = trigger.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const gap = 5;
    const margin = 8;

    const spaceBelow = Math.max(80, vh - rect.bottom - gap - margin);
    const spaceAbove = Math.max(80, rect.top - gap - margin);

    let resolvedDir: "down" | "up" = direction;
    if (direction === "down" && spaceBelow < 180 && spaceAbove > spaceBelow) {
      resolvedDir = "up";
    } else if (direction === "up" && spaceAbove < 180 && spaceBelow > spaceAbove) {
      resolvedDir = "down";
    }

    const menuWidth = Math.min(vw - margin * 2, Math.max(minMenuWidth, Math.round(rect.width)));
    const rawLeft = align === "right" ? rect.right - menuWidth : rect.left;
    const left = Math.max(margin, Math.min(vw - menuWidth - margin, rawLeft));
    const maxHeight = Math.min(260, resolvedDir === "down" ? spaceBelow : spaceAbove);

    return resolvedDir === "down"
      ? { top: rect.bottom + gap, left, minWidth: menuWidth, maxHeight, resolvedDir }
      : { bottom: vh - rect.top + gap, left, minWidth: menuWidth, maxHeight, resolvedDir };
  }, [align, direction, minMenuWidth]);

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    setMenuPos(computePos());
  }, [open, computePos]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (menuRef.current && target && menuRef.current.contains(target)) return;
      setOpen(false);
    };
    const onResize = () => setMenuPos(computePos());

    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, computePos]);

  useEffect(() => {
    if (open) onOpen?.();
  }, [open, onOpen]);

  const active = options.find((o) => o.value === value) ?? options[0];
  const resolvedFooterActions = footerActions ?? (footerAction ? [footerAction] : []);

  const menuEl =
    open && menuPos ? (
      <div
        ref={menuRef}
        role="listbox"
        data-studio-select-portal="true"
        className={`studio-select-menu portal ${menuPos.resolvedDir === "up" ? "up" : ""}`}
        style={{
          top: menuPos.top,
          bottom: menuPos.bottom,
          left: menuPos.left,
          minWidth: menuPos.minWidth,
          maxHeight: menuPos.maxHeight,
        }}
        onClick={(e) => e.stopPropagation()}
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
    ) : null;

  return (
    <div ref={rootRef} className="studio-select">
      <button
        ref={triggerRef}
        type="button"
        className={`btn btn-sm studio-select-trigger ${open ? "open" : ""}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (disabled) return;
          setOpen((v) => !v);
        }}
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

      {menuEl && typeof document !== "undefined" ? createPortal(menuEl, document.body) : menuEl}
    </div>
  );
}
