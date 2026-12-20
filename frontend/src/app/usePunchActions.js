import { useCallback } from 'react';
import { api } from '../services/api';
import { normalizePin, normalizePinComment, normalizePinHistoryEntry } from '../utils/pinNormalize';
import { buildCompressedPhotoFormData } from '../utils/imageCompressor';

/**
 * Everything people do to punch items: change status (with Undo after
 * resolving), assign, comment, add photos, create, and the dashboard's bulk
 * actions. Each change shows at once, is confirmed or rolled back when the
 * server answers, and is written to the activity log.
 */
export function usePunchActions({
  currentUser,
  activeProject,
  activeSheet,
  punchItemsRef,
  setPunchItems,
  setSheets,
  setSelectedPinId,
  setPendingPunchDraft,
  addAuditLog,
  showAppToast,
  canDropPins,
  onOpenPunch,
}) {
  // Punch actions
  const handleUpdatePunchStatus = (punchId, newStatus, { offerUndo = true } = {}) => {
    // Read the item before the optimistic update: a state updater can run later
    const affectedPunch = punchItemsRef.current.find(p => p.id === punchId) || null;
    const previousStatus = affectedPunch?.status ?? null;

    // Optimistic update
    setPunchItems(prev => prev.map(p => {
      if (p.id !== punchId) return p;
      return {
        ...p,
        status: newStatus,
        history: [
          ...(p.history || []),
          { action: `Status changed to ${newStatus}`, by: currentUser?.name || 'Field Inspector', time: 'Just now' }
        ]
      };
    }));

    api.updatePinStatus(punchId, newStatus).then(updated => {
      // Reconcile with the actual persisted data returned by the server
      if (updated && updated.id) {
        setPunchItems(prev => prev.map(p => p.id === punchId ? normalizePin({ ...p, ...updated }) : p));
      }
      // Resolving is the change people most often make by mistake on a tablet:
      // offer a one-tap way back once the server has accepted it
      const resolved = String(newStatus).toLowerCase() === 'resolved';
      const number = affectedPunch?.item_number;
      if (offerUndo && resolved && previousStatus && previousStatus !== newStatus) {
        showAppToast(number != null ? `Punch item #${number} marked resolved.` : 'Punch item marked resolved.', 'success', {
          label: 'Undo',
          onClick: () => handleUpdatePunchStatus(punchId, previousStatus, { offerUndo: false }),
        });
      } else if (!offerUndo) {
        // This call is the Undo: name the status the item is back to
        showAppToast(`Undone. ${number != null ? `Punch item #${number}` : 'The punch item'} is ${String(newStatus).replace(/_/g, ' ').toLowerCase()} again.`);
      }
    }).catch(err => {
      console.warn('Could not update punch status in DB — rolling back:', err);
      // Roll back the optimistic update so the UI stays consistent with DB
      setPunchItems(prev => prev.map(p =>
        p.id === punchId ? { ...p, status: previousStatus ?? p.status } : p
      ));
      showAppToast(err?.message && !/fetch|network/i.test(err.message)
        ? err.message
        : 'Couldn’t change the status. Check your connection and try again.', 'error');
    });

    addAuditLog({
      category: 'Status',
      action: 'Status Transition',
      details: `Punch item "${affectedPunch?.title || punchId}" status moved to "${newStatus}"`,
      target: affectedPunch?.item_number || punchId,
      actor: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'Inspector',
      company: currentUser?.company || 'Apex Construction GC',
      projectId: activeProject?.id,
      pinId: punchId
    });
  };

  const handleApprovePunch = (punchId) => {
    handleUpdatePunchStatus(punchId, 'Resolved');
  };

  const handleHydratePinDetails = useCallback(async (pinId) => {
    if (!pinId) return;
    try {
      const fullPin = await api.getPin(pinId);
      if (!fullPin || !fullPin.id) return;
      setPunchItems(prev =>
        prev.map(p => (p.id === pinId ? normalizePin({ ...p, ...fullPin }) : p))
      );
    } catch (err) {
      console.warn('Could not refresh punch details:', err);
    }
  }, []);

  const handleAddComment = async (punchId, commentText) => {
    const tempId = `temp-cmt-${Date.now()}`;
    const optimisticComment = normalizePinComment({
      id: tempId,
      author: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'inspector',
      text: commentText,
      time: 'Just now'
    });

    setPunchItems(prev => prev.map(p => {
      if (p.id !== punchId) return p;
      return {
        ...p,
        comments: [...(Array.isArray(p.comments) ? p.comments : []), optimisticComment]
      };
    }));

    try {
      const saved = await api.addComment(punchId, { body: commentText });
      const normSaved = normalizePinComment(saved || {});
      const normHist = normalizePinHistoryEntry({
        action: 'COMMENT_ADDED',
        by: currentUser?.name || 'Field Inspector',
        details: commentText.slice(0, 60),
        time: 'Just now',
      });
      setPunchItems(prev => prev.map(p => {
        if (p.id !== punchId) return p;
        const currentComments = Array.isArray(p.comments) ? p.comments : [];
        const withoutTemp = currentComments.filter(c => c.id !== tempId);
        const alreadySaved = normSaved.id && withoutTemp.some(c => c.id === normSaved.id);
        const nextComments = alreadySaved ? withoutTemp : [...withoutTemp, normSaved];
        const nextHistory = [normHist, ...(Array.isArray(p.history) ? p.history : [])];
        return { ...p, comments: nextComments, history: nextHistory };
      }));

      addAuditLog({
        category: 'Assignments',
        action: 'Observation Note',
        details: `Comment added to punch item "${punchId}"`,
        target: punchId,
        actor: currentUser?.name || 'Field Inspector',
        role: currentUser?.role || 'Operations',
        projectId: activeProject?.id,
        pinId: punchId
      });
      return normSaved;
    } catch (err) {
      // Roll back optimistic comment on failure so UI reflects persisted DB state
      setPunchItems(prev => prev.map(p => {
        if (p.id !== punchId) return p;
        return {
          ...p,
          comments: (Array.isArray(p.comments) ? p.comments : []).filter(c => c.id !== tempId)
        };
      }));
      throw err;
    }
  };

  const handleUploadPinPhoto = async (pinId, file, { type = 'progress', caption = '' } = {}) => {
    if (!pinId || !file) return null;
    const resolvedCaption =
      caption || `${type === 'progress' ? 'Progress' : type === 'resolved' ? 'Completion' : 'Inspection'} photo`;
    const formData = await buildCompressedPhotoFormData(file, {
      type,
      caption: resolvedCaption,
    });

    const uploaded = await api.uploadPhoto(pinId, formData);
    const normHist = normalizePinHistoryEntry({
      action: 'PHOTO_UPLOADED',
      by: currentUser?.name || 'Field Inspector',
      details: caption || `Photo attached: ${type}`,
      time: 'Just now',
    });
    setPunchItems((prev) =>
      prev.map((p) => {
        if (p.id !== pinId) return p;
        const existing = Array.isArray(p.photos) ? p.photos : [];
        const nextPhotos = uploaded?.id && existing.some((ph) => typeof ph === 'object' && ph.id === uploaded.id)
          ? existing
          : [...existing, uploaded];
        const nextHistory = [normHist, ...(Array.isArray(p.history) ? p.history : [])];
        return { ...p, photos: nextPhotos, history: nextHistory };
      })
    );

    addAuditLog({
      category: 'Photos',
      action: 'Progress Photo Uploaded',
      details: caption || `Attached ${type} photo to punch item`,
      target: pinId,
      actor: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'Operations',
      projectId: activeProject?.id,
      pinId
    });
    return uploaded;
  };

  const handleAssignPunch = useCallback(async (punchId, payload) => {
    const updated = await api.assignPin(punchId, payload);
    const norm = normalizePin(updated);
    setPunchItems(prev =>
      prev.map(p => (p.id === punchId ? normalizePin({ ...p, ...norm }) : p))
    );
    addAuditLog({
      category: 'Assignments',
      action: 'Punch Reassigned',
      details: `Punch item "${norm.title || punchId}" assigned to ${norm.assignee || 'contractor'}`,
      target: norm.item_number || punchId,
      actor: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'Inspector',
      company: currentUser?.company || 'Apex Construction GC',
      projectId: activeProject?.id,
      pinId: punchId
    });
    return norm;
  }, [addAuditLog, currentUser, activeProject?.id]);

  // ── Bulk actions from the dashboard selection ─────────────────────────
  // Every item is sent separately (the server checks each against the user's
  // role); one toast reports the outcome, with Undo for status changes.
  const itemCount = (n) => `${n} ${n === 1 ? 'item' : 'items'}`;
  const firstReason = (failed) => {
    const msg = failed[0]?.reason?.message || '';
    return msg && !/fetch|network/i.test(msg) ? msg : 'Check your connection and try again.';
  };

  const handleBulkUpdateStatus = useCallback(async (ids, newStatus, { restore = null } = {}) => {
    const before = new Map(punchItemsRef.current.filter(p => ids.includes(p.id)).map(p => [p.id, p.status]));
    const targetFor = (id) => (restore ? restore.get(id) : newStatus);
    const order = [...before.keys()].filter(id => targetFor(id) && targetFor(id) !== before.get(id));
    if (order.length === 0) {
      showAppToast(restore ? 'Nothing to undo.' : `Already ${String(newStatus).toLowerCase()}.`);
      return { done: 0, failed: 0 };
    }

    setPunchItems(prev => prev.map(p => (order.includes(p.id) ? { ...p, status: targetFor(p.id) } : p)));
    const results = await Promise.allSettled(order.map(id => api.updatePinStatus(id, targetFor(id))));
    const done = [];
    const failed = [];
    results.forEach((res, i) => {
      if (res.status === 'fulfilled') done.push({ id: order[i], updated: res.value });
      else failed.push({ id: order[i], reason: res.reason });
    });
    setPunchItems(prev => prev.map(p => {
      const ok = done.find(d => d.id === p.id);
      if (ok?.updated?.id) return normalizePin({ ...p, ...ok.updated });
      if (failed.some(f => f.id === p.id)) return { ...p, status: before.get(p.id) };
      return p;
    }));

    if (done.length > 0) {
      addAuditLog({
        category: 'Status',
        action: 'Bulk Status Change',
        details: restore
          ? `Undid a status change on ${itemCount(done.length)}`
          : `${itemCount(done.length)} moved to "${newStatus}"`,
        target: itemCount(done.length),
        actor: currentUser?.name || 'Field Inspector',
        role: currentUser?.role || 'Inspector',
        company: currentUser?.company || '',
        projectId: activeProject?.id,
        skipServer: true,
      });
    }

    if (failed.length > 0) {
      showAppToast(
        `${done.length > 0 ? `${done.length} of ${order.length} changed. ` : ''}${itemCount(failed.length)} couldn’t be changed: ${firstReason(failed)}`,
        'error'
      );
    } else if (restore) {
      showAppToast(`Undone. ${itemCount(done.length)} back to their previous status.`);
    } else {
      const doneIds = new Map(done.map(d => [d.id, before.get(d.id)]));
      showAppToast(`${itemCount(done.length)} marked ${String(newStatus).toLowerCase()}.`, 'success', {
        label: 'Undo',
        onClick: () => handleBulkUpdateStatus([...doneIds.keys()], null, { restore: doneIds }),
      });
    }
    return { done: done.length, failed: failed.length };
  }, [showAppToast, addAuditLog, currentUser, activeProject?.id]);

  const handleBulkAssign = useCallback(async (ids, payload, label) => {
    const results = await Promise.allSettled(ids.map(id => api.assignPin(id, payload)));
    const done = [];
    const failed = [];
    results.forEach((res, i) => {
      if (res.status === 'fulfilled') done.push({ id: ids[i], updated: res.value });
      else failed.push({ id: ids[i], reason: res.reason });
    });
    setPunchItems(prev => prev.map(p => {
      const ok = done.find(d => d.id === p.id);
      return ok?.updated ? normalizePin({ ...p, ...normalizePin(ok.updated) }) : p;
    }));
    if (done.length > 0) {
      addAuditLog({
        category: 'Assignments',
        action: 'Bulk Reassign',
        details: `${itemCount(done.length)} assigned to ${label}`,
        target: itemCount(done.length),
        actor: currentUser?.name || 'Field Inspector',
        role: currentUser?.role || 'Inspector',
        company: currentUser?.company || '',
        projectId: activeProject?.id,
        skipServer: true,
      });
    }
    if (failed.length > 0) {
      showAppToast(
        `${done.length > 0 ? `${done.length} of ${ids.length} assigned. ` : ''}${itemCount(failed.length)} couldn’t be assigned: ${firstReason(failed)}`,
        'error'
      );
    } else {
      showAppToast(`${itemCount(done.length)} assigned to ${label}.`);
    }
    return { done: done.length, failed: failed.length };
  }, [showAppToast, addAuditLog, currentUser, activeProject?.id]);

  const handleAddNewPunch = async (newPunch) => {
    if (!canDropPins) return;
    const projectId = activeProject?.id || 'proj-1';
    const targetSheetId = newPunch.sheetId || activeSheet?.id;

    // createPin uploads photoFile (compressed) once the pin exists
    const { photoFile, ...pinFields } = newPunch;
    const persistedPin = await api.createPin({
      ...newPunch,
      project_id: projectId,
      sheet_id: targetSheetId,
      grid_location: newPunch.gridLocation || newPunch.grid_location || null,
    });

    const savedPin = normalizePin({
      ...pinFields,
      ...persistedPin,
      sheetId: persistedPin?.sheet_id || targetSheetId,
      gridLocation: persistedPin?.grid_location || newPunch.gridLocation,
      is_offline_pending: false,
    });

    setPendingPunchDraft(null);
    const photoMissing = Boolean(photoFile) && !(Array.isArray(persistedPin?.photos) && persistedPin.photos.length > 0);
    if (persistedPin?.is_offline_pending) {
      showAppToast(photoMissing
        ? 'Saved on this device. It will sync when you’re back online; add the photo then.'
        : 'Saved on this device. It will sync when you’re back online.', 'info');
    } else if (photoMissing) {
      showAppToast('Punch item created, but its photo didn’t upload. Add it from the item.', 'error', {
        label: 'Open item',
        onClick: () => onOpenPunch(savedPin),
      });
    } else {
      const number = savedPin.item_number ?? persistedPin?.item_number;
      showAppToast(number != null ? `Punch item #${number} created.` : 'Punch item created.', 'success', {
        label: 'View on drawing',
        onClick: () => onOpenPunch(savedPin),
      });
    }
    setPunchItems(prev => [savedPin, ...prev.filter(p => p.id !== savedPin.id)]);
    setSelectedPinId(savedPin.id);
    setSheets(prev =>
      prev.map(s =>
        s.id === targetSheetId ? { ...s, pin_count: Number(s.pin_count || 0) + 1 } : s
      )
    );

    addAuditLog({
      category: 'Assignments',
      action: 'Punch Assigned',
      details: `Punch item "${savedPin.title || savedPin.id}" assigned to ${savedPin.assignee || savedPin.trade || 'sub-contractor'}`,
      target: savedPin.item_number || savedPin.id,
      actor: currentUser?.name || 'Field Inspector',
      role: currentUser?.role || 'Inspector',
      company: currentUser?.company || 'Apex Construction GC',
      projectId: activeProject?.id,
      pinId: savedPin.id
    });

    return savedPin;
  };

  return {
    handleUpdatePunchStatus,
    handleApprovePunch,
    handleHydratePinDetails,
    handleAddComment,
    handleUploadPinPhoto,
    handleAssignPunch,
    handleBulkUpdateStatus,
    handleBulkAssign,
    handleAddNewPunch,
  };
}
