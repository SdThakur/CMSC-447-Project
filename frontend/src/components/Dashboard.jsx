import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import {
  Layers,
  Upload,
  AlertTriangle,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Check,
  ChevronRight,
  ClipboardList,
  Inbox,
  RotateCcw,
  Download,
  FileText,
  FileSpreadsheet,
  Loader2,
  MapPinPlus,
  UserCheck,
  X,
} from 'lucide-react';
import { TRADES } from '../data/constants';
import { api } from '../services/api';
import { resolvePinAssignee, isAssignedToUser, fetchAssignablePartners, assignmentPayload } from '../utils/pinNormalize';
import { relativeTime, exactTime, parseWhen, sentenceCase, isAccountEvent } from '../utils/activityFormat';
import { Button, Chip, EmptyState, SearchInput, Select, StatusChip } from '../ui';
import './Dashboard.css';

const DISCIPLINE_TO_TRADE = {
  architectural: 'AC',
  mechanical: 'MP',
  plumbing: 'MP',
  electrical: 'EL',
  fire: 'FP',
  'fire protection': 'FP',
  structural: 'ST',
  glazing: 'GL',
  drywall: 'DW',
  flooring: 'FL',
};

function resolveTradeInfo(punch) {
  const raw = (punch?.trade || punch?.stamp_initials || '').toString().trim().toUpperCase();
  if (raw && TRADES[raw]) return TRADES[raw];
  const disc = (punch?.discipline || '').toString().trim().toLowerCase();
  const mappedCode = DISCIPLINE_TO_TRADE[disc];
  if (mappedCode && TRADES[mappedCode]) return TRADES[mappedCode];
  if (raw) return { code: raw.slice(0, 2), name: raw, color: 'var(--graphite-60)' };
  return TRADES.AC || { code: 'AC', name: 'Architectural', color: 'var(--graphite-60)' };
}

function formatPunchId(punch) {
  if (punch?.item_number != null) return `#${punch.item_number}`;
  const id = String(punch?.id || '');
  if (id.startsWith('pin-')) return `#${id.slice(4, 10).toUpperCase()}`;
  return id || '—';
}

/** open | progress | review | resolved */
export function statusKey(status = '') {
  const s = String(status || '').toLowerCase();
  if (s === 'resolved' || s === 'closed') return 'resolved';
  if (s.includes('review') || s.startsWith('submitted')) return 'review';
  if (s.includes('progress')) return 'progress';
  return 'open';
}

const isClosed = (p) => statusKey(p.status) === 'resolved';
const isCritical = (p) => String(p.priority || '').toLowerCase() === 'critical' && !isClosed(p);

const STATUS_SEGMENTS = [
  { key: 'open', label: 'Open', chip: 'open' },
  { key: 'progress', label: 'In progress', chip: 'in progress' },
  { key: 'review', label: 'In review', chip: 'in review' },
  { key: 'resolved', label: 'Resolved', chip: 'resolved' },
];
const FILTER_KEYS = new Set(['all', 'critical', ...STATUS_SEGMENTS.map((s) => s.key)]);
const FILTER_LABEL = { all: 'All items', critical: 'Critical', open: 'Open', progress: 'In progress', review: 'In review', resolved: 'Resolved' };

const PRIORITY = {
  critical: { tone: 'danger', label: 'Critical', weight: 4 },
  high: { tone: 'hold', label: 'High', weight: 3 },
  medium: { tone: 'neutral', label: 'Medium', weight: 2 },
  low: { tone: 'muted', label: 'Low', weight: 1 },
};
const STATUS_WEIGHT = { open: 1, progress: 2, review: 3, resolved: 4 };

function readStatusFromUrl() {
  if (typeof window === 'undefined') return 'all';
  const v = new URLSearchParams(window.location.search).get('status');
  return v && FILTER_KEYS.has(v) ? v : 'all';
}

function writeUrlParam(name, value) {
  if (typeof window === 'undefined') return;
  const url = new URL(window.location.href);
  if (value == null) url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  if (url.href !== window.location.href) {
    window.history.replaceState(window.history.state, '', url);
  }
}

function writeStatusToUrl(key) {
  writeUrlParam('status', key === 'all' ? null : key);
}

function readMineFromUrl() {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('mine') === '1';
}

// Status values the bulk action can set (the server checks each change)
const BULK_STATUSES = [
  { value: 'Open', label: 'Open' },
  { value: 'In Progress', label: 'In progress' },
  { value: 'In Review', label: 'In review' },
  { value: 'Resolved', label: 'Resolved' },
];

/** Re-render every minute so "10 min ago" stays true. */
function useNow(intervalMs = 60000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** Relative time; hover shows the exact time, tap toggles it (long-press friendly). */
function ActivityTime({ when, fallback, now }) {
  const [exact, setExact] = useState(false);
  const d = parseWhen(when);
  if (!d) return fallback ? <span className="activity-time">{fallback}</span> : null;
  const full = exactTime(d);
  return (
    <button
      type="button"
      className="activity-time"
      title={full}
      aria-label={`${relativeTime(d, now)}, ${full}`}
      onClick={() => setExact((v) => !v)}
    >
      <time dateTime={d.toISOString()}>{exact ? full : relativeTime(d, now)}</time>
    </button>
  );
}

function PriorityChip({ priority }) {
  const meta = PRIORITY[String(priority || '').toLowerCase()] || PRIORITY.low;
  return (
    <Chip tone={meta.tone} icon={meta.tone === 'danger' ? <AlertTriangle size={12} aria-hidden="true" /> : null}>
      {meta.label}
    </Chip>
  );
}

function TradeStamp({ trade }) {
  return (
    <span className="ui-trade type-condensed dashboard-trade" style={{ '--trade': trade.color }} title={trade.name} aria-label={trade.name}>
      {trade.code}
    </span>
  );
}

/**
 * Actions for the selected rows: change status, assign, export. Each action
 * reports through the app toast; the selection stays so it can be undone.
 */
function BulkBar({ selectedIds, project, onBulkUpdateStatus, onBulkAssign, canExport, onClear }) {
  const count = selectedIds.length;
  const [status, setStatus] = useState('');
  const [partners, setPartners] = useState(null);
  const [partnerId, setPartnerId] = useState('');
  const [busy, setBusy] = useState(null); // 'status' | 'assign' | export format
  const [error, setError] = useState('');

  const loadPartners = () => {
    if (partners) return;
    setPartners([]);
    fetchAssignablePartners(api)
      .then((list) => setPartners(Array.isArray(list) ? list : []))
      .catch(() => setError('Couldn’t load the people you can assign to.'));
  };

  const run = async (kind, action) => {
    setBusy(kind);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err?.message || 'That didn’t work. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const applyStatus = (e) => {
    e.preventDefault();
    if (!status) return;
    run('status', async () => {
      await onBulkUpdateStatus(selectedIds, status);
      setStatus('');
    });
  };

  const applyAssign = (e) => {
    e.preventDefault();
    if (!partnerId) return;
    const partner = partnerId === 'none' ? null : (partners || []).find((p) => p.id === partnerId);
    if (partnerId !== 'none' && !partner) return;
    const label = partner ? (partner.name || partner.company) : 'nobody';
    run('assign', async () => {
      await onBulkAssign(selectedIds, assignmentPayload(partner), label);
      setPartnerId('');
    });
  };

  const exportSelected = (format) => run(format, () => api.exportProjectDeliverable({
    projectId: project?.id,
    projectCode: project?.code || 'PRJ',
    format,
    pinIds: selectedIds,
  }));

  return (
    <div className="bulk-bar" role="region" aria-label="Actions for selected items">
      <span className="bulk-bar__count" aria-live="polite">
        <strong>{count}</strong> selected
      </span>

      {onBulkUpdateStatus && (
        <form className="bulk-bar__group" onSubmit={applyStatus}>
          <Select aria-label="New status for the selected items" value={status} onChange={(e) => setStatus(e.target.value)} disabled={busy != null}>
            <option value="">Change status…</option>
            {BULK_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </Select>
          <Button type="submit" size="sm" variant="primary" disabled={!status || busy != null}>
            {busy === 'status' ? 'Changing…' : 'Apply'}
          </Button>
        </form>
      )}

      {onBulkAssign && (
        <form className="bulk-bar__group" onSubmit={applyAssign}>
          <Select
            aria-label="Assign the selected items to"
            value={partnerId}
            onFocus={loadPartners}
            onPointerDown={loadPartners}
            onChange={(e) => setPartnerId(e.target.value)}
            disabled={busy != null}
          >
            <option value="">{partners && partners.length === 0 && !error ? 'Loading people…' : 'Assign to…'}</option>
            {(partners || []).map((p) => (
              <option key={p.id} value={p.id}>{p.name ? `${p.name}${p.company ? ` (${p.company})` : ''}` : p.company}</option>
            ))}
            <option value="none">Nobody (unassign)</option>
          </Select>
          <Button type="submit" size="sm" variant="primary" disabled={!partnerId || busy != null}>
            {busy === 'assign' ? 'Assigning…' : 'Assign'}
          </Button>
        </form>
      )}

      {canExport && (
        <div className="bulk-bar__group" role="group" aria-label="Export the selected items">
          <Button size="sm" icon={busy === 'punch-report' ? <Loader2 size={14} className="punch-export-spinner" aria-hidden="true" /> : <FileText size={14} aria-hidden="true" />} disabled={busy != null} onClick={() => exportSelected('punch-report')}>
            PDF report
          </Button>
          <Button size="sm" icon={busy === 'excel' ? <Loader2 size={14} className="punch-export-spinner" aria-hidden="true" /> : <FileSpreadsheet size={14} aria-hidden="true" />} disabled={busy != null} onClick={() => exportSelected('excel')}>
            Excel
          </Button>
        </div>
      )}

      <Button size="sm" variant="ghost" className="bulk-bar__clear" icon={<X size={14} aria-hidden="true" />} onClick={onClear}>
        Clear selection
      </Button>

      {error && <p className="bulk-bar__error" role="alert">{error}</p>}
    </div>
  );
}

export default function Dashboard({
  project,
  punchItems = [],
  auditLogs = [],
  onOpenBlueprint,
  onNewPunch,
  onUploadBlueprint,
  onExportProject,
  onSelectPunch,
  onApprovePunch,
  onBulkUpdateStatus,
  onBulkAssign,
  onSignIn,
  currentUser,
  selectedBuilding,
  selectedFloor,
}) {
  const [filter, setFilterState] = useState(readStatusFromUrl);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortField, setSortField] = useState('id');
  const [sortDirection, setSortDirection] = useState('asc');
  const [openExportPinId, setOpenExportPinId] = useState(null);
  const [exportMenuPos, setExportMenuPos] = useState(null);
  const [exportingPinId, setExportingPinId] = useState(null);
  const [rowExportError, setRowExportError] = useState(null);
  const exportPopoverRef = useRef(null);
  const listRef = useRef(null);
  const now = useNow();

  const setFilter = useCallback((key) => {
    setFilterState(key);
    writeStatusToUrl(key);
  }, []);
  const [mineOnly, setMineState] = useState(readMineFromUrl);
  const setMineOnly = useCallback((on) => {
    setMineState(on);
    writeUrlParam('mine', on ? '1' : null);
  }, []);

  // Back / forward keeps the list in step with the URL
  useEffect(() => {
    const onPop = () => {
      setFilterState(readStatusFromUrl());
      setMineState(readMineFromUrl());
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // ── Row export menu ────────────────────────────────────────────────────
  useEffect(() => {
    if (!openExportPinId) return undefined;
    const closeMenu = () => {
      setOpenExportPinId(null);
      setExportMenuPos(null);
      setRowExportError(null);
    };
    const handlePointerDown = (e) => {
      if (exportPopoverRef.current && !exportPopoverRef.current.contains(e.target)) closeMenu();
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') closeMenu();
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', closeMenu, true);
    window.addEventListener('resize', closeMenu);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', closeMenu, true);
      window.removeEventListener('resize', closeMenu);
    };
  }, [openExportPinId]);

  const handleToggleExportMenu = (e, pinId) => {
    e.stopPropagation();
    setRowExportError(null);
    if (openExportPinId === pinId) {
      setOpenExportPinId(null);
      setExportMenuPos(null);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const openUp = window.innerHeight - rect.bottom < 160;
    setExportMenuPos({
      top: openUp ? undefined : rect.bottom + 6,
      bottom: openUp ? window.innerHeight - rect.top + 6 : undefined,
      right: Math.max(12, window.innerWidth - rect.right),
      openUp,
    });
    setOpenExportPinId(pinId);
  };

  const handleExportSinglePin = async (punch, format) => {
    if (!project?.id || exportingPinId) return;
    setExportingPinId(punch.id);
    setRowExportError(null);
    try {
      await api.exportProjectDeliverable({
        projectId: project.id,
        projectCode: project.code || 'PRJ',
        format,
        pinId: punch.id,
        itemNumber: punch.itemNumber ?? punch.item_number ?? null,
      });
      setOpenExportPinId(null);
    } catch (err) {
      setRowExportError(err?.message || 'Export failed. Try again.');
    } finally {
      setExportingPinId(null);
    }
  };

  // ── Counts for the status strip ────────────────────────────────────────
  const counts = useMemo(() => {
    const c = { all: punchItems.length, open: 0, progress: 0, review: 0, resolved: 0, critical: 0 };
    for (const p of punchItems) {
      c[statusKey(p.status)] += 1;
      if (isCritical(p)) c.critical += 1;
    }
    return c;
  }, [punchItems]);
  const resolvedPct = counts.all ? Math.round((counts.resolved / counts.all) * 100) : 0;

  // ── Filtered & sorted list ─────────────────────────────────────────────
  const filteredPunches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return punchItems
      .filter((item) => {
        if (filter === 'critical' ? !isCritical(item) : filter !== 'all' && statusKey(item.status) !== filter) return false;
        if (mineOnly && !isAssignedToUser(item, currentUser)) return false;
        if (!q) return true;
        const a = resolvePinAssignee(item);
        return [
          item.id,
          item.item_number != null ? `#${item.item_number}` : '',
          item.title,
          a.primaryLabel,
          a.companyName,
          a.contractorName,
          item.gridLocation,
          item.room || item.room_location,
          item.trade || item.stamp_initials || item.discipline,
        ].some((v) => String(v || '').toLowerCase().includes(q));
      })
      .sort((a, b) => {
        let valA;
        let valB;
        if (sortField === 'assignee') {
          valA = resolvePinAssignee(a).primaryLabel.toLowerCase();
          valB = resolvePinAssignee(b).primaryLabel.toLowerCase();
        } else if (sortField === 'priority') {
          valA = PRIORITY[String(a.priority || '').toLowerCase()]?.weight || 0;
          valB = PRIORITY[String(b.priority || '').toLowerCase()]?.weight || 0;
        } else if (sortField === 'status') {
          valA = STATUS_WEIGHT[statusKey(a.status)];
          valB = STATUS_WEIGHT[statusKey(b.status)];
        } else if (sortField === 'id') {
          valA = a.item_number ?? a.id;
          valB = b.item_number ?? b.id;
        } else {
          valA = String(a[sortField] ?? '').toLowerCase();
          valB = String(b[sortField] ?? '').toLowerCase();
        }
        if (valA < valB) return sortDirection === 'asc' ? -1 : 1;
        if (valA > valB) return sortDirection === 'asc' ? 1 : -1;
        return 0;
      });
  }, [punchItems, filter, mineOnly, currentUser, searchQuery, sortField, sortDirection]);

  // ── Assigned to me ─────────────────────────────────────────────────────
  const showMineFilter = Boolean(currentUser && !currentUser.isDemo);
  const mineCount = useMemo(
    () => (showMineFilter ? punchItems.filter((p) => isAssignedToUser(p, currentUser)).length : 0),
    [showMineFilter, punchItems, currentUser]
  );

  // ── Selection for bulk actions ─────────────────────────────────────────
  const canSelect = Boolean(onBulkUpdateStatus || onBulkAssign || onExportProject);
  const [selected, setSelected] = useState(() => new Set());
  // Only items still in the list stay selected when filters change
  useEffect(() => {
    setSelected((prev) => {
      if (prev.size === 0) return prev;
      const visible = new Set(filteredPunches.map((p) => p.id));
      const next = new Set([...prev].filter((id) => visible.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [filteredPunches]);
  const allShownSelected = filteredPunches.length > 0 && filteredPunches.every((p) => selected.has(p.id));
  const someShownSelected = !allShownSelected && filteredPunches.some((p) => selected.has(p.id));
  const toggleSelected = (id) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleAllShown = () => setSelected(allShownSelected ? new Set() : new Set(filteredPunches.map((p) => p.id)));

  const handleSort = (field) => {
    if (sortField === field) setSortDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortField(field);
      setSortDirection('asc');
    }
  };

  const sortHeader = (field, children, className) => {
    const active = sortField === field;
    const Icon = !active ? ArrowUpDown : sortDirection === 'asc' ? ArrowUp : ArrowDown;
    return (
      <th
        className={className}
        aria-sort={active ? (sortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
        scope="col"
      >
        <button type="button" className={`dashboard-sort${active ? ' is-active' : ''}`} onClick={() => handleSort(field)}>
          {children}
          <Icon size={12} aria-hidden="true" />
        </button>
      </th>
    );
  };

  // ── Needs you ──────────────────────────────────────────────────────────
  const canApprove = Boolean(onApprovePunch);
  const needsYou = useMemo(() => {
    if (canApprove) return punchItems.filter((p) => statusKey(p.status) === 'review');
    if (!currentUser) return [];
    return punchItems.filter((p) => !isClosed(p) && statusKey(p.status) !== 'review' && isAssignedToUser(p, currentUser));
  }, [canApprove, punchItems, currentUser]);

  const showInList = (key) => {
    setFilter(key);
    setSearchQuery('');
    listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  // ── Recent activity ────────────────────────────────────────────────────
  const activity = useMemo(() => {
    const source = Array.isArray(auditLogs) && auditLogs.length > 0
      ? auditLogs.slice(0, 30).map((log, i) => ({
        id: log.id || `log-${i}`,
        action: sentenceCase(log.action || log.details),
        by: log.actor || log.actor_name || 'Someone',
        target: log.target && log.target !== '—' ? log.target : '',
        when: log.created_at || log.createdAt || (typeof log.timestamp === 'number' ? log.timestamp : null),
        fallback: log.time || '',
        account: isAccountEvent(log),
      }))
      : punchItems
        .flatMap((p) => (p.history || []).map((h, i) => ({
          id: `${p.id}-h${i}`,
          action: sentenceCase(h.action),
          by: h.by || h.user_name || 'Someone',
          target: formatPunchId(p),
          when: h.created_at || h.at || h.timestamp || null,
          fallback: typeof h.time === 'string' ? h.time : '',
          account: false,
        })))
        .slice(-8)
        .reverse();
    return {
      field: source.filter((a) => !a.account).slice(0, 6),
      accounts: source.filter((a) => a.account).slice(0, 4),
    };
  }, [auditLogs, punchItems]);

  const renderActivity = (items) => (
    <ol className="activity-list">
      {items.map((a) => (
        <li key={a.id} className="activity-item">
          <div className="activity-item__text">
            <span className="activity-item__action">{a.action}</span>
            <span className="activity-item__meta">
              {a.by}
              {a.target ? <> on <span className="activity-item__target">{a.target}</span></> : null}
            </span>
          </div>
          <ActivityTime when={a.when} fallback={a.fallback} now={now} />
        </li>
      ))}
    </ol>
  );

  const hasFilters = Boolean(searchQuery) || filter !== 'all' || mineOnly;
  const colCount = 7 + (onExportProject ? 1 : 0) + (canSelect ? 1 : 0);
  const showAll = () => { setSearchQuery(''); setFilter('all'); setMineOnly(false); };
  const listTitle = `${filter === 'all' ? 'All items' : FILTER_LABEL[filter]}${mineOnly ? ' assigned to you' : ''}`;

  return (
    <div className="dashboard-container">
      {/* ── Header ─────────────────────────────────────────────────────── */}
      <header className="dashboard-header">
        <div className="dashboard-header__left">
          <nav aria-label="Breadcrumbs" className="dashboard-breadcrumb">
            <span>{project?.name || 'Project'}</span>
            {selectedBuilding && (
              <>
                <ChevronRight size={12} aria-hidden="true" />
                <span>{selectedBuilding.name}</span>
              </>
            )}
            {selectedFloor && (
              <>
                <ChevronRight size={12} aria-hidden="true" />
                <span aria-current="page">{selectedFloor}</span>
              </>
            )}
          </nav>
          <h1 className="dashboard-title">Punch list</h1>
        </div>

        <div className="dashboard-actions">
          {onExportProject && (
            <Button icon={<Download size={16} aria-hidden="true" />} onClick={onExportProject} title="Export the project and punch list as PDF or Excel">
              Export
            </Button>
          )}
          {onUploadBlueprint && (
            <Button icon={<Upload size={16} aria-hidden="true" />} onClick={onUploadBlueprint}>
              Add blueprint
            </Button>
          )}
          {onOpenBlueprint && (
            <Button variant={onNewPunch ? 'secondary' : 'primary'} icon={<Layers size={16} aria-hidden="true" />} onClick={onOpenBlueprint}>
              Open blueprint
            </Button>
          )}
          {onNewPunch && (
            <Button variant="primary" className="dashboard-new-punch" icon={<MapPinPlus size={16} aria-hidden="true" />} onClick={onNewPunch}>
              New punch
            </Button>
          )}
        </div>
      </header>

      {/* ── Status strip: tap a segment to filter the list ─────────────── */}
      <section className="status-strip" aria-label="Punch items by status">
        <div className="status-strip__head">
          <span className="status-strip__total">
            <strong>{counts.all}</strong> {counts.all === 1 ? 'item' : 'items'}
          </span>
          <span className="status-strip__rate">{resolvedPct}% resolved</span>
          {counts.critical > 0 && (
            <button
              type="button"
              className="status-strip__critical"
              aria-pressed={filter === 'critical'}
              onClick={() => setFilter(filter === 'critical' ? 'all' : 'critical')}
            >
              <AlertTriangle size={14} aria-hidden="true" />
              {counts.critical} critical
            </button>
          )}
        </div>

        <div className="status-strip__segments" role="group" aria-label="Filter the list by status">
          {STATUS_SEGMENTS.map((seg) => (
            <button
              key={seg.key}
              type="button"
              className={`status-seg status-seg--${seg.key}`}
              style={{ '--share': Math.max(counts[seg.key], counts.all ? counts.all * 0.12 : 1) }}
              aria-pressed={filter === seg.key}
              onClick={() => setFilter(filter === seg.key ? 'all' : seg.key)}
            >
              <span className="status-seg__bar" aria-hidden="true" />
              <span className="status-seg__count">{counts[seg.key]}</span>
              <span className="status-seg__label">{seg.label}</span>
            </button>
          ))}
        </div>
      </section>

      {currentUser?.isDemo ? (
        <section className="dashboard-demo">
          <h2>You're viewing a demo</h2>
          <p>Blueprints, punch items, documents and photos are hidden in the demo. Sign in to see your projects.</p>
          {onSignIn && (
            <Button variant="primary" onClick={onSignIn}>Sign in</Button>
          )}
        </section>
      ) : (
        <div className="dashboard-main-grid">
          {/* ── Punch list ────────────────────────────────────────────── */}
          <section className="dashboard-list" aria-labelledby="dashboard-list-title" ref={listRef}>
            <div className="dashboard-list__toolbar">
              <div>
                <h2 id="dashboard-list-title" className="dashboard-list__title">
                  {listTitle}
                </h2>
                <p className="dashboard-list__sub" aria-live="polite">
                  {filteredPunches.length} {filteredPunches.length === 1 ? 'item' : 'items'}
                  {hasFilters && (
                    <>
                      {' · '}
                      <button type="button" className="dashboard-link" onClick={showAll}>
                        Show all
                      </button>
                    </>
                  )}
                </p>
              </div>
              <SearchInput
                id="dashboard-punch-filter"
                name="punchFilter"
                className="dashboard-search"
                placeholder="Filter by title, trade, assignee…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label="Filter punch list"
              />
              {showMineFilter && (
                <Button
                  size="sm"
                  variant={mineOnly ? 'dark' : 'secondary'}
                  className="dashboard-mine"
                  icon={<UserCheck size={14} aria-hidden="true" />}
                  aria-pressed={mineOnly}
                  onClick={() => setMineOnly(!mineOnly)}
                >
                  Assigned to me ({mineCount})
                </Button>
              )}
            </div>

            {canSelect && selected.size > 0 && (
              <BulkBar
                selectedIds={[...selected]}
                project={project}
                onBulkUpdateStatus={onBulkUpdateStatus}
                onBulkAssign={onBulkAssign}
                canExport={Boolean(onExportProject)}
                onClear={() => setSelected(new Set())}
              />
            )}

            <div className="dashboard-table-scroll">
              <table className="ui-table dashboard-table">
                <thead>
                  <tr>
                    {canSelect && (
                      <th className="col-select" scope="col">
                        <label className="dashboard-check-hit">
                        <input
                          type="checkbox"
                          className="dashboard-check"
                          aria-label="Select all shown items"
                          checked={allShownSelected}
                          ref={(el) => { if (el) el.indeterminate = someShownSelected; }}
                          onChange={toggleAllShown}
                          disabled={filteredPunches.length === 0}
                        />
                        </label>
                      </th>
                    )}
                    {sortHeader('id', 'No.', 'col-id')}
                    {sortHeader('trade', 'Trade', 'col-trade')}
                    {sortHeader('title', 'Issue and location', 'col-issue')}
                    {sortHeader('priority', 'Priority', 'col-priority')}
                    {sortHeader('status', 'Status', 'col-status')}
                    {sortHeader('assignee', 'Assignee', 'col-assignee')}
                    {sortHeader('dueDate', 'Due', 'col-due is-end')}
                    {onExportProject && <th className="col-export is-end" scope="col"><span className="sr-only">Export</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {filteredPunches.map((punch) => {
                    const tr = resolveTradeInfo(punch);
                    const assignee = resolvePinAssignee(punch);
                    const sKey = statusKey(punch.status);
                    const grid = punch.gridLocation || punch.grid_location;
                    const room = punch.room || punch.room_location;
                    const idLabel = formatPunchId(punch);
                    return (
                      <tr
                        key={punch.id}
                        className={[isCritical(punch) && 'is-danger', selected.has(punch.id) && 'is-selected'].filter(Boolean).join(' ') || undefined}
                        onClick={() => onSelectPunch && onSelectPunch(punch)}
                        tabIndex={onSelectPunch ? 0 : undefined}
                        onKeyDown={(e) => {
                          if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget && onSelectPunch) {
                            e.preventDefault();
                            onSelectPunch(punch);
                          }
                        }}
                      >
                        {canSelect && (
                          <td className="col-select" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                            <label className="dashboard-check-hit">
                              <input
                                type="checkbox"
                                className="dashboard-check"
                                aria-label={`Select ${idLabel}`}
                                checked={selected.has(punch.id)}
                                onChange={() => toggleSelected(punch.id)}
                              />
                            </label>
                          </td>
                        )}
                        <td className="col-id"><span className="dashboard-num">{idLabel}</span></td>
                        <td className="col-trade"><TradeStamp trade={tr} /></td>
                        <td className="col-issue">
                          <div className="dashboard-issue__title">{punch.title}</div>
                          {(grid || room) && (
                            <div className="dashboard-issue__where">
                              {grid && <span>Grid {grid}</span>}
                              {grid && room && <span aria-hidden="true"> · </span>}
                              {room && <span>{room}</span>}
                            </div>
                          )}
                        </td>
                        <td className="col-priority"><PriorityChip priority={punch.priority} /></td>
                        <td className="col-status"><StatusChip kind="punch" status={STATUS_SEGMENTS.find((s) => s.key === sKey).chip} /></td>
                        <td className="col-assignee">
                          <div className="dashboard-assignee" title={assignee.primaryLabel}>{assignee.primaryLabel}</div>
                          {assignee.secondaryLabel && <div className="dashboard-assignee__company" title={assignee.secondaryLabel}>{assignee.secondaryLabel}</div>}
                        </td>
                        <td className="col-due is-end"><span className="dashboard-due">{punch.dueDate || punch.due_date || '—'}</span></td>
                        {onExportProject && (
                          <td className="col-export is-end" onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                            <div className="punch-export-anchor" ref={openExportPinId === punch.id ? exportPopoverRef : null}>
                              <button
                                type="button"
                                className={`punch-row-export-btn${openExportPinId === punch.id ? ' is-open' : ''}`}
                                aria-label={`Export ${idLabel}`}
                                aria-haspopup="menu"
                                aria-expanded={openExportPinId === punch.id}
                                title={`Export ${idLabel} as PDF or CSV`}
                                disabled={exportingPinId === punch.id}
                                onClick={(e) => handleToggleExportMenu(e, punch.id)}
                              >
                                {exportingPinId === punch.id
                                  ? <Loader2 size={16} className="punch-export-spinner" aria-hidden="true" />
                                  : <Download size={16} aria-hidden="true" />}
                              </button>

                              {openExportPinId === punch.id && exportMenuPos && (
                                <div
                                  className={`punch-row-export-menu${exportMenuPos.openUp ? ' is-up' : ''}`}
                                  role="menu"
                                  aria-label={`Export ${idLabel} format`}
                                  style={{ top: exportMenuPos.top, bottom: exportMenuPos.bottom, right: exportMenuPos.right }}
                                >
                                  <div className="punch-row-export-header">Export {idLabel}</div>
                                  <button type="button" role="menuitem" className="punch-row-export-item" disabled={exportingPinId === punch.id} onClick={() => handleExportSinglePin(punch, 'punch-report')}>
                                    <FileText size={16} aria-hidden="true" />
                                    <span className="punch-row-export-item-text"><strong>Summary report</strong><span>PDF</span></span>
                                  </button>
                                  <button type="button" role="menuitem" className="punch-row-export-item" disabled={exportingPinId === punch.id} onClick={() => handleExportSinglePin(punch, 'csv')}>
                                    <FileSpreadsheet size={16} aria-hidden="true" />
                                    <span className="punch-row-export-item-text"><strong>Raw data</strong><span>CSV</span></span>
                                  </button>
                                  {rowExportError && <div className="punch-row-export-error" role="alert">{rowExportError}</div>}
                                </div>
                              )}
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}

                  {filteredPunches.length === 0 && (
                    <tr className="ui-table__full">
                      <td colSpan={colCount}>
                        <EmptyState
                          icon={ClipboardList}
                          title={punchItems.length === 0 ? 'No punch items yet' : 'Nothing matches'}
                          action={hasFilters ? (
                            <Button size="sm" icon={<RotateCcw size={14} aria-hidden="true" />} onClick={showAll}>
                              Show all items
                            </Button>
                          ) : null}
                        >
                          {punchItems.length === 0
                            ? 'Open a blueprint and tap the sheet to drop the first pin.'
                            : searchQuery
                              ? `No items match “${searchQuery}”${filter !== 'all' ? ` in ${FILTER_LABEL[filter].toLowerCase()}` : ''}.`
                              : mineOnly && filter === 'all'
                                ? 'Nothing is assigned to you right now.'
                                : `No items${mineOnly ? ' assigned to you' : ''} are ${FILTER_LABEL[filter].toLowerCase()} right now.`}
                        </EmptyState>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* ── Rail: needs you + recent activity ─────────────────────── */}
          <aside className="dashboard-rail" aria-label="Your work and recent activity">
            <section className="rail-card rail-card--needs" aria-labelledby="needs-you-title">
              <header className="rail-card__head">
                <h2 id="needs-you-title" className="rail-card__title">
                  {canApprove ? 'Waiting for your sign-off' : 'Assigned to you'}
                </h2>
                {needsYou.length > 0 && <span className="rail-card__count">{needsYou.length}</span>}
              </header>

              {needsYou.length > 0 ? (
                <>
                  <ul className="needs-list">
                    {needsYou.slice(0, 5).map((item) => {
                      const grid = item.gridLocation || item.grid_location;
                      return (
                        <li key={item.id} className="needs-item">
                          <button type="button" className="needs-item__open" onClick={() => onSelectPunch && onSelectPunch(item)}>
                            <span className="needs-item__top">
                              <span className="dashboard-num">{formatPunchId(item)}</span>
                              {grid && <span className="needs-item__where">Grid {grid}</span>}
                            </span>
                            <span className="needs-item__title">{item.title}</span>
                          </button>
                          {canApprove && (
                            <Button
                              size="sm"
                              variant="go"
                              icon={<Check size={14} strokeWidth={2.5} aria-hidden="true" />}
                              onClick={() => onApprovePunch(item.id)}
                              aria-label={`Approve ${formatPunchId(item)}: ${item.title}`}
                            >
                              Approve
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                  {needsYou.length > 5 && canApprove && (
                    <button type="button" className="dashboard-link rail-card__more" onClick={() => showInList('review')}>
                      See all {needsYou.length} in the list
                    </button>
                  )}
                </>
              ) : (
                <div className="rail-empty">
                  <Inbox size={20} aria-hidden="true" />
                  <p className="rail-empty__title">{canApprove ? 'Nothing to sign off' : 'Nothing assigned to you'}</p>
                  <p className="rail-empty__body">
                    {canApprove
                      ? 'When a trade marks an item fixed, it shows up here for you to approve.'
                      : onOpenBlueprint
                        ? 'Open the blueprint to walk the floor and drop pins.'
                        : 'Items assigned to you will show up here.'}
                  </p>
                  {!canApprove && onOpenBlueprint && (
                    <Button size="sm" icon={<Layers size={14} aria-hidden="true" />} onClick={onOpenBlueprint}>Open blueprint</Button>
                  )}
                </div>
              )}
            </section>

            <section className="rail-card" aria-labelledby="activity-title">
              <header className="rail-card__head">
                <h2 id="activity-title" className="rail-card__title">Recent activity</h2>
              </header>
              {activity.field.length === 0 && activity.accounts.length === 0 ? (
                <p className="rail-empty__body rail-empty__body--solo">No activity yet. Changes to pins, photos and comments show up here.</p>
              ) : (
                <>
                  {activity.field.length > 0 && (
                    <>
                      {activity.accounts.length > 0 && <h3 className="activity-group">Field</h3>}
                      {renderActivity(activity.field)}
                    </>
                  )}
                  {activity.accounts.length > 0 && (
                    <>
                      <h3 className="activity-group">Accounts</h3>
                      {renderActivity(activity.accounts)}
                    </>
                  )}
                </>
              )}
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
