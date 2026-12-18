import React, { useState, useRef, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import {
  HardHat,
  ListChecks,
  Map as MapIcon,
  FileText,
  Camera,
  Users,
  Settings,
  ChevronDown,
  Search,
  SlidersHorizontal,
  WifiOff,
  RefreshCw,
  Bell,
  Menu,
  MapPinPlus,
  LogOut,
  Building2,
  CheckCircle2,
  ChevronRight,
  X
} from 'lucide-react';
import { umbcBuildings, getBuildingById } from '../data/umbcBuildings';
import { ROLE_LABELS } from '../data/rbac';
import { announce } from '../ui/announce';
import './AppShell.css';

/* ------------------------------------------------------------------ */
/* Constants & helpers                                                 */
/* ------------------------------------------------------------------ */

const NAV_WORKSPACE = [
  { id: 'dashboard', label: 'Dashboard', icon: ListChecks },
  { id: 'documents', label: 'Documents', icon: FileText },
  { id: 'photos', label: 'Photos', icon: Camera }
];

// Pages that show the floating New punch button on small screens
const MOBILE_NEW_PUNCH_PAGES = ['dashboard', 'documents', 'photos'];

const NAV_MANAGE = [
  { id: 'team', label: 'Team', icon: Users },
  { id: 'settings', label: 'Settings', icon: Settings }
];

const getInitials = (name = '') =>
  name.trim().split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

const getShortcutLabel = () =>
  typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)
    ? '⌘K'
    : 'Ctrl K';

const formatRoleLabel = (role = '') =>
  ROLE_LABELS[String(role || '').trim().toLowerCase()]
  ?? (role ? role.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : 'Field Member');

/** Calls onDismiss('outside' | 'escape') while `active` is true. */
function useDismiss(ref, active, onDismiss) {
  const handler = useRef(onDismiss);
  useEffect(() => {
    handler.current = onDismiss;
  });

  useEffect(() => {
    if (!active) return undefined;
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) handler.current('outside');
    };
    const onKey = (e) => {
      if (e.key === 'Escape') handler.current('escape');
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [ref, active]);
}

/* ------------------------------------------------------------------ */
/* Small components                                                    */
/* ------------------------------------------------------------------ */

function NavButton({ item, active, collapsed, onClick }) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      className={`nav-btn${active ? ' is-active' : ''}`}
      onClick={onClick}
      title={collapsed ? item.label : undefined}
      aria-label={collapsed ? item.label : undefined}
      aria-current={active ? 'page' : undefined}
      data-collapsed={collapsed || undefined}
    >
      <span className="nav-btn__pill">
        <Icon size={19} strokeWidth={active ? 2.3 : 1.9} aria-hidden="true" />
        {collapsed && item.badge != null && (
          <span className="nav-btn__dot" aria-label={`${item.badge} open items`} />
        )}
      </span>
      {!collapsed && <span className="nav-btn__label">{item.label}</span>}
      {!collapsed && item.badge != null && <span className="nav-btn__badge">{item.badge}</span>}
    </button>
  );
}

function Avatar({ user, size = 34 }) {
  const [failed, setFailed] = useState(false);
  const avatarUrl = user?.avatar_url || user?.avatar;
  useEffect(() => setFailed(false), [avatarUrl]);

  const style = { width: size, height: size };

  if (avatarUrl && !failed) {
    return (
      <img
        className="avatar"
        style={style}
        src={avatarUrl}
        alt=""
        title={user?.name}
        onError={() => setFailed(true)}
      />
    );
  }
  return (
    <div className="avatar avatar--fallback" style={style} title={user?.name} aria-hidden="true">
      {getInitials(user?.name) || '?'}
    </div>
  );
}

/** Real sync state: offline, sending, changes waiting (tap to send), or all synced. */
function syncMessage(state, waiting) {
  if (state === 'offline') {
    return waiting > 0
      ? `You’re offline. ${waiting} ${waiting === 1 ? 'change' : 'changes'} will sync when you reconnect.`
      : 'You’re offline. Changes will sync when you reconnect.';
  }
  if (state === 'syncing') return null;
  return waiting > 0 ? `${waiting} ${waiting === 1 ? 'change' : 'changes'} waiting to sync.` : 'All changes synced.';
}

function SyncBadge({ state, queuedCount = 0, onToggle }) {
  const waiting = Number(queuedCount) || 0;
  const waitingText = `${waiting} waiting to sync`;

  // Tell screen-reader users when the sync state changes (not on first load)
  const message = syncMessage(state, waiting);
  const lastMessage = useRef(message);
  useEffect(() => {
    if (!message || message === lastMessage.current) return;
    lastMessage.current = message;
    announce(message);
  }, [message]);

  if (state === 'syncing') {
    return (
      <span className="sync-badge" data-state="syncing">
        <RefreshCw size={12} className="sync-badge__spin" aria-hidden="true" />
        <span className="sync-badge__text">Syncing…</span>
      </span>
    );
  }
  if (state === 'offline') {
    return (
      <span className="sync-badge" data-state="offline" title="Changes are saved on this device and sent when you reconnect.">
        <WifiOff size={13} aria-hidden="true" />
        <span className="sync-badge__text">{waiting > 0 ? `Offline · ${waiting} waiting` : 'Offline'}</span>
      </span>
    );
  }
  if (waiting > 0) {
    return (
      <button type="button" className="sync-badge" data-state="waiting" onClick={onToggle} title="Send waiting changes now" aria-label={`${waitingText}. Sync now`}>
        <RefreshCw size={12} aria-hidden="true" />
        <span className="sync-badge__text">{waitingText}</span>
      </button>
    );
  }
  return (
    <span className="sync-badge" data-state="synced" title="All changes have reached the server.">
      <span className="sync-badge__dot" aria-hidden="true" />
      <span className="sync-badge__text">Synced</span>
    </span>
  );
}

function NotificationsMenu({ notifications, onMarkAllRead }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(ref, open, () => setOpen(false));

  const unreadCount = notifications.filter((n) => n.unread).length;

  return (
    <div className="notif" ref={ref}>
      <button
        type="button"
        className="btn-icon"
        onClick={() => setOpen((o) => !o)}
        aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'}
        aria-haspopup="true"
        aria-expanded={open}
        title="Notifications"
        style={{ position: 'relative' }}
      >
        <Bell size={19} aria-hidden="true" />
        {unreadCount > 0 && <span className="notif__dot" />}
      </button>

      {open && (
        <div className="floating-hud notif__panel">
          <div className="notif__head">
            <span className="notif__title">Notifications</span>
            <button
              type="button"
              className="notif__mark"
              onClick={onMarkAllRead}
              disabled={unreadCount === 0}
            >
              Mark all read
            </button>
          </div>

          {notifications.length === 0 ? (
            <div className="notif__empty">You're all caught up</div>
          ) : (
            <div className="notif__list">
              {notifications.map((n) => (
                <div key={n.id} className={`notif__item${n.unread ? ' is-unread' : ''}`}>
                  <div className="notif__item-title">{n.title}</div>
                  <div className="notif__item-text">{n.text}</div>
                  <div className="notif__item-time">{n.time}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function UserAccountMenu({ user, onOpenSettings, onLogout }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useDismiss(ref, open, () => setOpen(false));

  return (
    <div className="user-menu" ref={ref}>
      <button
        type="button"
        className="user-menu__trigger"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="true"
        aria-expanded={open}
        title={`${user?.name || 'Field User'} (${formatRoleLabel(user?.role)})`}
      >
        {/* The initials are decorative; the button's name says whose menu it is */}
        <span aria-hidden="true" style={{ display: 'inline-flex' }}><Avatar user={user} size={34} /></span>
        <span className="sr-only">{`Account menu for ${user?.name || 'Field User'}`}</span>
      </button>

      {open && (
        <div className="floating-hud user-menu__panel" role="menu">
          <div className="user-menu__profile">
            <Avatar user={user} size={42} />
            <div className="user-menu__info">
              <div className="user-menu__name">{user?.name || 'Field User'}</div>
              {user?.email && <div className="user-menu__email">{user.email}</div>}
              <div className="user-menu__role">{formatRoleLabel(user?.role)}</div>
            </div>
          </div>

          <div className="user-menu__actions">
            <button
              type="button"
              className="user-menu__item"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
            >
              <Settings size={15} aria-hidden="true" />
              <span>Profile and settings</span>
            </button>
            <button
              type="button"
              className="user-menu__item user-menu__item--danger"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onLogout();
              }}
            >
              <LogOut size={15} aria-hidden="true" />
              <span>Sign out</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Building & floor selector                                           */
/* ------------------------------------------------------------------ */

function BuildingFloorSelector({
  selectedBuildingId,
  selectedFloorId,
  onSelectBuilding,
  onSelectFloor
}) {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState('building'); // 'building' | 'floor' (mobile stepper)
  const [query, setQuery] = useState('');
  const [hoveredId, setHoveredId] = useState(selectedBuildingId || umbcBuildings[0]?.id);

  const rootRef = useRef(null);
  const panelRef = useRef(null);
  const buildingBtnRef = useRef(null);
  const floorBtnRef = useRef(null);
  const searchRef = useRef(null);
  const buildingsRef = useRef(null);
  const floorsRef = useRef(null);
  const [desktopPanelOffset, setDesktopPanelOffset] = useState(0);

  useLayoutEffect(() => {
    if (!open) {
      setDesktopPanelOffset(0);
      return undefined;
    }

    const clampToViewport = () => {
      const vw = window.innerWidth || 0;
      if (!vw || vw <= 1180) {
        setDesktopPanelOffset(0);
        return;
      }
      const rootEl = rootRef.current;
      const panelEl = panelRef.current;
      if (!rootEl || !panelEl) return;
      const rootRect = rootEl.getBoundingClientRect();
      const panelWidth = panelEl.offsetWidth || panelEl.getBoundingClientRect().width;
      if (!panelWidth || !rootRect.width) return;

      const margin = 16;
      const maxLeft = vw - margin - panelWidth;
      if (rootRect.left > maxLeft) {
        setDesktopPanelOffset(Math.round(Math.max(margin - rootRect.left, maxLeft - rootRect.left)));
      } else if (rootRect.left < margin) {
        setDesktopPanelOffset(Math.round(margin - rootRect.left));
      } else {
        setDesktopPanelOffset(0);
      }
    };

    clampToViewport();
    window.addEventListener('resize', clampToViewport);
    return () => window.removeEventListener('resize', clampToViewport);
  }, [open, selectedBuildingId, selectedFloorId]);

  const selected = getBuildingById(selectedBuildingId);
  const preview = getBuildingById(hoveredId) || selected || umbcBuildings[0];

  const filtered = useMemo(() => {
    const q = query.toLowerCase().trim();
    if (!q) return umbcBuildings;
    return umbcBuildings.filter(
      (b) => b.name.toLowerCase().includes(q) || b.id.toLowerCase().includes(q)
    );
  }, [query]);

  const close = useCallback((returnFocus = false) => {
    setOpen(false);
    setQuery(''); // reopening should never show a stale filter
    if (returnFocus) buildingBtnRef.current?.focus();
  }, []);

  useDismiss(rootRef, open, (reason) => close(reason === 'escape'));

  useEffect(() => {
    if (!open || typeof window === 'undefined') return;
    const isCoarsePointer = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (!isCoarsePointer) {
      searchRef.current?.focus();
    }
  }, [open]);

  const openAt = (nextStep) => {
    if (open && step === nextStep) {
      close();
      return;
    }
    setStep(nextStep);
    setHoveredId(selectedBuildingId || umbcBuildings[0]?.id); // sync preview with selection
    setOpen(true);
  };

  const pickBuilding = (id) => {
    setHoveredId(id);
    onSelectBuilding(id);
    setStep('floor');
  };

  const pickFloor = (floor, buildingId) => {
    onSelectFloor(floor, buildingId);
    close(true);
  };

  const clearSelection = () => {
    onSelectBuilding(null);
    setHoveredId(umbcBuildings[0]?.id || null);
    setStep('building');
    searchRef.current?.focus();
  };

  /* Keyboard: search -> buildings -> floors */
  const buildingButtons = () => [...(buildingsRef.current?.querySelectorAll('[data-building]') || [])];
  const floorButtons = () => [...(floorsRef.current?.querySelectorAll('[data-floor]') || [])];

  const move = (list, dir) => {
    if (!list.length) return;
    const idx = list.indexOf(document.activeElement);
    const next = list[Math.min(Math.max(idx + dir, 0), list.length - 1)];
    next?.focus();
  };

  const onSearchKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      buildingButtons()[0]?.focus();
    } else if (e.key === 'Enter' && filtered.length === 1) {
      e.preventDefault();
      const target = filtered[0];
      pickBuilding(target.id);
      if (target.floors.length > 0) {
        requestAnimationFrame(() => floorButtons()[0]?.focus());
      }
    }
  };

  const onBuildingKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(buildingButtons(), 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const list = buildingButtons();
      if (list.indexOf(document.activeElement) <= 0) searchRef.current?.focus();
      else move(list, -1);
    } else if (e.key === 'ArrowRight' && preview?.floors.length) {
      e.preventDefault();
      setStep('floor');
      requestAnimationFrame(() => floorButtons()[0]?.focus());
    }
  };

  const onFloorKeyDown = (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(floorButtons(), 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(floorButtons(), -1);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setStep('building');
      requestAnimationFrame(() =>
        buildingsRef.current?.querySelector(`[data-building="${preview?.id}"]`)?.focus()
      );
    }
  };

  const floorCount = (n) => `${n} ${n === 1 ? 'floor' : 'floors'}`;

  return (
    <div className="selector" ref={rootRef}>
      <div className="selector__group">
        <button
          ref={buildingBtnRef}
          type="button"
          id="building-btn"
          className={`sel-btn${selected ? ' has-value' : ''}${open && step === 'building' ? ' is-open' : ''}`}
          onClick={() => openAt('building')}
          aria-haspopup="dialog"
          aria-expanded={open}
          title="Select building"
        >
          <Building2 size={14} className="sel-btn__icon" aria-hidden="true" />
          <span className="sel-btn__value">
            <span>{selected ? selected.name : 'Select building'}</span>
            <ChevronDown size={13} className="sel-btn__chevron" color="var(--text-muted)" aria-hidden="true" />
          </span>
        </button>

        {selected && (
          <>
            <span className="selector__divider" aria-hidden="true" />
            <button
              ref={floorBtnRef}
              type="button"
              id="floor-btn"
              className={`sel-btn sel-btn--floor${selectedFloorId ? ' has-value' : ''}${
                open && step === 'floor' ? ' is-open' : ''
              }`}
              onClick={() => openAt('floor')}
              aria-haspopup="dialog"
              aria-expanded={open}
              title={`Select level in ${selected.name}`}
            >
              <MapIcon size={14} className="sel-btn__icon" aria-hidden="true" />
              <span className="sel-btn__value">
                <span>{selectedFloorId || 'Select level'}</span>
                <ChevronDown size={13} className="sel-btn__chevron" color="var(--text-muted)" aria-hidden="true" />
              </span>
            </button>
          </>
        )}
      </div>

      {open && (
        <div
          ref={panelRef}
          className="floating-hud sel-panel"
          style={desktopPanelOffset ? { left: `${desktopPanelOffset}px` } : undefined}
          role="dialog"
          aria-label="Building and level navigator"
        >
          <div className="sel-panel__head">
            <div className="sel-panel__title-row">
              <div className="sel-panel__title">
                <Building2 size={16} color="var(--amber)" aria-hidden="true" />
                <span>Choose building and floor</span>
              </div>
              <div className="sel-panel__path-wrap">
                <div className="sel-panel__path">
                  {selected ? (
                    <>
                      <strong>{selected.name}</strong>
                      {selectedFloorId && <em> · {selectedFloorId}</em>}
                    </>
                  ) : (
                    'Choose a building'
                  )}
                </div>
                {selected && (
                  <button
                    type="button"
                    className="sel-panel__clear"
                    onClick={clearSelection}
                    aria-label="Clear selected building and level"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="sel-search">
              <Search size={14} color="var(--text-muted)" aria-hidden="true" />
              <input
                ref={searchRef}
                id="building-search-input"
                name="buildingSearch"
                type="text"
                className="sel-search__input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onSearchKeyDown}
                placeholder={`Search ${umbcBuildings.length} buildings (e.g. Engineering, Sciences, Library)…`}
                aria-label="Search buildings"
              />
              {query && (
                <button
                  type="button"
                  className="sel-search__clear"
                  onClick={() => setQuery('')}
                  aria-label="Clear building search"
                >
                  <X size={13} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="mobile-step-tabs" style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className={`sel-step sel-step--building${step === 'building' ? ' is-active' : ''}`}
                onClick={() => setStep('building')}
              >
                1. Building {selected ? `(${selected.name.split(' ')[0]})` : ''}
              </button>
              <button
                type="button"
                className={`sel-step sel-step--floor${step === 'floor' ? ' is-active' : ''}`}
                onClick={() => selected && setStep('floor')}
                disabled={!selected}
              >
                2. Floor {selectedFloorId ? `(${selectedFloorId})` : ''}
              </button>
            </div>
          </div>

          <div className="sel-panel__body">
            {/* Buildings */}
            <div
              ref={buildingsRef}
              className={`buildings-column${step === 'floor' ? ' hide-on-mobile' : ''}`}
              onKeyDown={onBuildingKeyDown}
            >
              <div className="col-label">Buildings ({filtered.length})</div>

              {filtered.map((b) => {
                const isSelected = selectedBuildingId === b.id;
                const isPreviewed = hoveredId === b.id;
                const hasFloors = b.floors.length > 0;
                return (
                  <button
                    key={b.id}
                    type="button"
                    data-building={b.id}
                    className={`b-row${isSelected ? ' is-selected' : ''}${isPreviewed ? ' is-previewed' : ''}`}
                    onMouseEnter={() => setHoveredId(b.id)}
                    onFocus={() => setHoveredId(b.id)}
                    onClick={() => pickBuilding(b.id)}
                    aria-pressed={isSelected}
                  >
                    <span className="b-row__text">
                      <div className="b-row__name">{b.name}</div>
                      <div className="b-row__meta">
                        {hasFloors ? floorCount(b.floors.length) : 'No floors'}
                      </div>
                    </span>
                    <span className="b-row__icons">
                      {isSelected && <CheckCircle2 size={14} color="var(--amber)" aria-hidden="true" />}
                      {hasFloors && <ChevronRight size={14} color="var(--text-muted)" aria-hidden="true" />}
                    </span>
                  </button>
                );
              })}

              {filtered.length === 0 && (
                <div className="panel-empty">No buildings match “{query}”. Try a building name or number.</div>
              )}
            </div>

            {/* Floors */}
            <div
              ref={floorsRef}
              className={`floors-column${step === 'building' ? ' hide-on-mobile' : ''}`}
              onKeyDown={onFloorKeyDown}
            >
              {preview ? (
                <>
                  <div className="floors-head">
                    <div className="col-label">Available floors</div>
                    <div className="floors-head__row">
                      <span>{preview.name}</span>
                      <span className="floors-head__count">{floorCount(preview.floors.length)}</span>
                    </div>
                  </div>

                  {preview.floors.length > 0 ? (
                    <div className="floor-list">
                      {preview.floors.map((floor) => {
                        const isFloorSelected =
                          selectedBuildingId === preview.id && selectedFloorId === floor;
                        return (
                          <button
                            key={floor}
                            type="button"
                            data-floor={floor}
                            className={`f-row${isFloorSelected ? ' is-selected' : ''}`}
                            onClick={() => pickFloor(floor, preview.id)}
                            aria-pressed={isFloorSelected}
                          >
                            <span className="f-row__label">
                              <span className="f-row__dot" aria-hidden="true" />
                              <span>{floor}</span>
                            </span>
                            {isFloorSelected && <CheckCircle2 size={14} color="#FFFFFF" aria-hidden="true" />}
                          </button>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="floors-empty">
                      <p>No floor levels defined for this facility.</p>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        style={{ fontSize: 12, height: 32 }}
                        onClick={() => pickFloor('Ground Floor', preview.id)}
                      >
                        Select facility
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <div className="panel-empty">Pick a building on the left to see its floors.</div>
              )}
            </div>
          </div>

          <div className="sel-panel__foot" aria-hidden="true">
            <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
            <span><kbd>→</kbd> Floors</span>
            <span><kbd>Enter</kbd> Select</span>
            <span><kbd>Esc</kbd> Close</span>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* AppShell (Gmail-inspired full-width topbar + collapsible icon rail) */
/* ------------------------------------------------------------------ */

export default function AppShell({
  activeModule,
  onNavigate,
  onBrandClick,
  // UMBC building & floor selection
  selectedBuildingId,
  selectedFloorId,
  onSelectUmbcBuilding,
  onSelectUmbcFloor,
  currentUser,
  openPunchCount = 0,
  syncState, // 'synced' | 'syncing' | 'offline'
  queuedCount = 0,
  onToggleSyncState,
  onOpenQuickSearch,
  onNewPunch,
  onLogout,
  initialNotifications = [],
  children
}) {
  // Rail shows labels on wide screens (1280 px and up) until the user collapses it
  const wideQuery = '(min-width: 1280px)';
  const [isRailCollapsed, setIsRailCollapsed] = useState(
    () => !(typeof window !== 'undefined' && window.matchMedia?.(wideQuery).matches)
  );
  const railTouched = useRef(false);
  useEffect(() => {
    const mq = typeof window !== 'undefined' ? window.matchMedia?.(wideQuery) : null;
    if (!mq) return undefined;
    const onChange = (e) => { if (!railTouched.current) setIsRailCollapsed(!e.matches); };
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);
  const [notifications, setNotifications] = useState(initialNotifications);

  const shortcut = useMemo(getShortcutLabel, []);

  const markAllRead = useCallback(
    () => setNotifications((prev) => prev.map((n) => ({ ...n, unread: false }))),
    []
  );

  // Open punch count rides on the Dashboard item (hidden when zero)
  const workspaceItems = useMemo(
    () =>
      NAV_WORKSPACE.map((item) =>
        item.id === 'dashboard' && openPunchCount > 0 ? { ...item, badge: openPunchCount } : item
      ),
    [openPunchCount]
  );

  const mobileItems = [...NAV_WORKSPACE, ...NAV_MANAGE];
  // Below 820px the rail (and its New punch button) is hidden, so the action
  // floats above the tab bar instead. The viewer has its own "New punch here" tool.
  const showMobileNewPunch = Boolean(onNewPunch) && MOBILE_NEW_PUNCH_PAGES.includes(activeModule);

  const handleNewPunch = () => {
    if (onNewPunch) onNewPunch();
    else onNavigate('blueprints');
  };

  return (
    <div className="app-shell">
      {/* ---------------- Full-width Topbar ---------------- */}
      <header className="topbar">
        <div className="topbar__left">
          <button
            type="button"
            className="btn-icon topbar__menu-btn"
            onClick={() => { railTouched.current = true; setIsRailCollapsed((c) => !c); }}
            title={isRailCollapsed ? 'Expand main menu' : 'Collapse main menu'}
            aria-label={isRailCollapsed ? 'Expand main menu' : 'Collapse main menu'}
            aria-expanded={!isRailCollapsed}
          >
            <Menu size={20} aria-hidden="true" />
          </button>

          <button
            type="button"
            className="topbar__brand"
            onClick={() => (onBrandClick ? onBrandClick() : onNavigate('dashboard'))}
            title="Go to dashboard"
            aria-label="PunchList Pro, go to dashboard"
          >
            <div className="topbar__logo">
              <HardHat size={19} color="#FFFFFF" strokeWidth={2.4} aria-hidden="true" />
            </div>
            <div className="topbar__name">
              PunchList <span>PRO</span>
            </div>
          </button>
        </div>

        <div className="topbar__center">
          <button
            type="button"
            className="search-pill"
            onClick={onOpenQuickSearch}
            title="Quick search (Ctrl+K)"
            aria-keyshortcuts="Control+K Meta+K"
          >
            <Search size={17} className="search-pill__icon" aria-hidden="true" />
            <span className="search-pill__label">Search pins and sheets</span>
            <span className="search-pill__meta" aria-hidden="true">
              <kbd>{shortcut}</kbd>
              <SlidersHorizontal size={15} className="search-pill__filter" aria-hidden="true" />
            </span>
          </button>

          <BuildingFloorSelector
            selectedBuildingId={selectedBuildingId}
            selectedFloorId={selectedFloorId}
            onSelectBuilding={onSelectUmbcBuilding}
            onSelectFloor={onSelectUmbcFloor}
          />
        </div>

        <div className="topbar__right">
          <SyncBadge state={syncState} queuedCount={queuedCount} onToggle={onToggleSyncState} />

          <div className="topbar__actions">
            <NotificationsMenu notifications={notifications} onMarkAllRead={markAllRead} />

            <button
              type="button"
              className={`btn-icon topbar__settings-btn${activeModule === 'settings' ? ' is-active' : ''}`}
              onClick={() => onNavigate('settings')}
              title="Settings"
              aria-label="Settings"
            >
              <Settings size={19} aria-hidden="true" />
            </button>
          </div>

          <UserAccountMenu
            user={currentUser}
            onOpenSettings={() => onNavigate('settings')}
            onLogout={onLogout}
          />
        </div>
      </header>

      {/* ---------------- Body: Left Rail + Framed Content ---------------- */}
      <div className="shell-body">
        <aside
          className={`desktop-rail rail${isRailCollapsed ? ' is-collapsed' : ''}`}
          aria-label="Sidebar navigation"
        >
          {onNewPunch && (
            <div className="rail__compose-wrap">
              <button
                type="button"
                className="rail__compose"
                onClick={handleNewPunch}
                title="New punch item"
                aria-label="New punch item"
              >
                <MapPinPlus size={20} strokeWidth={2.2} aria-hidden="true" />
                {!isRailCollapsed && <span className="rail__compose-label">New punch</span>}
              </button>
            </div>
          )}

          <nav className="rail__nav" aria-label="Main">
            <div className="rail__section">
              {!isRailCollapsed && <div className="rail__group-label">Workspace</div>}
              <div className="rail__group">
                {workspaceItems.map((item) => (
                  <NavButton
                    key={item.id}
                    item={item}
                    active={activeModule === item.id}
                    collapsed={isRailCollapsed}
                    onClick={() => onNavigate(item.id)}
                  />
                ))}
              </div>
            </div>

            <div className="rail__divider" aria-hidden="true" />

            <div className="rail__section">
              {!isRailCollapsed && <div className="rail__group-label">Manage</div>}
              <div className="rail__group">
                {NAV_MANAGE.map((item) => (
                  <NavButton
                    key={item.id}
                    item={item}
                    active={activeModule === item.id}
                    collapsed={isRailCollapsed}
                    onClick={() => onNavigate(item.id)}
                  />
                ))}
              </div>
            </div>
          </nav>

          {!isRailCollapsed && (
            <div className="rail__footer">
              <div className="rail__user">
                <div className="rail__user-name">{currentUser?.name || 'Field User'}</div>
                <div className="rail__user-role">{formatRoleLabel(currentUser?.role)}</div>
              </div>
              <button
                type="button"
                className="btn-icon rail__logout"
                onClick={onLogout}
                title="Sign out"
                aria-label="Sign out"
              >
                <LogOut size={16} aria-hidden="true" />
              </button>
            </div>
          )}
        </aside>

        <div className={`shell-main${showMobileNewPunch ? ' has-mobile-new-punch' : ''}`}>
          <main className="shell-content">{children}</main>

          {showMobileNewPunch && (
            <button
              type="button"
              className="mobile-new-punch"
              onClick={handleNewPunch}
              aria-label="New punch item"
            >
              <MapPinPlus size={22} strokeWidth={2.2} aria-hidden="true" />
              <span className="mobile-new-punch__label">New punch</span>
            </button>
          )}

          {/* Mobile bottom tab bar (<820px) */}
          <nav className="mobile-tab-bar" aria-label="Main">
            {mobileItems.map((item) => {
              const Icon = item.icon;
              const active = activeModule === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`tab-btn${active ? ' is-active' : ''}`}
                  onClick={() => onNavigate(item.id)}
                  aria-current={active ? 'page' : undefined}
                >
                  <Icon size={18} aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </div>
    </div>
  );
}
