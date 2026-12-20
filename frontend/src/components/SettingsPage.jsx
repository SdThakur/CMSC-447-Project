import React, { useState, useEffect, useRef, useCallback } from 'react';
import { getThemeChoice, setThemeChoice } from '../utils/theme';
import {
  User,
  Building2,
  Bell,
  Wifi,
  WifiOff,
  ShieldCheck,
  Upload,
  RefreshCw,
  Lock,
  Trash2,
  CloudOff,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import {
  ROLE_LABELS,
  RBAC_CAPABILITY_GROUPS,
  CAPABILITY_KEYS,
  getEffectiveRolePermissions,
  saveRolePermissions,
  hydrateRolePermissions,
  resetRolePermissionsLocal,
  hasCapability,
} from '../data/rbac';
import { api } from '../services/api';
import { getPhotoCompressionPreset, setPhotoCompressionPreset } from '../utils/imageCompressor';
import { Avatar, Button, Dialog, Field, Input, Notice, Select, announce, isPlaceholderAvatar } from '../ui';
import './SettingsRbacMatrix.css';
import './SettingsPage.css';

const NOTIFY_KEY = 'punchlist_notification_prefs';
const NOTIFY_DEFAULTS = { assignments: true, reviews: true, critical: true, dailyDigest: false };
const NOTIFY_ROWS = [
  { key: 'assignments', title: 'Assigned to me', desc: 'When an item is assigned to you or your company.' },
  { key: 'reviews', title: 'Ready for sign-off', desc: 'When a trade marks an item fixed and it needs review.' },
  { key: 'critical', title: 'Critical items', desc: 'When a critical item is created or reopened.' },
  { key: 'dailyDigest', title: 'Morning summary', desc: 'One message at 6 AM with open and overdue items.' },
];

function loadNotifyPrefs() {
  try {
    return { ...NOTIFY_DEFAULTS, ...JSON.parse(localStorage.getItem(NOTIFY_KEY) || '{}') };
  } catch {
    return { ...NOTIFY_DEFAULTS };
  }
}

const ROLE_SHORT = {
  admin: 'Admin',
  general_contractor: 'GC',
  architect: 'Architect',
  field_inspector: 'Inspector',
  sub_contractor: 'Sub',
  owner: 'Owner',
};

/** Switch row: the whole row is the label, so the text is a tap target too. */
function SwitchRow({ id, title, desc, checked, onChange, disabled }) {
  return (
    <label className="settings-switch-row" htmlFor={id}>
      <span className="settings-switch-row__text">
        <span className="settings-switch-row__title">{title}</span>
        {desc && <span className="settings-switch-row__desc">{desc}</span>}
      </span>
      <span className="toggle-switch">
        <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span className="toggle-slider" aria-hidden="true" />
      </span>
    </label>
  );
}

function useOnline() {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false));
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  }, []);
  return online;
}

export default function SettingsPage({ currentUser, onUpdateUser, project, onSaveProject }) {
  const [activeTab, setActiveTab] = useState('profile');
  const [themeChoice, setThemeChoiceState] = useState(getThemeChoice);
  const [toast, setToast] = useState(null); // { tone, text }
  const toastTimer = useRef(null);
  const flash = useCallback((text, tone = 'success') => {
    setToast({ text, tone });
    announce(text, { assertive: tone === 'error' });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const roleKey = String(currentUser?.role || '').toLowerCase();
  const isAdmin = roleKey === 'admin';
  const roleLabel = ROLE_LABELS[roleKey] || currentUser?.role || 'Member';
  const canEditProject = Boolean(project?.id) && (isAdmin || roleKey === 'general_contractor' || hasCapability(roleKey, 'adminSettings'));

  // ── Profile ────────────────────────────────────────────────────────────
  const [profileName, setProfileName] = useState(currentUser?.name || '');
  const [profilePhone, setProfilePhone] = useState(currentUser?.phone || '');
  const [avatar, setAvatar] = useState(() => {
    const src = currentUser?.avatar_url || currentUser?.avatar || '';
    return isPlaceholderAvatar(src) ? '' : src;
  });
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState('');
  const fileInputRef = useRef(null);

  useEffect(() => {
    if (!currentUser) return;
    if (currentUser.name) setProfileName(currentUser.name);
    if (currentUser.phone) setProfilePhone(currentUser.phone);
  }, [currentUser]);

  useEffect(() => {
    if (!isAdmin && activeTab === 'permissions') setActiveTab('profile');
  }, [isAdmin, activeTab]);

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setProfileError('Choose a JPG, PNG or WebP image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setProfileError('That image is over 5 MB. Choose a smaller one.');
      return;
    }
    setProfileError('');
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return;
      const img = new Image();
      img.onload = () => {
        try {
          const maxDim = 320;
          let { width, height } = img;
          if (width > height && width > maxDim) {
            height = Math.round((height * maxDim) / width);
            width = maxDim;
          } else if (height > maxDim) {
            width = Math.round((width * maxDim) / height);
            height = maxDim;
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          canvas.getContext('2d').drawImage(img, 0, 0, width, height);
          setAvatar(canvas.toDataURL('image/jpeg', 0.88));
        } catch {
          setAvatar(reader.result);
        }
      };
      img.onerror = () => setAvatar(reader.result);
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  };

  const handleSaveProfile = async (e) => {
    e?.preventDefault();
    setProfileSaving(true);
    setProfileError('');
    const payload = { name: profileName.trim(), phone: profilePhone.trim(), avatar_url: avatar || null };
    try {
      await api.updateProfile(payload);
      onUpdateUser?.({ ...payload, avatar: avatar || null });
      flash('Profile saved.');
    } catch (err) {
      setProfileError(err?.message || 'Could not save your profile. Check your connection and try again.');
    } finally {
      setProfileSaving(false);
    }
  };

  // ── Project ────────────────────────────────────────────────────────────
  const projectForm = useCallback((p) => ({
    name: p?.name || '',
    code: p?.code || '',
    client_name: p?.client_name || '',
    address: p?.address || '',
  }), []);
  const [projectDraft, setProjectDraft] = useState(() => projectForm(project));
  const [projectSaving, setProjectSaving] = useState(false);
  const [projectError, setProjectError] = useState('');
  const [photoCompression, setPhotoCompression] = useState(() => getPhotoCompressionPreset() || 'high');
  useEffect(() => setProjectDraft(projectForm(project)), [project, projectForm]);

  const handleSaveProject = async (e) => {
    e?.preventDefault();
    if (!canEditProject) return;
    setProjectSaving(true);
    setProjectError('');
    try {
      const updated = api.updateProject ? await api.updateProject(project.id, projectDraft) : projectDraft;
      onSaveProject?.({ ...projectDraft, ...updated });
      flash('Project saved.');
    } catch (err) {
      setProjectError(err?.message || 'Could not save the project.');
    } finally {
      setProjectSaving(false);
    }
  };

  // ── Notifications ──────────────────────────────────────────────────────
  const [notify, setNotify] = useState(loadNotifyPrefs);
  const setNotifyPref = (key, value) => {
    const next = { ...notify, [key]: value };
    setNotify(next);
    try { localStorage.setItem(NOTIFY_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  // ── Offline & sync ─────────────────────────────────────────────────────
  const online = useOnline();
  const [syncPrefs, setSyncPrefs] = useState(() => (api.getOfflineSyncPrefs ? api.getOfflineSyncPrefs() : { autoSyncCellular: false, backgroundSync: true }));
  const [cacheStats, setCacheStats] = useState(null);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [confirmPurge, setConfirmPurge] = useState(false);

  const refreshCacheStats = useCallback(async () => {
    if (!api.getOfflineCacheStats) return;
    const stats = await api.getOfflineCacheStats();
    if (stats) setCacheStats(stats);
  }, []);

  useEffect(() => {
    if (activeTab !== 'offline') return undefined;
    refreshCacheStats();
    const t = setInterval(refreshCacheStats, 5000);
    return () => clearInterval(t);
  }, [activeTab, refreshCacheStats, online]);

  const setSyncPref = (key, value) => {
    const next = { ...syncPrefs, [key]: value };
    setSyncPrefs(next);
    api.saveOfflineSyncPrefs?.(next);
  };

  const handleSyncNow = async () => {
    setCacheBusy(true);
    try {
      const res = api.processSyncQueue ? await api.processSyncQueue() : { synced: 0 };
      await refreshCacheStats();
      flash(res?.synced ? `Sent ${res.synced} ${res.synced === 1 ? 'change' : 'changes'}.` : 'Nothing was sent. Try again when you have a connection.', res?.synced ? 'success' : 'info');
    } finally {
      setCacheBusy(false);
    }
  };

  const handlePurgeCache = async () => {
    setCacheBusy(true);
    try {
      const next = api.purgeOfflineCache ? await api.purgeOfflineCache() : null;
      if (next) setCacheStats(next);
      flash('Saved sheets and pins were cleared from this device.');
    } finally {
      setCacheBusy(false);
      setConfirmPurge(false);
    }
  };

  // ── Permissions (admin) ────────────────────────────────────────────────
  const [permissions, setPermissions] = useState(getEffectiveRolePermissions);
  const [rbacBusy, setRbacBusy] = useState(false);
  const [rbacError, setRbacError] = useState('');
  const [rbacDirty, setRbacDirty] = useState(false);

  useEffect(() => {
    if (!isAdmin || activeTab !== 'permissions' || !api.getRolePermissions) return undefined;
    let active = true;
    api.getRolePermissions()
      .then((res) => {
        if (!active || !Array.isArray(res?.permissions)) return;
        setPermissions(hydrateRolePermissions(res.permissions));
        setRbacDirty(false);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [activeTab, isAdmin]);

  const handlePermissionToggle = (role, capKey) => {
    if (role === 'admin' && (capKey === 'adminSettings' || capKey === 'viewBlueprints')) return;
    setRbacDirty(true);
    setPermissions((prev) => prev.map((row) => (row.role === role ? { ...row, [capKey]: !row[capKey] } : row)));
  };

  const handleSavePermissions = async () => {
    setRbacBusy(true);
    setRbacError('');
    try {
      let saved = saveRolePermissions(permissions);
      if (api.saveRolePermissions) {
        const res = await api.saveRolePermissions(saved);
        if (Array.isArray(res?.permissions)) saved = hydrateRolePermissions(res.permissions);
      }
      setPermissions(saved);
      setRbacDirty(false);
      flash('Permissions saved.');
    } catch (err) {
      setRbacError(err?.message || 'Could not save permissions.');
    } finally {
      setRbacBusy(false);
    }
  };

  const handleResetPermissions = async () => {
    setRbacBusy(true);
    setRbacError('');
    try {
      let rows = resetRolePermissionsLocal();
      if (api.resetRolePermissions) {
        const res = await api.resetRolePermissions();
        if (Array.isArray(res?.permissions)) rows = hydrateRolePermissions(res.permissions);
      }
      setPermissions(rows);
      setRbacDirty(false);
      flash('Permissions reset to the defaults.');
    } catch (err) {
      setRbacError(err?.message || 'Could not reset permissions.');
    } finally {
      setRbacBusy(false);
    }
  };

  const sections = [
    { id: 'profile', label: 'Profile', Icon: User },
    { id: 'project', label: 'Project', Icon: Building2 },
    { id: 'notifications', label: 'Notifications', Icon: Bell },
    { id: 'offline', label: 'Offline', Icon: online ? Wifi : WifiOff },
    ...(isAdmin ? [{ id: 'permissions', label: 'Permissions', Icon: ShieldCheck }] : []),
  ];

  const queued = cacheStats?.queuedCount ?? 0;

  return (
    <div className="page-container settings-page">
      <header className="settings-page__head">
        <h1 className="page-title">Settings</h1>
      </header>

      {toast && (
        <div className={`settings-toast settings-toast--${toast.tone}`}>
          <CheckCircle2 size={16} aria-hidden="true" />
          <span>{toast.text}</span>
        </div>
      )}

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="Settings sections">
          {sections.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              className="settings-nav__item"
              aria-current={activeTab === id ? 'page' : undefined}
              onClick={() => setActiveTab(id)}
            >
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
              {id === 'offline' && queued > 0 && <span className="settings-nav__badge">{queued}</span>}
            </button>
          ))}
        </nav>

        <div className="settings-panel">
          {/* ── Profile ─────────────────────────────────────────────── */}
          {activeTab === 'profile' && (
            <div className="settings-section">
            <form className="settings-subsection" onSubmit={handleSaveProfile} aria-labelledby="settings-profile-title">
              <header className="settings-section__head">
                <h2 id="settings-profile-title" className="settings-section__title">Profile</h2>
                <p className="settings-section__desc">How you appear on pins, comments and photos.</p>
              </header>

              {profileError && <Notice tone="danger">{profileError}</Notice>}

              <div className="settings-identity">
                <Avatar src={avatar} name={profileName || currentUser?.name} size={72} />
                <div className="settings-identity__text">
                  <div className="settings-identity__name">{profileName || 'Your name'}</div>
                  <div className="settings-identity__meta">{roleLabel}{currentUser?.company ? ` · ${currentUser.company}` : ''}</div>
                </div>
                <div className="settings-identity__actions">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png, image/jpeg, image/webp"
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden="true"
                    onChange={handleFileUpload}
                  />
                  <Button size="sm" icon={<Upload size={14} aria-hidden="true" />} onClick={() => fileInputRef.current?.click()}>
                    {avatar ? 'Change photo' : 'Upload photo'}
                  </Button>
                  {avatar && (
                    <Button size="sm" variant="ghost" onClick={() => setAvatar('')}>Use initials</Button>
                  )}
                </div>
              </div>

              <div className="settings-grid">
                <Field label="Full name" required>
                  <Input name="profileName" value={profileName} onChange={(e) => setProfileName(e.target.value)} autoComplete="name" />
                </Field>
                <Field label="Phone">
                  <Input name="profilePhone" type="tel" value={profilePhone} onChange={(e) => setProfilePhone(e.target.value)} autoComplete="tel" />
                </Field>
                <Field label="Email" hint="Ask an admin to change your email.">
                  <Input name="profileEmail" type="email" value={currentUser?.email || ''} readOnly disabled />
                </Field>
                <Field label="Company">
                  <Input name="profileCompany" value={currentUser?.company || ''} readOnly disabled />
                </Field>
              </div>

              <div className="settings-actions">
                <Button type="submit" variant="primary" disabled={profileSaving} icon={profileSaving ? <Loader2 size={16} className="settings-spin" aria-hidden="true" /> : null}>
                  {profileSaving ? 'Saving…' : 'Save profile'}
                </Button>
              </div>
            </form>

            <section className="settings-subsection" aria-labelledby="settings-appearance-title">
              <header className="settings-section__head">
                <h3 id="settings-appearance-title" className="settings-section__subtitle">Appearance</h3>
                <p className="settings-section__desc">Applies to this device. Drawings always stay on white paper.</p>
              </header>
              <Field label="Theme">
                <Select
                  name="theme"
                  value={themeChoice}
                  onChange={(e) => {
                    setThemeChoiceState(e.target.value);
                    setThemeChoice(e.target.value);
                  }}
                >
                  <option value="system">Match this device</option>
                  <option value="light">Light</option>
                  <option value="dark">Dark</option>
                </Select>
              </Field>
            </section>
            </div>
          )}

          {/* ── Project ─────────────────────────────────────────────── */}
          {activeTab === 'project' && (
            <div className="settings-section">
              <form onSubmit={handleSaveProject} className="settings-subsection" aria-labelledby="settings-project-title">
                <header className="settings-section__head">
                  <h2 id="settings-project-title" className="settings-section__title">Project</h2>
                  <p className="settings-section__desc">
                    {project?.id
                      ? 'Shown on exports and reports.'
                      : 'Choose a project first.'}
                  </p>
                </header>

                {project?.id && !canEditProject && (
                  <Notice tone="info" title="View only">Only admins and general contractors can change project details.</Notice>
                )}
                {projectError && <Notice tone="danger">{projectError}</Notice>}

                <fieldset className="settings-fieldset" disabled={!canEditProject || projectSaving}>
                  <div className="settings-grid">
                    <Field label="Project name" required>
                      <Input name="projectName" value={projectDraft.name} onChange={(e) => setProjectDraft({ ...projectDraft, name: e.target.value })} />
                    </Field>
                    <Field label="Project code" hint="Used in file names, like UMBC-2026.">
                      <Input name="projectCode" value={projectDraft.code} onChange={(e) => setProjectDraft({ ...projectDraft, code: e.target.value })} />
                    </Field>
                    <Field label="Owner or client">
                      <Input name="projectClient" value={projectDraft.client_name} onChange={(e) => setProjectDraft({ ...projectDraft, client_name: e.target.value })} />
                    </Field>
                    <Field label="Site address">
                      <Input name="projectAddress" value={projectDraft.address} onChange={(e) => setProjectDraft({ ...projectDraft, address: e.target.value })} autoComplete="street-address" />
                    </Field>
                  </div>
                </fieldset>

                {canEditProject && (
                  <div className="settings-actions">
                    <Button type="submit" variant="primary" disabled={projectSaving || !projectDraft.name.trim()}>
                      {projectSaving ? 'Saving…' : 'Save project'}
                    </Button>
                    <Button variant="ghost" disabled={projectSaving} onClick={() => setProjectDraft(projectForm(project))}>Undo changes</Button>
                  </div>
                )}
              </form>

              <section className="settings-subsection" aria-labelledby="settings-photos-title">
                <header className="settings-section__head">
                  <h3 id="settings-photos-title" className="settings-section__subtitle">Photo uploads</h3>
                  <p className="settings-section__desc">Applies to photos from this device. Blueprint PDFs are never compressed.</p>
                </header>
                <Field label="Photo quality">
                  <Select
                    name="photoCompression"
                    value={photoCompression}
                    onChange={(e) => {
                      setPhotoCompression(e.target.value);
                      setPhotoCompressionPreset(e.target.value);
                    }}
                  >
                    <option value="high">High: 1920 px, best for detail</option>
                    <option value="compact">Compact: 1280 px, faster on cellular</option>
                  </Select>
                </Field>
              </section>
            </div>
          )}

          {/* ── Notifications ───────────────────────────────────────── */}
          {activeTab === 'notifications' && (
            <section className="settings-section" aria-labelledby="settings-notify-title">
              <header className="settings-section__head">
                <h2 id="settings-notify-title" className="settings-section__title">Notifications</h2>
                <p className="settings-section__desc">What you want to hear about.</p>
              </header>
              <Notice tone="info">
                Email and text delivery isn’t set up yet. Your choices are saved on this device and will apply once it is.
              </Notice>
              <div className="settings-switch-list">
                {NOTIFY_ROWS.map((row) => (
                  <SwitchRow
                    key={row.key}
                    id={`notify-${row.key}`}
                    title={row.title}
                    desc={row.desc}
                    checked={Boolean(notify[row.key])}
                    onChange={(v) => setNotifyPref(row.key, v)}
                  />
                ))}
              </div>
            </section>
          )}

          {/* ── Offline ─────────────────────────────────────────────── */}
          {activeTab === 'offline' && (
            <section className="settings-section" aria-labelledby="settings-offline-title">
              <header className="settings-section__head">
                <h2 id="settings-offline-title" className="settings-section__title">Offline</h2>
                <p className="settings-section__desc">Sheets and pins you open are saved on this device so you can keep working without signal.</p>
              </header>

              <div className={`settings-sync settings-sync--${!online ? 'offline' : queued > 0 ? 'waiting' : 'ok'}`} role="status" aria-live="polite">
                <span className="settings-sync__icon" aria-hidden="true">
                  {!online ? <CloudOff size={20} /> : queued > 0 ? <RefreshCw size={20} /> : <CheckCircle2 size={20} />}
                </span>
                <div className="settings-sync__text">
                  <strong>
                    {!online
                      ? 'You’re offline'
                      : queued > 0
                        ? `${queued} ${queued === 1 ? 'change' : 'changes'} waiting to sync`
                        : 'Everything is synced'}
                  </strong>
                  <span>
                    {!online
                      ? queued > 0
                        ? `${queued} ${queued === 1 ? 'change is' : 'changes are'} saved here and will send when you reconnect.`
                        : 'Changes you make are saved here and sent when you reconnect.'
                      : queued > 0
                        ? 'They’ll send automatically, or you can send them now.'
                        : 'All your changes have reached the server.'}
                  </span>
                </div>
                {online && queued > 0 && (
                  <Button size="sm" variant="primary" disabled={cacheBusy} onClick={handleSyncNow} icon={<RefreshCw size={14} aria-hidden="true" />}>
                    Sync now
                  </Button>
                )}
              </div>

              <dl className="settings-stats">
                <div>
                  <dt>Sheets saved</dt>
                  <dd>{cacheStats ? cacheStats.sheetsCount : '—'}</dd>
                </div>
                <div>
                  <dt>Pins saved</dt>
                  <dd>{cacheStats ? cacheStats.pinsCount : '—'}</dd>
                </div>
                <div>
                  <dt>Waiting to sync</dt>
                  <dd>{cacheStats ? queued : '—'}</dd>
                </div>
              </dl>

              <div className="settings-switch-list">
                <SwitchRow
                  id="sync-background"
                  title="Sync when the connection returns"
                  desc="Send waiting changes as soon as you’re back online."
                  checked={syncPrefs.backgroundSync !== false}
                  onChange={(v) => setSyncPref('backgroundSync', v)}
                />
                <SwitchRow
                  id="sync-cellular"
                  title="Download sheets on cellular"
                  desc="Large drawings can use a lot of data."
                  checked={Boolean(syncPrefs.autoSyncCellular)}
                  onChange={(v) => setSyncPref('autoSyncCellular', v)}
                />
              </div>

              <div className="settings-actions">
                <Button variant="danger-soft" disabled={cacheBusy} icon={<Trash2 size={16} aria-hidden="true" />} onClick={() => setConfirmPurge(true)}>
                  Clear saved sheets
                </Button>
              </div>

              <Dialog
                open={confirmPurge}
                onClose={() => !cacheBusy && setConfirmPurge(false)}
                title="Clear saved sheets and pins?"
                width={460}
                footer={(
                  <>
                    <Button variant="ghost" onClick={() => setConfirmPurge(false)} disabled={cacheBusy} data-autofocus>Cancel</Button>
                    <Button variant="danger" onClick={handlePurgeCache} disabled={cacheBusy}>Clear</Button>
                  </>
                )}
              >
                <p className="settings-dialog-text">
                  They’ll download again next time you open them, which needs a connection.
                  {queued > 0 ? ` Your ${queued} waiting ${queued === 1 ? 'change stays' : 'changes stay'} queued.` : ''}
                </p>
              </Dialog>
            </section>
          )}

          {/* ── Permissions (admin) ─────────────────────────────────── */}
          {isAdmin && activeTab === 'permissions' && (
            <section className="settings-section rbac-panel" aria-labelledby="settings-rbac-title">
              <header className="settings-section__head settings-section__head--row">
                <div>
                  <h2 id="settings-rbac-title" className="settings-section__title">Permissions</h2>
                  <p className="settings-section__desc">What each role can do, on every project. Changes apply to everyone after you save.</p>
                </div>
                {rbacDirty && <span className="rbac-dirty-pill" role="status">Unsaved changes</span>}
              </header>

              {rbacError && <Notice tone="danger">{rbacError}</Notice>}

              <div className="rbac-table-wrap">
                <table className="rbac-table" aria-label="Permissions by role">
                  <thead>
                    <tr>
                      <th className="rbac-th-cap" scope="col">Capability</th>
                      {permissions.map((row) => (
                        <th key={row.role} className="rbac-th-role" scope="col" title={row.label}>
                          <span className="rbac-role-short">{ROLE_SHORT[row.role] || row.label}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {RBAC_CAPABILITY_GROUPS.map((group) => (
                      <React.Fragment key={group.id}>
                        <tr className="rbac-group-row">
                          <th colSpan={1 + permissions.length} scope="colgroup">{group.title}</th>
                        </tr>
                        {group.capabilities.map((cap) => (
                          <tr key={cap.key} className="rbac-cap-row">
                            <th className="rbac-cap-cell" scope="row">
                              <div className="rbac-cap-title">{cap.label}</div>
                              <div className="rbac-cap-desc">{cap.description}</div>
                            </th>
                            {permissions.map((row) => {
                              const isLocked = Array.isArray(cap.lockedRoles) && cap.lockedRoles.includes(row.role);
                              return (
                                <td key={`${cap.key}-${row.role}`} className="rbac-check-cell">
                                  <label className={`rbac-check-label${isLocked ? ' is-locked' : ''}`} title={isLocked ? `Always on for ${row.label}` : undefined}>
                                    <input
                                      type="checkbox"
                                      className="rbac-checkbox"
                                      checked={Boolean(row[cap.key])}
                                      disabled={isLocked || rbacBusy}
                                      aria-label={`${cap.label} for ${row.label}`}
                                      onChange={() => handlePermissionToggle(row.role, cap.key)}
                                    />
                                    {isLocked && <Lock size={10} className="rbac-lock-icon" aria-hidden="true" />}
                                  </label>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </React.Fragment>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr>
                      <th className="rbac-foot-label" scope="row">Turned on</th>
                      {permissions.map((row) => (
                        <td key={`count-${row.role}`} className="rbac-foot-count">
                          {CAPABILITY_KEYS.filter((k) => Boolean(row[k])).length}/{CAPABILITY_KEYS.length}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                </table>
              </div>

              <div className="settings-actions">
                <Button variant="primary" onClick={handleSavePermissions} disabled={rbacBusy || !rbacDirty}>
                  {rbacBusy ? 'Saving…' : 'Save permissions'}
                </Button>
                <Button variant="ghost" onClick={handleResetPermissions} disabled={rbacBusy} icon={<RefreshCw size={14} aria-hidden="true" />}>
                  Reset to defaults
                </Button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
