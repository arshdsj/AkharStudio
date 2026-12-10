import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ProjectTabItem {
  id: string;
  title: string;
  activeVersionName?: string;
}

interface ProjectTabsProps {
  projects: ProjectTabItem[];
  activeProjectId: string | null;
  showVersionTag?: boolean;
  shortcutsDisabled?: boolean;
  onNew: () => void;
  onSelectProject: (id: string) => void;
  onCloseProject: (id: string) => void;
  onCloseOtherProjects: (id: string) => void;
  onCloseProjectsToRight: (id: string) => void;
  onReorderProjects: (ids: string[]) => void;
  onShowInProjects: (id: string) => void;
}

interface MenuState {
  pid: string;
  x: number;
  y: number;
}

interface TipState {
  text: string;
  left: number;
  top: number;
}

const isMacPlatform = (): boolean =>
  typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

const CloseIcon = () => (
  <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M2 2l6 6M8 2l-6 6" />
  </svg>
);

const PlusIcon = () => (
  <svg viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
    <path d="M7 2.5v9M2.5 7h9" />
  </svg>
);

export const ProjectTabs: React.FC<ProjectTabsProps> = ({
  projects,
  activeProjectId,
  showVersionTag = false,
  shortcutsDisabled = false,
  onNew,
  onSelectProject,
  onCloseProject,
  onCloseOtherProjects,
  onCloseProjectsToRight,
  onReorderProjects,
  onShowInProjects,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    el: HTMLElement;
    i: number;
    to: number;
    x0: number;
    moved: boolean;
    tabs: HTMLElement[];
    rects: DOMRect[];
    sl0: number;
  } | null>(null);
  const swallowClickRef = useRef(false);

  const [fade, setFade] = useState<'start' | 'end' | 'both' | null>(null);
  const [liveText, setLiveText] = useState('');
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [tip, setTip] = useState<TipState | null>(null);

  const mac = isMacPlatform();

  const announce = useCallback((text: string) => {
    setLiveText('');
    setTimeout(() => setLiveText(text), 20);
  }, []);

  const updateFade = useCallback(() => {
    const s = stripRef.current;
    if (!s) return;
    const hasStart = s.scrollLeft > 1;
    const hasEnd = s.scrollLeft + s.clientWidth < s.scrollWidth - 1;
    if (hasStart && hasEnd) setFade('both');
    else if (hasStart) setFade('start');
    else if (hasEnd) setFade('end');
    else setFade(null);
  }, []);

  const revealActive = useCallback(() => {
    const s = stripRef.current;
    if (!s || !activeProjectId) return;
    const activeEl = s.querySelector<HTMLElement>(`[data-pid="${CSS.escape(activeProjectId)}"]`);
    if (!activeEl) return;
    const left = activeEl.offsetLeft;
    const right = left + activeEl.offsetWidth;
    if (left < s.scrollLeft) s.scrollLeft = Math.max(0, left - 8);
    else if (right > s.scrollLeft + s.clientWidth) s.scrollLeft = right - s.clientWidth + 8;
    updateFade();
  }, [activeProjectId, updateFade]);

  useLayoutEffect(() => {
    revealActive();
  }, [projects.length, activeProjectId, revealActive]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => updateFade());
    ro.observe(host);
    return () => ro.disconnect();
  }, [updateFade]);

  const focusTab = useCallback((pid: string) => {
    const el = hostRef.current?.querySelector<HTMLElement>(`[data-pid="${CSS.escape(pid)}"]`);
    el?.focus();
  }, []);

  // Context menu positioning & dismissal
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) {
      setMenuPos(null);
      return;
    }
    const m = menuRef.current;
    const w = m.offsetWidth;
    const h = m.offsetHeight;
    setMenuPos({
      left: Math.min(menu.x, window.innerWidth - w - 8),
      top: Math.min(menu.y + 4, window.innerHeight - h - 8),
    });
    const first = m.querySelector<HTMLElement>('.ds-row:not([aria-disabled="true"])');
    first?.focus();
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const handleOutside = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenu(null);
      }
    };
    const timer = setTimeout(() => {
      document.addEventListener('pointerdown', handleOutside, true);
    }, 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('pointerdown', handleOutside, true);
    };
  }, [menu]);

  // Global keyboard shortcuts
  useEffect(() => {
    if (shortcutsDisabled) return;
    const onDocKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const mod = mac ? e.metaKey : e.ctrlKey;
      if (!mod && !(e.ctrlKey && e.key === 'Tab')) return;

      const k = e.key.toLowerCase();
      const ids = projects.map((p) => p.id);
      const currentIdx = activeProjectId ? ids.indexOf(activeProjectId) : -1;

      if (mod && k === 't') {
        e.preventDefault();
        onNew();
      } else if (mod && k === 'w') {
        if (activeProjectId) {
          e.preventDefault();
          onCloseProject(activeProjectId);
        }
      } else if (e.ctrlKey && e.key === 'Tab') {
        if (ids.length > 1 && currentIdx >= 0) {
          e.preventDefault();
          const nextIdx = (currentIdx + (e.shiftKey ? -1 : 1) + ids.length) % ids.length;
          onSelectProject(ids[nextIdx]);
        }
      } else if (mod && /^[1-9]$/.test(k)) {
        const n = Number(k);
        const targetId = n === 9 ? ids[ids.length - 1] : ids[n - 1];
        if (targetId) {
          e.preventDefault();
          onSelectProject(targetId);
        }
      }
    };
    document.addEventListener('keydown', onDocKeyDown);
    return () => document.removeEventListener('keydown', onDocKeyDown);
  }, [shortcutsDisabled, mac, projects, activeProjectId, onNew, onCloseProject, onSelectProject]);

  // Drag-to-reorder handlers
  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('[data-close]')) return;
    const tabEl = target.closest<HTMLElement>('.tb-ptab');
    if (!tabEl || !stripRef.current) return;

    const tabs = Array.from(stripRef.current.querySelectorAll<HTMLElement>('.tb-ptab'));
    const i = tabs.indexOf(tabEl);
    if (i < 0) return;

    dragRef.current = {
      el: tabEl,
      i,
      to: i,
      x0: e.clientX,
      moved: false,
      tabs,
      rects: tabs.map((t) => t.getBoundingClientRect()),
      sl0: stripRef.current.scrollLeft,
    };
    try {
      tabEl.setPointerCapture(e.pointerId);
    } catch {
      // Ignore in environments without pointer capture
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    const s = stripRef.current;
    if (!d || !s) return;

    let dx = e.clientX - d.x0 + (s.scrollLeft - d.sl0);
    if (!d.moved && Math.abs(dx) < 4) return;

    if (!d.moved) {
      d.moved = true;
      d.el.setAttribute('data-drag', 'lifted');
      s.setAttribute('data-dragging', '');
      d.tabs.forEach((x) => {
        if (x !== d.el) x.setAttribute('data-shift', '');
      });
    }

    const w = d.rects[d.i].width;
    const min = -d.rects[d.i].left + d.rects[0].left;
    const max = d.rects[d.rects.length - 1].right - d.rects[d.i].right;
    dx = Math.max(min, Math.min(max, dx));
    d.el.style.transform = `translateX(${dx}px)`;

    const center = d.rects[d.i].left + w / 2 + dx;
    let to = d.i;
    d.rects.forEach((r, k) => {
      const mid = r.left + r.width / 2;
      if (k > d.i && center > mid) to = k;
      if (k < d.i && center < mid && k < to) to = k;
    });
    d.to = to;

    d.tabs.forEach((x, k) => {
      if (x === d.el) return;
      let shift = 0;
      if (d.i < to && k > d.i && k <= to) shift = -w;
      if (d.i > to && k < d.i && k >= to) shift = w;
      x.style.transform = shift ? `translateX(${shift}px)` : '';
    });
  };

  const handlePointerUp = () => {
    const d = dragRef.current;
    const s = stripRef.current;
    if (!d) return;

    const moved = d.moved;
    const fromIdx = d.i;
    const toIdx = d.to;

    // Reset inline drag attributes/transforms
    d.el.removeAttribute('data-drag');
    d.el.style.transform = '';
    if (s) s.removeAttribute('data-dragging');
    d.tabs.forEach((x) => {
      x.removeAttribute('data-shift');
      x.style.transform = '';
    });

    if (moved) {
      swallowClickRef.current = true;
      setTimeout(() => {
        swallowClickRef.current = false;
      }, 0);
      if (fromIdx !== toIdx) {
        const ids = projects.map((p) => p.id);
        const [movedId] = ids.splice(fromIdx, 1);
        ids.splice(toIdx, 0, movedId);
        const movedProj = projects.find((p) => p.id === movedId);
        if (movedProj) announce(`${movedProj.title} moved to position ${toIdx + 1}`);
        onReorderProjects(ids);
      }
    }
    dragRef.current = null;
  };

  const handleStripKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('.tb-pnew')) return;
    const tabEl = target.closest<HTMLElement>('.tb-ptab');
    if (!tabEl) return;

    const pid = tabEl.getAttribute('data-pid');
    if (!pid) return;
    const ids = projects.map((p) => p.id);
    const i = ids.indexOf(pid);
    const n = ids.length;
    if (i < 0 || n === 0) return;

    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (i + 1) % n;
    else if (e.key === 'ArrowLeft') nextIdx = (i - 1 + n) % n;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = n - 1;
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectProject(pid);
      return;
    } else if (e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) {
      e.preventDefault();
      onCloseProject(pid);
      return;
    } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      e.preventDefault();
      const r = tabEl.getBoundingClientRect();
      setMenu({ pid, x: r.left, y: r.bottom });
      return;
    }

    if (nextIdx >= 0) {
      e.preventDefault();
      const nextEl = stripRef.current?.querySelector<HTMLElement>(`[data-pid="${CSS.escape(ids[nextIdx])}"]`);
      if (nextEl) {
        stripRef.current?.querySelectorAll<HTMLElement>('.tb-ptab').forEach((t) => {
          t.tabIndex = -1;
        });
        nextEl.tabIndex = 0;
        nextEl.focus();
        nextEl.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      }
    }
  };

  const showTip = (e: React.SyntheticEvent) => {
    const target = (e.target as HTMLElement).closest<HTMLElement>('[data-tip]');
    if (!target) return;
    const text = target.getAttribute('data-tip');
    if (!text) return;
    const r = target.getBoundingClientRect();
    setTip({
      text,
      left: Math.max(8, r.left + r.width / 2),
      top: r.bottom + 6,
    });
  };

  const hideTip = () => setTip(null);

  const handleMenuAction = (act: 'close' | 'others' | 'right' | 'show', pid: string) => {
    setMenu(null);
    if (act === 'close') onCloseProject(pid);
    else if (act === 'others') onCloseOtherProjects(pid);
    else if (act === 'right') onCloseProjectsToRight(pid);
    else if (act === 'show') onShowInProjects(pid);
  };

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!menuRef.current || !menu) return;
    const rows = Array.from(menuRef.current.querySelectorAll<HTMLElement>('.ds-row:not([aria-disabled="true"])'));
    const k = rows.indexOf(document.activeElement as HTMLElement);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      rows[(k + 1) % rows.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      rows[(k - 1 + rows.length) % rows.length]?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const activeRow = rows[k];
      const act = activeRow?.getAttribute('data-act') as 'close' | 'others' | 'right' | 'show' | null;
      if (act) handleMenuAction(act, menu.pid);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      const pid = menu.pid;
      setMenu(null);
      focusTab(pid);
    } else if (e.key === 'Tab') {
      e.preventDefault();
      setMenu(null);
    }
  };

  const menuProjIndex = menu ? projects.findIndex((p) => p.id === menu.pid) : -1;
  const menuProj = menu ? projects[menuProjIndex] : null;
  const disableOthers = projects.length < 2;
  const disableRight = menuProjIndex < 0 || menuProjIndex >= projects.length - 1;

  return (
    <div
      ref={hostRef}
      className="tb-projects no-drag"
      onPointerOver={showTip}
      onPointerOut={hideTip}
      onFocus={showTip}
      onBlur={hideTip}
    >
      <div
        ref={stripRef}
        className="tb-strip"
        role="tablist"
        aria-label="Projects"
        data-fade={fade ?? undefined}
        onScroll={updateFade}
        onKeyDown={handleStripKeyDown}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        {projects.map((p) => {
          const on = p.id === activeProjectId;
          return (
            <div
              key={p.id}
              className="tb-ptab"
              role="tab"
              id={`tb-p-${p.id}`}
              data-pid={p.id}
              aria-selected={on}
              aria-controls="tb-versions"
              tabIndex={on ? 0 : -1}
              title={p.title}
              onClick={(e) => {
                if (swallowClickRef.current) return;
                if ((e.target as HTMLElement).closest('[data-close]')) {
                  onCloseProject(p.id);
                  return;
                }
                if (p.id !== activeProjectId) {
                  announce(p.title);
                  onSelectProject(p.id);
                }
              }}
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onCloseProject(p.id);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ pid: p.id, x: e.clientX, y: e.clientY });
              }}
            >
              <span className="tb-ptab__title">{p.title}</span>
              {showVersionTag && p.activeVersionName && (
                <span className="tb-ptab__vtag">{p.activeVersionName}</span>
              )}
              <span
                className="tb-x"
                role="button"
                tabIndex={-1}
                data-close
                aria-label={`Close ${p.title}`}
              >
                <CloseIcon />
              </span>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className="tb-pnew"
        aria-label="Open project"
        data-tip={`Open project  ${mac ? '⌘T' : 'Ctrl+T'}`}
        onClick={onNew}
      >
        <PlusIcon />
      </button>

      <div className="tb-live" aria-live="polite">
        {liveText}
      </div>

      {menu &&
        menuProj &&
        createPortal(
          <div
            ref={menuRef}
            className="ds-menu tb-menu"
            role="menu"
            aria-label={menuProj.title}
            data-state="open"
            style={{
              left: `${menuPos ? menuPos.left : menu.x}px`,
              top: `${menuPos ? menuPos.top : menu.y + 4}px`,
            }}
            onKeyDown={handleMenuKeyDown}
          >
            <div
              className="ds-row"
              role="menuitem"
              tabIndex={-1}
              data-act="close"
              onClick={() => handleMenuAction('close', menu.pid)}
            >
              <span className="ds-row__label">Close</span>
              <span className="ds-row__meta">{mac ? '⌘W' : 'Ctrl+W'}</span>
            </div>
            <div
              className="ds-row"
              role="menuitem"
              tabIndex={-1}
              data-act="others"
              aria-disabled={disableOthers ? 'true' : undefined}
              onClick={() => !disableOthers && handleMenuAction('others', menu.pid)}
            >
              <span className="ds-row__label">Close other tabs</span>
            </div>
            <div
              className="ds-row"
              role="menuitem"
              tabIndex={-1}
              data-act="right"
              aria-disabled={disableRight ? 'true' : undefined}
              onClick={() => !disableRight && handleMenuAction('right', menu.pid)}
            >
              <span className="ds-row__label">Close tabs to the right</span>
            </div>
            <div className="ds-menu__sep" role="separator" />
            <div
              className="ds-row"
              role="menuitem"
              tabIndex={-1}
              data-act="show"
              onClick={() => handleMenuAction('show', menu.pid)}
            >
              <span className="ds-row__label">Show in Projects</span>
            </div>
          </div>,
          document.body
        )}

      {tip &&
        createPortal(
          <div
            className="tb-tip"
            role="tooltip"
            data-on=""
            style={{
              left: `${tip.left}px`,
              top: `${tip.top}px`,
              transform: 'translateX(-50%)',
            }}
          >
            {tip.text}
          </div>,
          document.body
        )}
    </div>
  );
};
