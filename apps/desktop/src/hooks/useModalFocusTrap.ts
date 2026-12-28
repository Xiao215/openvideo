import { useEffect, type RefObject } from "react";

const FOCUSABLE_SELECTOR = [
  'a[href]:not([tabindex="-1"])',
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([type="hidden"]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  'video[controls]:not([tabindex="-1"])',
  'audio[controls]:not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
  '[contenteditable="true"]:not([tabindex="-1"])',
].join(", ");

function isFocusableElement(el: HTMLElement): boolean {
  if (el.getAttribute("aria-hidden") === "true") return false;
  if ("disabled" in el && Boolean((el as HTMLButtonElement).disabled)) return false;
  if (el.hasAttribute("disabled")) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  return el.getClientRects().length > 0;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    isFocusableElement
  );
}

/**
 * Traps keyboard Tab / Shift+Tab focus inside a modal dialog container while active,
 * moves initial focus to `[data-autofocus]` or the first focusable control (falling back
 * to the container itself with `tabIndex={-1}`), and restores focus to the trigger element
 * when the modal closes.
 */
export function useModalFocusTrap(
  active: boolean,
  containerRef: RefObject<HTMLElement | null>
): void {
  useEffect(() => {
    if (!active) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const rafId = window.requestAnimationFrame(() => {
      const container = containerRef.current;
      if (!container) return;

      const preferred = container.querySelector<HTMLElement>("[data-autofocus]");
      if (preferred && isFocusableElement(preferred)) {
        preferred.focus();
        return;
      }

      if (
        document.activeElement instanceof HTMLElement &&
        container.contains(document.activeElement)
      ) {
        return;
      }

      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0]!.focus();
        return;
      }

      if (!container.hasAttribute("tabindex")) {
        container.tabIndex = -1;
      }
      container.focus();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const container = containerRef.current;
      if (!container) return;

      const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // Allow portaled menus (e.g. StudioSelect / ModelCombobox) owned by the modal to manage their own focus
      if (activeEl?.closest('[data-studio-select-portal="true"]')) return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        e.preventDefault();
        if (!container.hasAttribute("tabindex")) {
          container.tabIndex = -1;
        }
        container.focus();
        return;
      }

      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;

      if (!activeEl || !container.contains(activeEl)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (e.shiftKey) {
        if (activeEl === first || activeEl === container) {
          e.preventDefault();
          last.focus();
        }
      } else if (activeEl === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);

    return () => {
      window.cancelAnimationFrame(rafId);
      document.removeEventListener("keydown", onKeyDown);
      if (previouslyFocused && previouslyFocused.isConnected) {
        try {
          previouslyFocused.focus();
        } catch {
          // ignore if element is no longer focusable
        }
      }
    };
  }, [active, containerRef]);
}
