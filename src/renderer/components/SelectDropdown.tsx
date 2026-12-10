/**
 * SelectDropdown.tsx - Reusable Design-System Dropdown Primitive
 *
 * Implements the canonical Export Area dropdown anatomy (.ds-dropdown, .ds-select,
 * .ds-menu, .ds-row) with full keyboard navigation, viewport-aware upward/downward
 * placement, disabled option handling, and ARIA combobox/listbox semantics.
 */

import React, { useState, useRef, useEffect, useId } from 'react';

export interface SelectDropdownOption<T extends string | number = string> {
  value: T;
  label: string;
  meta?: string;
  disabled?: boolean;
}

interface SelectDropdownProps<T extends string | number = string> {
  value: T;
  options: SelectDropdownOption<T>[];
  onChange: (value: T) => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  id?: string;
  title?: string;
  className?: string;
  triggerClassName?: string;
  menuClassName?: string;
  style?: React.CSSProperties;
  align?: 'left' | 'right' | 'stretch';
  disabled?: boolean;
}

export function SelectDropdown<T extends string | number = string>({
  value,
  options,
  onChange,
  ariaLabel,
  ariaLabelledBy,
  id,
  title,
  className = '',
  triggerClassName = '',
  menuClassName = '',
  style,
  align = 'stretch',
  disabled = false,
}: SelectDropdownProps<T>) {
  const autoId = useId();
  const baseId = id || `ds-dd-${autoId}`;
  const listboxId = `${baseId}-list`;
  const valueId = `${baseId}-val`;

  const [menuOpen, setMenuOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [openUpward, setOpenUpward] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedOption = options.find((o) => o.value === value) || options[0];

  // Close on outside mousedown
  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [menuOpen]);

  // Close on Escape
  useEffect(() => {
    if (!menuOpen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setMenuOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => window.removeEventListener('keydown', handleEscape, true);
  }, [menuOpen]);

  const computePlacement = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect || typeof window === 'undefined') {
      setOpenUpward(false);
      return;
    }
    const estimatedHeight = options.length * 32 + 12;
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    setOpenUpward(spaceBelow < estimatedHeight && spaceAbove > spaceBelow);
  };

  const findNextEnabledIndex = (start: number, delta: 1 | -1): number => {
    if (options.length === 0) return 0;
    let idx = start;
    for (let step = 0; step < options.length; step++) {
      idx = Math.max(0, Math.min(options.length - 1, idx));
      if (!options[idx]?.disabled) return idx;
      if ((delta === 1 && idx === options.length - 1) || (delta === -1 && idx === 0)) break;
      idx += delta;
    }
    return start;
  };

  const openMenu = () => {
    if (disabled) return;
    const cur = options.findIndex((o) => o.value === value && !o.disabled);
    const fallback = options.findIndex((o) => !o.disabled);
    setActiveIndex(cur >= 0 ? cur : Math.max(0, fallback));
    computePlacement();
    setMenuOpen(true);
  };

  const selectIndex = (idx: number) => {
    const opt = options[idx];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    setMenuOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      if (!menuOpen) {
        openMenu();
        return;
      }
      const delta = k === 'ArrowDown' ? 1 : -1;
      const next = Math.max(0, Math.min(options.length - 1, activeIndex + delta));
      setActiveIndex(findNextEnabledIndex(next, delta));
    } else if (k === 'Home' && menuOpen) {
      e.preventDefault();
      setActiveIndex(findNextEnabledIndex(0, 1));
    } else if (k === 'End' && menuOpen) {
      e.preventDefault();
      setActiveIndex(findNextEnabledIndex(options.length - 1, -1));
    } else if (k === 'Enter' || k === ' ') {
      e.preventDefault();
      if (menuOpen) {
        selectIndex(activeIndex);
      } else {
        openMenu();
      }
    } else if (k === 'Tab' && menuOpen) {
      setMenuOpen(false);
    }
  };

  const alignClass =
    align === 'right'
      ? 'ds-dropdown__menu--right'
      : align === 'left'
      ? 'ds-dropdown__menu--left'
      : '';

  return (
    <div ref={containerRef} className={`ds-dropdown ${className}`} style={style}>
      <button
        ref={triggerRef}
        id={baseId}
        type="button"
        disabled={disabled}
        className={`ds-select ds-dropdown__trigger ${triggerClassName}`}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={menuOpen}
        aria-controls={listboxId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy ? `${ariaLabelledBy} ${valueId}` : undefined}
        aria-activedescendant={menuOpen ? `${baseId}-opt-${activeIndex}` : undefined}
        title={title}
        onClick={() => {
          if (menuOpen) {
            setMenuOpen(false);
          } else {
            openMenu();
          }
        }}
        onKeyDown={handleKeyDown}
      >
        <span id={valueId} className="ds-dropdown__value">
          {selectedOption?.label ?? ''}
        </span>
        {selectedOption?.meta && (
          <span className="ds-dropdown__meta">{selectedOption.meta}</span>
        )}
      </button>

      <div
        id={listboxId}
        role="listbox"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        hidden={!menuOpen}
        className={`ds-menu ds-dropdown__menu ${openUpward ? 'ds-dropdown__menu--up' : ''} ${alignClass} ${menuClassName}`}
      >
        {options.map((opt, idx) => (
          <div
            key={String(opt.value)}
            id={`${baseId}-opt-${idx}`}
            role="option"
            aria-selected={opt.value === value}
            aria-disabled={opt.disabled || undefined}
            className={`ds-row ${activeIndex === idx ? 'is-active' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => {
              if (!opt.disabled) setActiveIndex(idx);
            }}
            onClick={() => selectIndex(idx)}
          >
            <span className="ds-row__label">{opt.label}</span>
            {opt.meta && <span className="ds-row__meta">{opt.meta}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}
