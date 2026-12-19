import React, { useState, useEffect } from 'react';
import {
  Shield,
  HardHat,
  Wrench,
  Compass,
  ClipboardCheck,
  Users,
  UserPlus,
  Mail,
  Phone,
  CheckCircle2,
  Trash2,
  X,
  Building2,
  Plus,
  Check,
  Ban,
  RotateCw,
  Copy,
  AlertTriangle,
} from 'lucide-react';
import { TRADES } from '../data/constants';
import { CANONICAL_ROLES, ROLE_LABELS, ROLE_TO_CATEGORY, hasCapability } from '../data/rbac';
import { api } from '../services/api';
import {
  Avatar, Button, Chip, Dialog, EmptyState, Field, FilterBar, IconButton, Input, Notice, SearchInput,
  Select, Spinner, StatusChip, Textarea, Toast, TradeBadge, ACCOUNT_STATUS,
} from '../ui';
import './TeamPage.css';

// CANONICAL_ROLES, ROLE_LABELS, and ROLE_TO_CATEGORY are imported from '../data/rbac'

export const STANDARD_ORGANIZATIONS = [
  'UMBC Facility Operations',
  'Apex Construction General Contracting',
  'Mechanical Partners Inc (HVAC & Plumbing)',
  'BrightVolt Electrical Services',
  'Apex Drywall & Finishes',
  'Design Team AIA & Structural Consultants',
  'Municipal Building & Safety Inspection'
];

export const isRealProject = (p) => {
  if (!p) return false;
  const id = String(p.id || '').toLowerCase();
  const name = String(p.name || '').toLowerCase();
  if (
    id.startsWith('proj-demo') ||
    id === 'b24a830c-17b8-4ef4-801e-ab32d1e21408' ||
    id === '757c1301-1828-45c6-951f-e9d91ce88e1f' ||
    id === 'proj-2' || id === 'proj-3' ||
    name.includes('mission bay') ||
    name.includes('salesforce transit') ||
    name.includes('harbor point tower 2') ||
    name.includes('beacon health')
  ) {
    return false;
  }
  return true;
};

export const isOpenProject = (p) => {
  if (!isRealProject(p)) return false;
  const s = String(p.status || 'active').toLowerCase().trim();
  return s === 'active' || s === 'open' || s === 'in_progress' || s === 'ongoing';
};

let _cachedTeamData = null;

export default function TeamPage({ currentUser, projects = [] }) {
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('all'); // 'all' | canonical role key
  const [statusFilter, setStatusFilter] = useState('all'); // 'all' | 'pending_approval' | 'pending_invitation' | 'active' | 'suspended'
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [targetTeam, setTargetTeam] = useState('admin'); // canonical role key

  // Credential Handoff Modal State (shows newly generated invite token & link)
  const [inviteModalData, setInviteModalData] = useState(null);
  const [copiedLink, setCopiedLink] = useState(false);

  // Rejection Dialog State
  const [rejectionTarget, setRejectionTarget] = useState(null);
  const [confirmTarget, setConfirmTarget] = useState(null); // { kind: 'suspend' | 'remove', member, teamKey }
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');

  // Notification Toast State
  const [toast, setToast] = useState(null);

  const showToast = (type, message) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 4000);
  };

  // Determine permissions based on current user role
  const userRole = currentUser?.role || 'admin';
  const isAdmin = hasCapability(userRole, 'adminSettings') || userRole === 'Project Executive' || userRole === 'executive';
  const isGC = hasCapability(userRole, 'manageTeam') || userRole.includes('Contractor') || userRole.includes('Superintendent');

  // Organizations list (preloaded with standard organizations, merged with DB companies)
  const [availableCompanies, setAvailableCompanies] = useState(STANDARD_ORGANIZATIONS);
  const [isCustomOrg, setIsCustomOrg] = useState(false);

  // Form State for Adding / Provisioning a Member
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    role: 'sub_contractor',
    company: 'Mechanical Partners Inc (HVAC & Plumbing)',
    customCompany: '',
    trade: 'DW',
    presence: 'on_site',
    projectIds: []
  });

  const [loadingTeam, setLoadingTeam] = useState(!_cachedTeamData);

  // Team roster organized by the 6 canonical RBAC roles (purely database driven with memory cache)
  const [teamMembers, setTeamMembers] = useState(() => {
    return _cachedTeamData || {
      admin: [],
      general_contractor: [],
      architect: [],
      field_inspector: [],
      sub_contractor: [],
      owner: []
    };
  });

  const ROLE_ICONS = {
    admin: Shield,
    general_contractor: HardHat,
    architect: Compass,
    field_inspector: ClipboardCheck,
    sub_contractor: Wrench,
    owner: Building2
  };

  // Team configurations — 6 dedicated containers matching all 6 canonical RBAC roles
  const TEAMS = CANONICAL_ROLES.map((r) => ({
    key: r.key,
    title: r.label,
    subtitle: r.title,
    icon: ROLE_ICONS[r.key] || Users,
    color: r.color,
    bg: r.bg,
    border: r.border,
    defaultRole: r.key
  }));

  // Open modal with specific target role pre-selected and all open projects assigned by default
  const handleOpenAddModal = (teamKey) => {
    // If GC, restrict to sub_contractor
    const effectiveTeam = (isGC && !isAdmin) ? 'sub_contractor' : (teamKey || 'sub_contractor');
    setTargetTeam(effectiveTeam);

    const defaultRoleKey = (isGC && !isAdmin) ? 'sub_contractor' : effectiveTeam;

    let defaultCompany = 'UMBC Facility Operations';
    if (defaultRoleKey === 'general_contractor') defaultCompany = 'Apex Construction General Contracting';
    else if (defaultRoleKey === 'sub_contractor') defaultCompany = 'Mechanical Partners Inc (HVAC & Plumbing)';
    else if (defaultRoleKey === 'architect') defaultCompany = 'Design Team AIA & Structural Consultants';
    else if (defaultRoleKey === 'owner') defaultCompany = 'UMBC Facility Operations';
    else if (defaultRoleKey === 'field_inspector') defaultCompany = 'Municipal Building & Safety Inspection';

    // Assigned projects default to all open/active projects
    const openProjects = projects.filter(isOpenProject);
    const defaultProjectIds = openProjects.length > 0 ? openProjects.map(p => p.id) : projects.map(p => p.id);

    setForm({
      name: '',
      email: '',
      phone: '+1 (617) 555-0100',
      role: defaultRoleKey,
      company: defaultCompany,
      customCompany: '',
      trade: 'DW',
      presence: 'on_site',
      projectIds: defaultProjectIds
    });
    setIsCustomOrg(false);
    setIsModalOpen(true);
  };

  // Load team members from database (stale-while-revalidate when cached)
  const refreshTeam = async ({ silent = false } = {}) => {
    if (!silent && !_cachedTeamData) setLoadingTeam(true);
    try {
      const data = await api.getTeam();
      if (Array.isArray(data)) {
        const grouped = {
          admin: [],
          general_contractor: [],
          architect: [],
          field_inspector: [],
          sub_contractor: [],
          owner: []
        };
        data.forEach(m => {
          // Use ROLE_TO_CATEGORY for authoritative grouping across all 6 canonical roles
          const bucket = ROLE_TO_CATEGORY[m.role] ?? 'sub_contractor';
          if (grouped[bucket]) {
            grouped[bucket].push(m);
          } else {
            grouped.sub_contractor.push(m);
          }
        });
        _cachedTeamData = grouped;
        setTeamMembers(grouped);
      }
    } catch (err) {
      console.warn('Could not load team members from database:', err);
    } finally {
      setLoadingTeam(false);
    }
  };

  useEffect(() => {
    refreshTeam();
    api.getCompanies().then(comps => {
      if (Array.isArray(comps)) {
        const names = comps.map(c => c.name).filter(Boolean);
        setAvailableCompanies(prev => Array.from(new Set([...prev, ...names])));
      }
    }).catch(() => {});
  }, []);

  // Submit new member provisioning
  const handleAddMemberSubmit = async (e) => {
    e.preventDefault();
    if (!form.name.trim() || !form.email.trim()) return;

    const finalCompany = (isCustomOrg ? form.customCompany.trim() : form.company.trim()) || 'PunchList Pro';
    const roleObj = CANONICAL_ROLES.find(r => r.key === form.role);
    const resolvedCategory = roleObj ? roleObj.teamCategory : (targetTeam === 'subcontractor' ? 'sub_contractor' : targetTeam);

    const payload = {
      name: form.name.trim(),
      email: form.email.trim(),
      phone: form.phone.trim(),
      role: form.role,
      organization: finalCompany,
      teamCategory: resolvedCategory || form.role,
      trade: form.role === 'sub_contractor' ? form.trade : undefined,
      project_ids: form.projectIds,
      presence: form.presence,
      presenceText: form.presence === 'on_site' ? 'On site' : form.presence === 'away' ? 'Away' : 'Offline'
    };

    try {
      const res = await api.addTeamMember(payload);
      setIsModalOpen(false);

      const createdMember = res.user || res;
      const inviteUrl = res.invitation_url || (res.invitation_token ? `${window.location.origin}/#onboard?token=${res.invitation_token}` : null);

      const targetTeamKey = ROLE_TO_CATEGORY[createdMember.role || form.role] || resolvedCategory || 'sub_contractor';

      // Prepend to roster state safely
      setTeamMembers(prev => {
        const existingList = prev[targetTeamKey] || [];
        return {
          ...prev,
          [targetTeamKey]: [createdMember, ...existingList.filter(m => m.id !== createdMember.id)]
        };
      });

      // Refresh team state silently in background
      refreshTeam({ silent: true });

      // Display credential handoff dialog with link
      if (inviteUrl) {
        setInviteModalData({
          member: createdMember,
          inviteUrl,
          inviteToken: res.invitation_token
        });
      } else {
        showToast('success', `Account created for ${createdMember.name}.`);
      }
    } catch (err) {
      console.error('Error provisioning member:', err);
      showToast('error', err.message || 'Couldn’t create the account. Check the email isn’t already in use, then try again.');
    }
  };

  // Lifecycle Action Handlers
  const handleApproveMember = async (member) => {
    try {
      const updated = await api.approveTeamMember(member.id);
      showToast('success', `${member.name} approved.`);
      setTeamMembers(prev => {
        const copy = { ...prev };
        for (const k of Object.keys(copy)) {
          copy[k] = copy[k].map(m => m.id === member.id ? { ...m, ...updated, status: updated.status || 'pending_invitation' } : m);
        }
        return copy;
      });
    } catch (err) {
      showToast('error', err.message || `Couldn’t approve ${member.name}. Check your connection and try again.`);
    }
  };

  const handleOpenRejectModal = (member) => {
    setRejectionTarget(member);
    setRejectionReason('');
  };

  const handleConfirmReject = async () => {
    if (!rejectionTarget) return;
    try {
      const updated = await api.rejectTeamMember(rejectionTarget.id, rejectionReason);
      showToast('info', `${rejectionTarget.name}’s request rejected.`);
      setTeamMembers(prev => {
        const copy = { ...prev };
        for (const k of Object.keys(copy)) {
          copy[k] = copy[k].map(m => m.id === rejectionTarget.id ? { ...m, ...updated, status: 'rejected' } : m);
        }
        return copy;
      });
      setRejectionTarget(null);
    } catch (err) {
      showToast('error', err.message || 'Couldn’t reject the request. Check your connection and try again.');
    }
  };

  const handleSuspendMember = async (member) => {
    try {
      const updated = await api.suspendTeamMember(member.id);
      showToast('info', `${member.name} suspended.`);
      setTeamMembers(prev => {
        const copy = { ...prev };
        for (const k of Object.keys(copy)) {
          copy[k] = copy[k].map(m => m.id === member.id ? { ...m, ...updated, status: 'suspended' } : m);
        }
        return copy;
      });
    } catch (err) {
      showToast('error', err.message || `Couldn’t suspend ${member.name}. Check your connection and try again.`);
    }
  };

  const handleReactivateMember = async (member) => {
    try {
      const updated = await api.reactivateTeamMember(member.id);
      showToast('success', `${member.name} reactivated.`);
      setTeamMembers(prev => {
        const copy = { ...prev };
        for (const k of Object.keys(copy)) {
          copy[k] = copy[k].map(m => m.id === member.id ? { ...m, ...updated, status: updated.status || 'active' } : m);
        }
        return copy;
      });
    } catch (err) {
      showToast('error', err.message || `Couldn’t reactivate ${member.name}. Check your connection and try again.`);
    }
  };

  const handleResendInvite = async (member) => {
    try {
      const res = await api.resendInvitation(member.id);
      const inviteUrl = res.invitation_url || `${window.location.origin}/#onboard?token=${res.invitation_token}`;
      setInviteModalData({
        member,
        inviteUrl,
        inviteToken: res.invitation_token
      });
      showToast('success', `New invite link ready for ${member.name}.`);
    } catch (err) {
      showToast('error', err.message || 'Couldn’t make a new invite link. Check your connection and try again.');
    }
  };

  const handleRemoveMember = async (teamKey, member) => {
    try {
      await api.deleteTeamMember(member.id);
    } catch (err) {
      // Keep the row: it was not deleted on the server
      showToast('error', err.message || `Couldn't remove ${member.name}. Try again.`);
      return;
    }
    showToast('info', `${member.name} was removed.`);
    setTeamMembers(prev => ({
      ...prev,
      [teamKey]: (prev[teamKey] || []).filter(m => m.id !== member.id)
    }));
  };

  const handleConfirmAction = async () => {
    if (!confirmTarget || confirmBusy) return;
    setConfirmBusy(true);
    try {
      if (confirmTarget.kind === 'suspend') await handleSuspendMember(confirmTarget.member);
      else await handleRemoveMember(confirmTarget.teamKey, confirmTarget.member);
    } finally {
      setConfirmBusy(false);
      setConfirmTarget(null);
    }
  };

  const handleCopyInvite = async (url) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch (_) {
      // Fallback
      setCopiedLink(true);
    }
  };

  const PRESENCE = {
    on_site: { tone: 'is-on-site', text: 'On site' },
    away: { tone: 'is-away', text: 'Away' },
  };
  const getPresence = (presence) => PRESENCE[presence] || { tone: 'is-offline', text: 'Offline' };

  // Count pending approvals across all categories
  const pendingApprovalCount = Object.values(teamMembers)
    .flat()
    .filter(m => (m.status || 'active') === 'pending_approval').length;

  const totalCount = TEAMS.reduce((acc, t) => acc + (teamMembers[t.key]?.length || 0), 0);
  const roleTabs = [
    { key: 'all', id: 'team-container-all', label: 'All roles', count: totalCount },
    ...TEAMS.map((team) => ({
      key: team.key,
      id: `team-container-${team.key}`,
      label: team.title,
      dot: team.color,
      count: (teamMembers[team.key] || []).length,
    })),
  ];
  const statusPills = [
    { key: 'all', label: 'All statuses' },
    { key: 'pending_approval', label: 'Pending approval', count: pendingApprovalCount, alert: pendingApprovalCount > 0 },
    { key: 'pending_invitation', label: 'Invite sent' },
    { key: 'active', label: 'Active' },
    { key: 'suspended', label: 'Suspended' },
  ];

  const visibleTeams = roleFilter === 'all' ? TEAMS : TEAMS.filter(t => t.key === roleFilter);
  const combinedMembers = visibleTeams.flatMap(t =>
    (teamMembers[t.key] || []).map(m => ({ ...m, _teamKey: t.key, _teamMeta: t }))
  );
  const filteredMembers = combinedMembers.filter(m => {
    const currentStatus = m.status || 'active';
    if (statusFilter !== 'all' && currentStatus !== statusFilter) return false;
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase().trim();
    return (
      (m.name || '').toLowerCase().includes(q) ||
      (m.email || '').toLowerCase().includes(q) ||
      (m.role || '').toLowerCase().includes(q) ||
      (ROLE_LABELS[m.role] || '').toLowerCase().includes(q) ||
      (m.company || m.organization || '').toLowerCase().includes(q)
    );
  });
  const showTradeCol = roleFilter === 'all' || roleFilter === 'sub_contractor';
  const activeRoleMeta = TEAMS.find(t => t.key === roleFilter);
  const canAddCurrent = isAdmin || (isGC && (roleFilter === 'all' || roleFilter === 'sub_contractor'));
  const columnCount = showTradeCol ? 7 : 6;
  const provisionRole = roleFilter !== 'all' ? roleFilter : (isAdmin ? 'admin' : 'sub_contractor');

  const emptyTitle = searchQuery
    ? `No one matches "${searchQuery}"`
    : statusFilter !== 'all'
    ? `No one with the status "${ACCOUNT_STATUS[statusFilter]?.label.toLowerCase() || statusFilter}"`
    : activeRoleMeta
    ? `No ${activeRoleMeta.title} accounts yet`
    : 'No team members yet';

  const activeRoleObj = CANONICAL_ROLES.find(r => r.key === form.role);
  const openProjects = projects.filter(isOpenProject);

  return (
    <div className="page-container team-page">
      {toast && <Toast type={toast.type}>{toast.message}</Toast>}

      {/* ── Header ───────────────────────────────────────────────────── */}
      <header className="team-header">
        <div className="team-header__text">
          <h1 className="team-header__title">Team</h1>
          <p className="team-header__lede">
            Add people, approve contractor requests, and send sign-up invites.
          </p>
        </div>

        <div className="team-header__actions">
          <SearchInput
            id="team-directory-search"
            name="teamSearch"
            className="team-search"
            placeholder="Search name, email or company"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search team directory"
          />

          {(isAdmin || isGC) && (
            <Button
              variant="dark"
              className="team-provision-btn"
              icon={<Plus size={16} strokeWidth={2.4} aria-hidden="true" />}
              onClick={() => handleOpenAddModal(provisionRole)}
            >
              {roleFilter !== 'all' ? `Add ${(ROLE_LABELS[roleFilter] || 'member').toLowerCase()}` : 'Add member'}
            </Button>
          )}
        </div>
      </header>

      {/* ── Role tabs ────────────────────────────────────────────────── */}
      <FilterBar
        variant="tabs"
        className="team-role-tablist"
        label="Filter directory by project role"
        items={roleTabs}
        value={roleFilter}
        onChange={setRoleFilter}
      />

      {/* ── Status filter & GC notice ────────────────────────────────── */}
      <div className="team-subbar">
        <FilterBar
          variant="pills"
          label="Filter by account status"
          items={statusPills}
          value={statusFilter}
          onChange={setStatusFilter}
        />
        {isGC && !isAdmin && (
          <Notice tone="hold">
            New subcontractor accounts need a facility administrator's approval before they can sign in.
          </Notice>
        )}
      </div>

      {/* ── Directory ────────────────────────────────────────────────── */}
      <div className="card team-directory-card">
        <div className="team-directory-scroll">
          <table className="ui-table ui-table--cards team-directory-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Organization</th>
                {showTradeCol && <th scope="col">Trade</th>}
                <th scope="col">Status</th>
                <th scope="col" className="team-col-presence">Presence</th>
                <th scope="col" className="is-end"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {filteredMembers.map((member) => {
                const presence = getPresence(member.presence);
                const status = member.status || 'active';
                const isPendingApproval = status === 'pending_approval';
                const isPendingInvitation = status === 'pending_invitation';
                const isSuspended = status === 'suspended';
                const isRejected = status === 'rejected';
                const isSelf = currentUser && member.id === currentUser.id;
                const rowTone = isPendingApproval ? 'is-hold' : isSuspended ? 'is-danger' : undefined;

                return (
                  <tr key={member.id} className={rowTone}>
                    <td className="is-primary">
                      <div className="team-person">
                        <span className="team-person__avatar">
                          <Avatar src={member.avatar_url || member.avatar} name={member.name} size={36} />
                          <span className={`team-person__presence ${presence.tone}`} title={member.presenceText || presence.text} />
                        </span>
                        <div className="team-person__text">
                          <div className="team-person__name">{member.name}</div>
                          {member.email && <div className="team-person__email">{member.email}</div>}
                          <div className="team-person__presence-text">{member.presenceText || presence.text}</div>
                        </div>
                      </div>
                    </td>

                    <td data-label="Role">
                      <Chip tone="neutral" dot={member._teamMeta?.color}>
                        {ROLE_LABELS[member.role] || member.role}
                      </Chip>
                    </td>

                    <td data-label="Organization" className="is-muted team-col-org">
                      {member.company || member.organization || '—'}
                    </td>

                    {showTradeCol && (
                      <td data-label="Trade">
                        <TradeBadge trade={member.trade} />
                      </td>
                    )}

                    <td data-label="Status">
                      <StatusChip status={status} />
                      {isRejected && member.rejection_reason && (
                        <div className="team-reject-reason">Reason: {member.rejection_reason}</div>
                      )}
                    </td>

                    <td data-label="Presence" className="team-col-presence">
                      <span className={`team-presence ${presence.tone}`}>
                        {member.presenceText || presence.text}
                      </span>
                    </td>

                    <td className="is-end">
                      <div className="team-actions">
                        {isPendingApproval && isAdmin && (
                          <>
                            <Button
                              size="sm"
                              variant="go"
                              icon={<Check size={14} strokeWidth={3} aria-hidden="true" />}
                              onClick={() => handleApproveMember(member)}
                              aria-label={`Approve ${member.name}`}
                            >
                              Approve
                            </Button>
                            <Button
                              size="sm"
                              variant="danger-soft"
                              icon={<X size={14} strokeWidth={3} aria-hidden="true" />}
                              onClick={() => handleOpenRejectModal(member)}
                              aria-label={`Reject ${member.name}`}
                            >
                              Reject
                            </Button>
                          </>
                        )}

                        {(isPendingInvitation || isPendingApproval) && (
                          <IconButton tone="info" label={`Copy a new invite link for ${member.name}`} onClick={() => handleResendInvite(member)}>
                            <Copy size={16} aria-hidden="true" />
                          </IconButton>
                        )}

                        {isAdmin && !isSelf && !isPendingApproval && !isRejected && (
                          isSuspended ? (
                            <IconButton tone="go" label={`Reactivate ${member.name}`} onClick={() => handleReactivateMember(member)}>
                              <RotateCw size={16} aria-hidden="true" />
                            </IconButton>
                          ) : (
                            <IconButton tone="danger" label={`Suspend ${member.name}`} onClick={() => setConfirmTarget({ kind: 'suspend', member })}>
                              <Ban size={16} aria-hidden="true" />
                            </IconButton>
                          )
                        )}

                        {member.email && (
                          <IconButton href={`mailto:${member.email}`} label={`Email ${member.name}`}>
                            <Mail size={16} aria-hidden="true" />
                          </IconButton>
                        )}
                        {member.phone && (
                          <IconButton href={`tel:${member.phone}`} label={`Call ${member.name}`}>
                            <Phone size={16} aria-hidden="true" />
                          </IconButton>
                        )}

                        {isAdmin && !isSelf && (
                          <IconButton tone="danger" label={`Remove ${member.name}`} onClick={() => setConfirmTarget({ kind: 'remove', member, teamKey: member._teamKey })}>
                            <Trash2 size={16} aria-hidden="true" />
                          </IconButton>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {loadingTeam && filteredMembers.length === 0 && (
                <tr className="ui-table__full">
                  <td colSpan={columnCount}>
                    <div className="team-loading">
                      <Spinner label="Loading team" />
                      <span>Loading team…</span>
                    </div>
                  </td>
                </tr>
              )}

              {!loadingTeam && filteredMembers.length === 0 && (
                <tr className="ui-table__full">
                  <td colSpan={columnCount}>
                    <EmptyState
                      icon={Users}
                      title={emptyTitle}
                      action={!searchQuery && canAddCurrent && (
                        <Button
                          size="sm"
                          icon={<Plus size={14} aria-hidden="true" />}
                          onClick={() => handleOpenAddModal(roleFilter !== 'all' ? roleFilter : 'sub_contractor')}
                        >
                          Provision {activeRoleMeta ? activeRoleMeta.title : 'Member'}
                        </Button>
                      )}
                    />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ── Provision member ─────────────────────────────────────────── */}
      <Dialog
        open={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title="Provision a user account"
        description="Choose their role, company and projects. They'll get a one-time link to set their own password."
        width={560}
        as="form"
        bodyProps={{ onSubmit: handleAddMemberSubmit }}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setIsModalOpen(false)}>Cancel</Button>
            <Button type="submit" variant="primary" icon={<UserPlus size={16} aria-hidden="true" />}>
              Create account and invite
            </Button>
          </>
        )}
      >
        {isGC && !isAdmin && (
          <Notice tone="hold">
            New subcontractor accounts start as <em>pending approval</em>. A facility administrator must approve them before they can sign in.
          </Notice>
        )}

        {isAdmin && (
          <fieldset className="team-category-picker">
            <legend className="ui-field__label">Personnel category</legend>
            <div className="team-category-grid">
              {TEAMS.map((t) => (
                <button
                  type="button"
                  key={t.key}
                  className="team-category"
                  aria-pressed={targetTeam === t.key}
                  style={{ '--team-color': t.color, '--team-tint': t.bg }}
                  onClick={() => {
                    setTargetTeam(t.key);
                    setForm(f => ({ ...f, role: t.defaultRole }));
                  }}
                >
                  <t.icon size={16} aria-hidden="true" />
                  <span>{t.title.replace(' Team', '').replace(' Members', '')}</span>
                </button>
              ))}
            </div>
          </fieldset>
        )}

        <div className="team-form-row">
          <Field label="Full name" required>
            <Input
              id="team-member-name"
              type="text"
              placeholder="Jordan Miller"
              autoComplete="off"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </Field>
          <Field label="Work email" required>
            <Input
              id="team-member-email"
              type="email"
              placeholder="jordan@company.com"
              autoComplete="off"
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
            />
          </Field>
        </div>

        <div className="team-form-row">
          <Field label="Role / position title" required>
            <Select
              id="user-role-select"
              value={form.role}
              onChange={(e) => {
                const selectedKey = e.target.value;
                const roleObj = CANONICAL_ROLES.find(r => r.key === selectedKey);
                setForm(f => ({ ...f, role: selectedKey }));
                if (roleObj) setTargetTeam(roleObj.teamCategory);
              }}
            >
              {(isGC && !isAdmin
                ? CANONICAL_ROLES.filter(r => r.key === 'sub_contractor')
                : CANONICAL_ROLES
              ).map(r => (
                <option key={r.key} value={r.key}>{r.label} ({r.title})</option>
              ))}
            </Select>
          </Field>

          <div className="team-org">
            <Field label="Company / organization" required>
              <Select
                id="user-org-select"
                value={isCustomOrg ? '__custom__' : form.company}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === '__custom__') {
                    setIsCustomOrg(true);
                  } else {
                    setIsCustomOrg(false);
                    setForm(f => ({ ...f, company: val }));
                  }
                }}
              >
                {availableCompanies.map(c => (
                  <option key={c} value={c}>{c}</option>
                ))}
                <option value="__custom__">Other organization…</option>
              </Select>
            </Field>
            {isCustomOrg && (
              <Input
                type="text"
                required
                aria-label="Organization name"
                placeholder="Organization name"
                value={form.customCompany}
                onChange={(e) => setForm(f => ({ ...f, customCompany: e.target.value }))}
                autoFocus
              />
            )}
          </div>
        </div>

        {activeRoleObj && (
          <div className="team-role-note" style={{ '--team-color': activeRoleObj.color, '--team-tint': activeRoleObj.bg }}>
            <div className="team-role-note__title">
              {activeRoleObj.label} <span>({activeRoleObj.title})</span>
            </div>
            <p>{activeRoleObj.description}</p>
          </div>
        )}

        {projects.length > 0 && (
          <fieldset className="team-projects">
            <div className="ui-field__label">
              <legend>Assigned projects</legend>
              <span className="team-projects__actions">
                <Button variant="link" size="sm" onClick={() => setForm(f => ({ ...f, projectIds: openProjects.map(p => p.id) }))}>
                  Select all open ({openProjects.length})
                </Button>
                <Button variant="link" size="sm" className="ui-btn--muted" onClick={() => setForm(f => ({ ...f, projectIds: [] }))}>
                  Clear
                </Button>
              </span>
            </div>
            <p className="ui-field__hint">All open projects are selected to start with.</p>
            <div className="team-projects__list">
              {projects.filter(isRealProject).map(proj => {
                const isChecked = form.projectIds.includes(proj.id);
                const isOpen = isOpenProject(proj);
                return (
                  <label key={proj.id} className="team-project">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={(e) => {
                        setForm(f => ({
                          ...f,
                          projectIds: e.target.checked
                            ? [...f.projectIds, proj.id]
                            : f.projectIds.filter(id => id !== proj.id),
                        }));
                      }}
                    />
                    <span className="team-project__name">{proj.name}</span>
                    <span className="team-project__code">{proj.code || 'Project'}</span>
                    <Chip tone={isOpen ? 'go' : 'muted'}>{isOpen ? 'Open' : (proj.status || 'Archived')}</Chip>
                  </label>
                );
              })}
            </div>
          </fieldset>
        )}

        {targetTeam === 'sub_contractor' && (
          <Field label="Trade">
            <Select value={form.trade} onChange={(e) => setForm({ ...form, trade: e.target.value })}>
              {Object.keys(TRADES).map(k => (
                <option key={k} value={k}>{k} · {TRADES[k].name}</option>
              ))}
            </Select>
          </Field>
        )}
      </Dialog>

      {/* ── Invite link handoff ──────────────────────────────────────── */}
      <Dialog
        open={!!inviteModalData}
        onClose={() => setInviteModalData(null)}
        title="Account created"
        description="Send this one-time link so they can set their own password. It expires in 7 days."
        icon={<span className="team-success-icon"><CheckCircle2 size={22} aria-hidden="true" /></span>}
        footer={<Button variant="secondary" onClick={() => setInviteModalData(null)}>Done</Button>}
      >
        {inviteModalData && (
          <>
            <dl className="team-invite-summary">
              <div><dt>Name</dt><dd>{inviteModalData.member?.name}</dd></div>
              <div><dt>Email</dt><dd>{inviteModalData.member?.email}</dd></div>
              <div><dt>Role</dt><dd>{ROLE_LABELS[inviteModalData.member?.role] || inviteModalData.member?.role}</dd></div>
            </dl>

            <Field label="Invite link">
              <div className="team-invite-link">
                <Input type="text" readOnly value={inviteModalData.inviteUrl} onFocus={(e) => e.target.select()} />
                <Button
                  variant="primary"
                  icon={copiedLink ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                  onClick={() => handleCopyInvite(inviteModalData.inviteUrl)}
                >
                  {copiedLink ? 'Copied' : 'Copy link'}
                </Button>
              </div>
            </Field>

            <p className="ui-field__hint">
              The link lets them confirm their identity and choose a password. Passwords are never emailed or stored in plain text.
            </p>
          </>
        )}
      </Dialog>

      {/* ── Reject request ───────────────────────────────────────────── */}
      <Dialog
        open={!!confirmTarget}
        onClose={() => !confirmBusy && setConfirmTarget(null)}
        title={confirmTarget?.kind === 'remove' ? `Remove ${confirmTarget?.member?.name}?` : `Suspend ${confirmTarget?.member?.name}?`}
        width={460}
        icon={<AlertTriangle size={20} className="team-danger-icon" aria-hidden="true" />}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setConfirmTarget(null)} disabled={confirmBusy} data-autofocus>Cancel</Button>
            <Button variant="danger" onClick={handleConfirmAction} disabled={confirmBusy}>
              {confirmTarget?.kind === 'remove' ? 'Remove account' : 'Suspend account'}
            </Button>
          </>
        )}
      >
        <p className="team-confirm-text">
          {confirmTarget?.kind === 'remove'
            ? 'Their account is deleted and they lose access to every project. This can’t be undone.'
            : 'They’re signed out and blocked from all projects until you reactivate them. Their pins, photos and comments stay.'}
        </p>
      </Dialog>

      <Dialog
        open={!!rejectionTarget}
        onClose={() => setRejectionTarget(null)}
        title="Reject account request"
        width={460}
        icon={<AlertTriangle size={20} className="team-danger-icon" aria-hidden="true" />}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setRejectionTarget(null)}>Cancel</Button>
            <Button variant="danger" onClick={handleConfirmReject}>Reject request</Button>
          </>
        )}
      >
        {rejectionTarget && (
          <>
            <p className="team-dialog-text">
              Reject the account request for <strong>{rejectionTarget.name}</strong> ({rejectionTarget.email})?
            </p>
            <Field label="Reason" hint="Saved in the audit log.">
              <Textarea
                rows={3}
                placeholder="Trade license could not be verified"
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                data-autofocus
              />
            </Field>
          </>
        )}
      </Dialog>
    </div>
  );
}
