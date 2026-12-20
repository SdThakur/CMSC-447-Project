import { useEffect } from 'react';
import { getSocket } from '../services/api';
import { hydrateRolePermissions } from '../data/rbac';
import { normalizePin, normalizePinComment } from '../utils/pinNormalize';

/**
 * Changes other people make, pushed over the socket: new and updated pins,
 * photos, comments, documents, activity and role permissions. Only events
 * for the open project are applied.
 */
export function useLiveUpdates({
  isAuthenticated,
  authInitializing,
  activeProject,
  addAuditLog,
  setAuditLogs,
  setPunchItems,
  setProjectDocuments,
}) {
  useEffect(() => {
    if (!isAuthenticated || authInitializing) return;
    const socket = getSocket();
    if (!socket) return;

    // Project-scoped broadcasts (pins, photos, comments) go to the project's room.
    const joinActiveProject = () => {
      if (activeProject?.id) socket.emit('join:project', activeProject.id);
    };
    joinActiveProject();
    socket.on('connect', joinActiveProject);

    const handleAuditLogSocket = (newLog) => {
      setAuditLogs(prev => {
        if (prev.some(l => l.id === newLog.id)) return prev;
        return [newLog, ...prev];
      });
    };

    const handleProjectCreated = (data) => {
      addAuditLog({
        category: 'Projects',
        action: 'New Project Added',
        details: `Project "${data?.name || 'New Project'}" was registered`,
        target: data?.code || data?.id || 'Project',
        actor: data?.created_by || 'Admin',
        skipServer: true
      });
    };

    const handleSheetsSocket = (data) => {
      const sName = data?.sheets?.[0]?.name || data?.sheet?.name || 'New Drawing Sheet';
      addAuditLog({
        category: 'Blueprints',
        action: 'Blueprint Uploaded',
        details: `Drawing set "${sName}" uploaded to server`,
        target: sName,
        actor: 'CAD Engineer',
        skipServer: true
      });
    };

    const handlePinCreated = (data) => {
      if (data?.id && (!data?.project_id || !activeProject?.id || data.project_id === activeProject.id)) {
        const norm = normalizePin(data);
        setPunchItems(prev => {
          if (prev.some(p => p.id === norm.id)) {
            return prev.map(p => (p.id === norm.id ? normalizePin({ ...p, ...norm }) : p));
          }
          return [norm, ...prev];
        });
      }
      const normData = data ? normalizePin(data) : data;
      addAuditLog({
        category: 'Assignments',
        action: 'Punch Assigned',
        details: `Punch item "${normData?.title || normData?.id}" assigned to ${normData?.assignee || normData?.trade || 'contractor'}`,
        target: normData?.item_number || normData?.id || 'Punch',
        actor: normData?.created_by_name || 'Inspector',
        skipServer: true
      });
    };

    const handlePinUpdated = (data) => {
      if (data?.id && (!data?.project_id || !activeProject?.id || data.project_id === activeProject.id)) {
        const norm = normalizePin(data);
        setPunchItems(prev => prev.map(p => (p.id === norm.id ? normalizePin({ ...p, ...norm }) : p)));
      }
      addAuditLog({
        category: 'Status',
        action: 'Status Transition',
        details: `Punch item ${data?.id || ''} status moved to "${data?.status || 'Updated'}"`,
        target: data?.item_number || data?.id || 'Punch',
        actor: 'Field User',
        skipServer: true
      });
    };

    const handleDocumentCreated = (doc) => {
      if (doc?.id && (!doc.project_id || !activeProject?.id || doc.project_id === activeProject.id)) {
        setProjectDocuments(prev => (prev.some(d => d.id === doc.id) ? prev : [doc, ...prev]));
      }
    };

    const handleDocumentDeleted = (payload) => {
      if (payload?.id) {
        setProjectDocuments(prev => prev.filter(d => d.id !== payload.id));
      }
    };

    const handlePhotoAdded = (payload) => {
      const pinId = payload?.pinId;
      const photo = payload?.photo;
      if (!pinId || !photo) return;
      if (payload?.projectId && activeProject?.id && payload.projectId !== activeProject.id) return;
      setPunchItems(prev => prev.map(p => {
        if (p.id !== pinId) return p;
        const existing = Array.isArray(p.photos) ? p.photos : [];
        if (photo.id && existing.some(ph => typeof ph === 'object' && ph.id === photo.id)) return p;
        return { ...p, photos: [...existing, photo] };
      }));
    };

    const handleCommentAdded = (payload) => {
      const pinId = payload?.pinId;
      const rawComment = payload?.comment;
      if (!pinId || !rawComment) return;
      if (payload?.projectId && activeProject?.id && payload.projectId !== activeProject.id) return;
      const normComment = normalizePinComment(rawComment);
      setPunchItems(prev => prev.map(p => {
        if (p.id !== pinId) return p;
        const existing = Array.isArray(p.comments) ? p.comments : [];
        if (normComment.id && existing.some(c => c.id === normComment.id)) return p;
        return { ...p, comments: [...existing, normComment] };
      }));
    };

    const handleRbacUpdated = (payload) => {
      if (Array.isArray(payload?.permissions)) {
        hydrateRolePermissions(payload.permissions);
      }
    };

    socket.on('audit:log', handleAuditLogSocket);
    socket.on('project:created', handleProjectCreated);
    socket.on('sheets:uploaded', handleSheetsSocket);
    socket.on('sheet:version_uploaded', handleSheetsSocket);
    socket.on('pin:created', handlePinCreated);
    socket.on('task:created', handlePinCreated);
    socket.on('pin:updated', handlePinUpdated);
    socket.on('task:status', handlePinUpdated);
    socket.on('document:created', handleDocumentCreated);
    socket.on('document:deleted', handleDocumentDeleted);
    socket.on('photo:added', handlePhotoAdded);
    socket.on('comment:added', handleCommentAdded);
    socket.on('rbac:updated', handleRbacUpdated);

    return () => {
      socket.off('audit:log', handleAuditLogSocket);
      socket.off('project:created', handleProjectCreated);
      socket.off('sheets:uploaded', handleSheetsSocket);
      socket.off('sheet:version_uploaded', handleSheetsSocket);
      socket.off('pin:created', handlePinCreated);
      socket.off('task:created', handlePinCreated);
      socket.off('pin:updated', handlePinUpdated);
      socket.off('task:status', handlePinUpdated);
      socket.off('document:created', handleDocumentCreated);
      socket.off('document:deleted', handleDocumentDeleted);
      socket.off('photo:added', handlePhotoAdded);
      socket.off('comment:added', handleCommentAdded);
      socket.off('rbac:updated', handleRbacUpdated);
      socket.off('connect', joinActiveProject);
      if (activeProject?.id) socket.emit('leave:project', activeProject.id);
    };
  }, [addAuditLog, activeProject?.id, isAuthenticated, authInitializing]);
}
