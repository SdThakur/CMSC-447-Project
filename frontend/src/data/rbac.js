/**
 * PunchList Pro — RBAC Single Source of Truth
 * All role definitions, capability groups, labels, and permissions live here.
 * Import from this file — do NOT define roles inline in components.
 */

/** Human-readable label for each canonical role key */
export const ROLE_LABELS = {
  admin:              'Facility Administrator',
  general_contractor: 'General Contractor',
  architect:          'Architect / Engineer',
  field_inspector:    'Field Inspector',
  sub_contractor:     'Trade Subcontractor',
  owner:              'Owner Representative',
};

/** 4 structured domain groups × 14 granular capabilities (mirrors backend permissions.py) */
export const RBAC_CAPABILITY_GROUPS = [
  {
    id: 'blueprints',
    title: 'Blueprints & Field Capture',
    capabilities: [
      {
        key: 'viewBlueprints',
        label: 'View Blueprints',
        description: 'Open floor plans, inspect drawing layers, and read punch details.',
        lockedRoles: ['admin'],
      },
      {
        key: 'dropPins',
        label: 'Drop Pins',
        description: 'Place spatial punch markers and log new field deficiencies.',
      },
      {
        key: 'manageMarkups',
        label: 'Draw Markups',
        description: 'Add or remove redline clouds, callouts, and measurements on sheets.',
      },
      {
        key: 'uploadPhotos',
        label: 'Upload Photos',
        description: 'Attach inspection issues and proof-of-completion site photos.',
      },
    ],
  },
  {
    id: 'lifecycle',
    title: 'Punch Lifecycle & Collaboration',
    capabilities: [
      {
        key: 'updateWorkStatus',
        label: 'Update Work Status',
        description: 'Advance assigned punch items from Open to In Progress and Review.',
      },
      {
        key: 'assignPunches',
        label: 'Assign Subs & Leads',
        description: 'Delegate punch items to subcontractors, trade leads, and due dates.',
      },
      {
        key: 'approvePunches',
        label: 'Approve Signoffs',
        description: 'Review contractor submissions and promote or reject remediation.',
      },
      {
        key: 'closeAndDeletePins',
        label: 'Close & Delete Pins',
        description: 'Perform final punch closeout and permanently delete punch records.',
      },
      {
        key: 'postComments',
        label: 'Post Comments',
        description: 'Write threaded field notes, questions, and directives on items.',
      },
    ],
  },
  {
    id: 'documents',
    title: 'Documents & Reporting',
    capabilities: [
      {
        key: 'editDocs',
        label: 'Upload Docs',
        description: 'Upload and remove project RFIs, submittals, specs, and closeout files.',
      },
      {
        key: 'manageBlueprints',
        label: 'Upload Drawing Sets',
        description: 'Ingest multi-page PDF/image blueprints and publish sheet revisions.',
      },
      {
        key: 'exportReports',
        label: 'Export PDF & CSV',
        description: 'Download annotated blueprint PDFs, Excel workbooks, and CSV logs.',
      },
    ],
  },
  {
    id: 'admin',
    title: 'Team & System Admin',
    capabilities: [
      {
        key: 'manageTeam',
        label: 'Invite & Manage Team',
        description: 'Invite members, manage subcontractors, and edit project roster scope.',
      },
      {
        key: 'adminSettings',
        label: 'Admin Settings',
        description: 'Approve accounts, clear audit logs, create projects, and edit RBAC.',
        lockedRoles: ['admin'],
      },
    ],
  },
];

export const CAPABILITY_KEYS = RBAC_CAPABILITY_GROUPS.flatMap((group) =>
  group.capabilities.map((cap) => cap.key)
);

/**
 * Permissions matrix — 6 canonical rows × 14 capabilities.
 * Used by SettingsPage "Role Permissions" tab, constants.js INITIAL_SETTINGS, and live checks.
 */
export const ROLE_PERMISSIONS = [
  {
    role: 'admin',
    label: 'Facility Administrator',
    viewBlueprints: true,
    dropPins: true,
    manageMarkups: true,
    uploadPhotos: true,
    updateWorkStatus: true,
    assignPunches: true,
    approvePunches: true,
    closeAndDeletePins: true,
    postComments: true,
    editDocs: true,
    manageBlueprints: true,
    exportReports: true,
    manageTeam: true,
    adminSettings: true,
  },
  {
    role: 'general_contractor',
    label: 'General Contractor',
    viewBlueprints: true,
    dropPins: true,
    manageMarkups: true,
    uploadPhotos: true,
    updateWorkStatus: true,
    assignPunches: true,
    approvePunches: true,
    closeAndDeletePins: false,
    postComments: true,
    editDocs: true,
    manageBlueprints: true,
    exportReports: true,
    manageTeam: true,
    adminSettings: false,
  },
  {
    role: 'architect',
    label: 'Architect / Engineer',
    viewBlueprints: true,
    dropPins: true,
    manageMarkups: true,
    uploadPhotos: true,
    updateWorkStatus: true,
    assignPunches: false,
    approvePunches: false,
    closeAndDeletePins: false,
    postComments: true,
    editDocs: true,
    manageBlueprints: false,
    exportReports: true,
    manageTeam: false,
    adminSettings: false,
  },
  {
    role: 'field_inspector',
    label: 'Field Inspector',
    viewBlueprints: true,
    dropPins: true,
    manageMarkups: true,
    uploadPhotos: true,
    updateWorkStatus: true,
    assignPunches: false,
    approvePunches: false,
    closeAndDeletePins: false,
    postComments: true,
    editDocs: false,
    manageBlueprints: false,
    exportReports: false,
    manageTeam: false,
    adminSettings: false,
  },
  {
    role: 'sub_contractor',
    label: 'Trade Subcontractor',
    viewBlueprints: true,
    dropPins: false,
    manageMarkups: false,
    uploadPhotos: true,
    updateWorkStatus: true,
    assignPunches: false,
    approvePunches: false,
    closeAndDeletePins: false,
    postComments: true,
    editDocs: false,
    manageBlueprints: false,
    exportReports: false,
    manageTeam: false,
    adminSettings: false,
  },
  {
    role: 'owner',
    label: 'Owner Representative',
    viewBlueprints: true,
    dropPins: false,
    manageMarkups: false,
    uploadPhotos: false,
    updateWorkStatus: false,
    assignPunches: false,
    approvePunches: false,
    closeAndDeletePins: false,
    postComments: true,
    editDocs: false,
    manageBlueprints: false,
    exportReports: true,
    manageTeam: false,
    adminSettings: false,
  },
];

/**
 * Maps each canonical role key -> TeamPage UI bucket.
 */
export const ROLE_TO_CATEGORY = {
  admin:              'admin',
  general_contractor: 'general_contractor',
  architect:          'architect',
  field_inspector:    'field_inspector',
  sub_contractor:     'sub_contractor',
  owner:              'owner',
};

/** Full canonical role definitions with UI metadata (colours, descriptions). */
export const CANONICAL_ROLES = [
  {
    key: 'admin',
    label: 'Facility Administrator',
    title: 'Project Director, Facility Owner',
    description: 'Full System Authority: Provisions user accounts, manages sheet uploads, modifies system settings, and holds closeout & delete authority.',
    teamCategory: 'admin',
    color: '#DC2626',
    bg: '#FEE2E2',
    border: '#FCA5A5',
  },
  {
    key: 'general_contractor',
    label: 'General Contractor',
    title: 'Project Superintendent, GC Project Manager',
    description: 'Field Coordination: Allocates items to trade subcontractors, approves or rejects subcontractor remediation submissions, and sponsors subcontractor accounts.',
    teamCategory: 'general_contractor',
    color: '#D97706',
    bg: '#FEF3C7',
    border: '#FCD34D',
  },
  {
    key: 'architect',
    label: 'Architect / Engineer',
    title: 'Design Team AIA, Structural Consultant',
    description: 'Specification Compliance: Drops specification discrepancy pins, publishes RFIs & specifications, reviews drawing sets, and exports reports.',
    teamCategory: 'architect',
    color: '#7C3AED',
    bg: '#EDE9FE',
    border: '#C4B5FD',
  },
  {
    key: 'field_inspector',
    label: 'Field Inspector',
    title: 'Municipal Building Inspector, QA/QC Lead',
    description: 'Inspection Capture: Walks jobsite floors, anchors punch pins and redline markups with photos and priority tags.',
    teamCategory: 'field_inspector',
    color: '#EA580C',
    bg: '#FFEDD5',
    border: '#FDBA74',
  },
  {
    key: 'sub_contractor',
    label: 'Trade Subcontractor',
    title: 'Mechanical, Electrical, Plumbing, Drywall Foremen',
    description: 'Strictly Scoped: Views pins assigned to their trade/company, updates remediation progress (Open -> In Progress -> Contractor Review), and attaches proof photos.',
    teamCategory: 'sub_contractor',
    color: '#2563EB',
    bg: '#DBEAFE',
    border: '#93C5FD',
  },
  {
    key: 'owner',
    label: 'Owner Representative',
    title: 'Client Executive, Capital Asset Manager',
    description: 'Executive Visibility: Read-only oversight across project milestones, discussions, and formal PDF/CSV closeout report generation.',
    teamCategory: 'owner',
    color: '#059669',
    bg: '#D1FAE5',
    border: '#6EE7B7',
  },
];

const RBAC_STORAGE_KEY = 'punchlist_rbac_overrides';

export function normalizeRoleMatrix(rows) {
  const incoming = Array.isArray(rows) ? rows : [];
  return ROLE_PERMISSIONS.map((base) => {
    const match = incoming.find((o) => o && o.role === base.role);
    const merged = { ...base };
    if (match) {
      for (const key of CAPABILITY_KEYS) {
        if (key in match) {
          merged[key] = Boolean(match[key]);
        }
      }
    }
    if (merged.role === 'admin') {
      merged.adminSettings = true;
      merged.viewBlueprints = true;
    }
    return merged;
  });
}

/**
 * Return the effective 6-row permissions matrix (defaults merged with any
 * saved/hydrated overrides in localStorage).
 */
export function getEffectiveRolePermissions() {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(RBAC_STORAGE_KEY) : null;
    if (raw) {
      const overrides = JSON.parse(raw);
      if (Array.isArray(overrides)) {
        return normalizeRoleMatrix(overrides);
      }
    }
  } catch {
    // ignore storage errors
  }
  return ROLE_PERMISSIONS.map((r) => ({ ...r }));
}

/** Persist admin-edited RBAC matrix overrides locally and notify mounted views. */
export function saveRolePermissions(matrix) {
  const normalized = normalizeRoleMatrix(matrix);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(RBAC_STORAGE_KEY, JSON.stringify(normalized));
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('punchlist:rbac-updated'));
    }
  } catch {
    // ignore storage errors
  }
  return normalized;
}

/** Hydrate local RBAC store from server GET /api/rbac/permissions or Socket.IO sync. */
export function hydrateRolePermissions(serverMatrix) {
  if (!Array.isArray(serverMatrix) || serverMatrix.length === 0) return getEffectiveRolePermissions();
  return saveRolePermissions(serverMatrix);
}

/** Clear local RBAC overrides back to canonical defaults and notify views. */
export function resetRolePermissionsLocal() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(RBAC_STORAGE_KEY);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('punchlist:rbac-updated'));
    }
  } catch {
    // ignore storage errors
  }
  return ROLE_PERMISSIONS.map((r) => ({ ...r }));
}

/**
 * Check whether `role` has `capability`.
 * Unknown/null roles default to least-privileged ('sub_contractor').
 */
export function hasCapability(role, capability) {
  const key = String(role || 'sub_contractor').trim().toLowerCase();
  const matrix = getEffectiveRolePermissions();
  const row = matrix.find((r) => r.role === key) || matrix.find((r) => r.role === 'sub_contractor');
  return Boolean(row && row[capability]);
}
