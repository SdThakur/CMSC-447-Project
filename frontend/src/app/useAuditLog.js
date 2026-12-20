import { useState, useEffect, useCallback } from 'react';
import { api } from '../services/api';

/**
 * The project's activity log: loaded from the server, kept in localStorage
 * between visits, and added to as people work (also saved to the server
 * unless the entry came from the server already).
 */
export function useAuditLog({ isAuthenticated, currentUser, activeProject }) {
  const [auditLogs, setAuditLogs] = useState(() => {
    try {
      const saved = localStorage.getItem('punchlist_realtime_audit_logs');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Fetch persisted logs scoped cleanly to active project (never blocking dashboard paint)
  useEffect(() => {
    if (!isAuthenticated || currentUser?.isDemo) return;
    let active = true;
    async function loadAuditLogs() {
      try {
        const params = activeProject?.id ? { project_id: activeProject.id, limit: '50' } : { limit: '50' };
        const dbLogs = await api.getAuditLogs(params);
        if (active && Array.isArray(dbLogs)) {
          setAuditLogs(dbLogs);
        }
      } catch (err) {
        console.warn('Could not load audit logs from database:', err);
      }
    }
    loadAuditLogs();
    return () => { active = false; };
  }, [isAuthenticated, currentUser?.isDemo, activeProject?.id]);

  useEffect(() => {
    try {
      localStorage.setItem('punchlist_realtime_audit_logs', JSON.stringify(auditLogs));
    } catch (e) {
      // ignore
    }
  }, [auditLogs]);

  const addAuditLog = useCallback(({ category, action, details, target, actor, role, company, projectId, pinId, skipServer = false }) => {
    const cat = category || 'Status';
    const targetStr = target != null ? String(target) : '—';
    const newLog = {
      id: `log-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
      category: cat,
      action: action || 'Action Recorded',
      details: details || '',
      target: targetStr,
      actor: actor || currentUser?.name || 'Field Inspector',
      actorRole: role || currentUser?.role || 'Field Operations',
      actorCompany: company || currentUser?.company || 'Apex Construction GC',
      time: 'Just now',
      created_at: new Date().toISOString(),
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      color: cat === 'Projects' ? '#2563EB' : cat === 'Blueprints' ? '#7C3AED' : cat === 'Assignments' ? 'var(--amber)' : cat === 'Team' ? '#16A34A' : '#059669',
      bg: cat === 'Projects' ? '#DBEAFE' : cat === 'Blueprints' ? '#EDE9FE' : cat === 'Assignments' ? '#FEF3C7' : cat === 'Team' ? '#DCFCE7' : '#D1FAE5'
    };
    setAuditLogs(prev => [newLog, ...prev]);

    if (skipServer) return;

    // Persist to PostgreSQL audit_logs table
    api.createAuditLog({
      category: cat,
      action: action || 'Action Recorded',
      details: details || '',
      target: targetStr,
      project_id: projectId || activeProject?.id,
      pin_id: pinId != null ? String(pinId) : undefined,
      actor: actor || currentUser?.name || 'Field Inspector',
      role: role || currentUser?.role || 'Inspector',
      company: company || currentUser?.company || 'Apex Construction GC'
    }).catch(err => console.warn('Could not save audit log to DB:', err));
  }, [currentUser, activeProject?.id]);

  const handleClearLogs = async () => {
    try {
      await api.clearAuditLogs();
    } catch (e) {
      console.warn('Could not clear logs on server:', e);
    }
    setAuditLogs([]);
    localStorage.removeItem('punchlist_realtime_audit_logs');
  };

  return { auditLogs, setAuditLogs, addAuditLog, handleClearLogs };
}
