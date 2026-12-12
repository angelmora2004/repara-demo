"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";

export type StatusFilterOption = { value: string; label: string };

type StatusFilterProps = {
  /** Accessible name of the control. */
  label: string;
  value: string;
  options: StatusFilterOption[];
  onChange: (value: string) => void;
  className?: string;
};

type ListPosition = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

const GAP = 8;
const MARGIN = 12;
const MAX_LIST_HEIGHT = 320;
const MIN_LIST_WIDTH = 210;

/**
 * The repairs toolbar's status filter. It is a project-owned select on purpose: the kit's
 * GlassSelect paints its list from the kit's card tint (black on a dark page), which reads as a
 * hole beside the search field, and the kit only exposes documented props. This control keeps the
 * search field's glass tone for both its trigger and its list.
 */
export function StatusFilter({ label, value, options, onChange, className = "" }: StatusFilterProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [position, setPosition] = useState<ListPosition | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const baseId = useId();
  const listId = `${baseId}-listbox`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const selected = options[selectedIndex];

  const positionList = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const width = Math.max(rect.width, MIN_LIST_WIDTH);
    const left = Math.min(Math.max(MARGIN, rect.right - width), window.innerWidth - width - MARGIN);
    const below = window.innerHeight - rect.bottom - GAP - MARGIN;
    const above = rect.top - GAP - MARGIN;
    if (below < 200 && above > below) {
      setPosition({ left, width, maxHeight: Math.min(MAX_LIST_HEIGHT, above), bottom: window.innerHeight - rect.top + GAP });
    } else {
      setPosition({ left, width, maxHeight: Math.max(140, Math.min(MAX_LIST_HEIGHT, below)), top: rect.bottom + GAP });
    }
  }, []);

  const openList = useCallback(() => {
    setActive(selectedIndex);
    positionList();
    setOpen(true);
  }, [positionList, selectedIndex]);

  const closeList = useCallback((returnFocus = false) => {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }, []);

  const choose = useCallback((index: number) => {
    onChange(options[index].value);
    closeList();
  }, [closeList, onChange, options]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || listRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    const reposition = () => positionList();
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open, positionList]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const onButtonKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        if (!open) {
          openList();
          return;
        }
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActive((index) => Math.min(options.length - 1, Math.max(0, index + step)));
        break;
      }
      case "Home":
        if (!open) return;
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        if (!open) return;
        event.preventDefault();
        setActive(options.length - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        if (open) choose(active);
        else openList();
        break;
      case "Escape":
        if (open) {
          event.preventDefault();
          closeList(true);
        }
        break;
      case "Tab":
        if (open) closeList();
        break;
    }
  };

  return (
    <div ref={rootRef} className={`status-filter ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? optionId(active) : undefined}
        className="status-filter-trigger"
        onClick={() => (open ? closeList() : openList())}
        onKeyDown={onButtonKeyDown}
      >
        <span className="status-filter-value">{selected?.label}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && position && createPortal(
        <ul
          ref={listRef}
          id={listId}
          role="listbox"
          aria-label={label}
          className="status-filter-list"
          style={{ left: position.left, width: position.width, maxHeight: position.maxHeight, top: position.top, bottom: position.bottom }}
          onMouseDown={(event) => event.preventDefault()}
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={optionId(index)}
              role="option"
              aria-selected={option.value === value}
              data-index={index}
              data-active={index === active}
              className="status-filter-option"
              onPointerEnter={() => setActive(index)}
              onClick={() => choose(index)}
            >
              <span>{option.label}</span>
              {option.value === value && <Check size={15} aria-hidden="true" />}
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </div>
  );
}

export default StatusFilter;
