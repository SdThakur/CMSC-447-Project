/**
 * Shared punch-item assignment and field normalization helpers.
 * Ensures person, subcontractor, and contractor names resolve consistently
 * across Dashboard, BlueprintViewer, QuickSearchModal, and exports.
 */

import { sentenceCase } from './activityFormat';

// The API stores statuses as 'in_progress'; the screens compare against these labels.
const STATUS_LABEL = {
  open: 'Open',
  assigned: 'Open',
  in_progress: 'In Progress',
  in_review: 'In Review',
  submitted_for_contractor_review: 'In Review',
  submitted_for_admin_review: 'In Review',
  resolved: 'Resolved',
  closed: 'Resolved',
  rejected: 'Rejected',
};

/** 'in_progress' or 'In progress' -> 'In Progress'; unknown values pass through. */
export function displayPinStatus(status) {
  if (!status) return 'Open';
  const key = String(status).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return STATUS_LABEL[key] || status;
}

function cleanText(val) {
  if (val == null) return '';
  return String(val).trim();
}

function cleanAssigneeText(val) {
  const txt = cleanText(val);
  if (!txt || txt.toLowerCase() === 'unassigned') return '';
  return txt;
}

/**
 * Resolve display values for a punch item's Assignee cell/fields:
 * - primaryLabel: assigned person's name if present, else assigned subcontractor/company/contractor, else 'Unassigned'
 * - secondaryLabel: company/role subtitle without showing false "Unassigned" or duplicate labels
 * - personName: assigned person name (or '')
 * - companyName: assigned subcontractor/company/contractor name (or '')
 */
export function resolvePinAssignee(pin) {
  if (!pin || typeof pin !== 'object') {
    return {
      primaryLabel: 'Unassigned',
      secondaryLabel: '',
      personName: '',
      companyName: '',
      subcontractorName: '',
      contractorName: '',
    };
  }

  const subcontractorName = cleanAssigneeText(pin.assigned_subcontractor_name);
  const contractorName = cleanAssigneeText(pin.assigned_contractor_name);
  const companyField = cleanAssigneeText(pin.assigned_to_company) || cleanAssigneeText(pin.company);
  const companyName = subcontractorName || companyField || contractorName || '';

  const personName = cleanAssigneeText(pin.assigned_to_name) || cleanAssigneeText(pin.assignee);
  const primaryLabel = personName || companyName || 'Unassigned';

  let secondaryLabel = '';
  if (personName && companyName && personName.toLowerCase() !== companyName.toLowerCase()) {
    secondaryLabel = companyName;
  } else if (subcontractorName) {
    secondaryLabel =
      contractorName && contractorName.toLowerCase() !== subcontractorName.toLowerCase()
        ? `${contractorName} · Sub`
        : 'Trade Subcontractor';
  } else if (companyField) {
    secondaryLabel = 'Assigned Trade';
  } else if (contractorName) {
    secondaryLabel = 'General Contractor';
  }

  return {
    primaryLabel,
    secondaryLabel,
    personName,
    companyName,
    subcontractorName,
    contractorName,
  };
}

function formatActivityTimestamp(val) {
  const s = cleanText(val);
  if (!s) return 'Recent';
  if (!s.includes('T') && s.length < 16) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  return d.toLocaleString([], {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function normalizePinComment(c) {
  if (!c || typeof c !== 'object') return c;
  const authorName = cleanText(c.author_name || c.author) || 'Field Inspector';
  const rawRole = cleanText(c.author_role || c.role);
  const roleLabel = rawRole ? rawRole.replace(/_/g, ' ') : cleanText(c.author_company) || 'Team Member';
  const bodyText = c.body ?? c.text ?? '';
  const timeLabel = c.time || formatActivityTimestamp(c.created_at);

  return {
    ...c,
    author: authorName,
    author_name: authorName,
    role: roleLabel,
    author_role: rawRole || roleLabel,
    text: bodyText,
    body: bodyText,
    time: timeLabel,
  };
}

export function normalizePinHistoryEntry(h) {
  if (!h || typeof h !== 'object') return h;
  const byName = cleanText(h.user_name || h.by) || 'System';
  return {
    ...h,
    action: sentenceCase(h.action || 'Activity'),
    by: byName,
    user_name: byName,
    details: cleanText(h.details),
    time: h.time || formatActivityTimestamp(h.created_at || h.timestamp),
  };
}

/**
 * Normalize a backend/socket/offline punch item into a canonical UI object
 * so `assignee`, `company`, `photos`, `comments`, and `history` never disappear after reload or socket sync.
 */
export function normalizePin(pin) {
  if (!pin || typeof pin !== 'object') return pin;
  const {
    primaryLabel,
    personName,
    companyName,
    subcontractorName,
    contractorName,
  } = resolvePinAssignee(pin);

  const canonicalPerson =
    cleanAssigneeText(pin.assigned_to_name) ||
    (personName && personName.toLowerCase() !== companyName.toLowerCase() ? personName : '');

  const normPhotos = Array.isArray(pin.photos) ? pin.photos : undefined;
  const normComments = Array.isArray(pin.comments) ? pin.comments.map(normalizePinComment) : undefined;
  const normHistory = Array.isArray(pin.history) ? pin.history.map(normalizePinHistoryEntry) : undefined;

  return {
    ...pin,
    status: displayPinStatus(pin.status),
    assigned_to_name: canonicalPerson || null,
    assigned_subcontractor_name: subcontractorName || pin.assigned_subcontractor_name || null,
    assigned_contractor_name: contractorName || pin.assigned_contractor_name || null,
    assigned_to_company: companyName || pin.assigned_to_company || '',
    assignee: primaryLabel,
    company: companyName || '',
    ...(normPhotos !== undefined ? { photos: normPhotos } : {}),
    ...(normComments !== undefined ? { comments: normComments } : {}),
    ...(normHistory !== undefined ? { history: normHistory } : {}),
  };
}

/**
 * Load active team members and uncovered subcontractor/GC companies
 * for assignee dropdowns in NewPunchModal and BlueprintViewer.
 */
export async function fetchAssignablePartners(apiClient) {
  const [teamRes, companiesRes] = await Promise.allSettled([
    apiClient.getTeam(),
    apiClient.getCompanies(),
  ]);

  const team = teamRes.status === 'fulfilled' && Array.isArray(teamRes.value) ? teamRes.value : [];
  const companies = companiesRes.status === 'fulfilled' && Array.isArray(companiesRes.value) ? companiesRes.value : [];

  const list = [];
  const seen = new Set();
  const coveredCompanyIds = new Set();

  for (const u of team) {
    if (!u?.id || u.status === 'rejected' || u.status === 'suspended') continue;
    const role = (u.role || '').toLowerCase();
    if (role === 'owner') continue;
    const key = `usr:${u.id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (u.company_id) coveredCompanyIds.add(String(u.company_id));

    const roleLabel =
      role === 'admin' ? 'Facility Admin' :
      role === 'general_contractor' ? 'General Contractor' :
      role === 'sub_contractor' ? 'Trade Subcontractor' :
      role.replace(/_/g, ' ');

    list.push({
      id: key,
      userId: u.id,
      companyId: u.company_id || null,
      role,
      name: u.name || u.email,
      company: u.organization || u.company || '',
      trade: u.trade ? `${roleLabel} · ${u.trade}` : roleLabel,
    });
  }

  for (const c of companies) {
    if (!c?.id || coveredCompanyIds.has(String(c.id))) continue;
    const cTypeRaw = (c.company_type || c.type || '').toLowerCase();
    const isGc = cTypeRaw === 'general_contractor' || cTypeRaw === 'contractor';
    const isSub = cTypeRaw === 'sub_contractor' || cTypeRaw === 'subcontractor';
    if (cTypeRaw && !isGc && !isSub) continue;
    const key = `cmp:${c.id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    list.push({
      id: key,
      userId: null,
      companyId: c.id,
      role: isGc ? 'general_contractor' : 'sub_contractor',
      name: '',
      company: c.name || 'Trade Partner',
      trade: isGc ? 'General Contractor' : (c.trade ? `Trade Subcontractor · ${c.trade}` : 'Trade Subcontractor'),
    });
  }

  return list;
}

/** The /pins/:id/assign body for a partner from fetchAssignablePartners (null = unassign). */
export function assignmentPayload(partner) {
  if (!partner) {
    return {
      subcontractor_company_id: null,
      contractor_company_id: null,
      user_id: null,
      assigned_to_name: '',
      assigned_to_company: '',
    };
  }
  const companyKey = partner.role === 'general_contractor' ? 'contractor_company_id' : 'subcontractor_company_id';
  return {
    [companyKey]: partner.companyId,
    user_id: partner.userId,
    assigned_to_name: partner.name || '',
    assigned_to_company: partner.company || '',
  };
}

/** True when a punch item is assigned to this user, by id, by name, or to their company with no person named. */
export function isAssignedToUser(pin, user) {
  if (!pin || !user) return false;
  const myId = user.id != null ? String(user.id) : null;
  const ids = [pin.assigned_to, pin.assigned_to_id, pin.assignee_id, pin.assigned_to_user_id]
    .filter((v) => v != null)
    .map(String);
  if (myId && ids.includes(myId)) return true;
  const a = resolvePinAssignee(pin);
  const myName = String(user.name || '').trim().toLowerCase();
  if (myName && a.personName.toLowerCase() === myName) return true;
  const myCompany = String(user.company || '').trim().toLowerCase();
  return Boolean(myCompany) && !a.personName && a.companyName.toLowerCase() === myCompany;
}
