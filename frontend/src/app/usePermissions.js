import { useState, useEffect, useMemo } from 'react';
import { hasCapability } from '../data/rbac';

/**
 * What the signed-in user may do. Recomputed when an admin saves the role
 * matrix in Settings (the punchlist:rbac-updated event). The demo may do nothing.
 */
export function usePermissions({ currentUser }) {
  const isDemoMode = Boolean(currentUser?.isDemo);
  const [rbacVersion, setRbacVersion] = useState(0);
  useEffect(() => {
    const onRbacUpdate = () => setRbacVersion((v) => v + 1);
    window.addEventListener('punchlist:rbac-updated', onRbacUpdate);
    return () => window.removeEventListener('punchlist:rbac-updated', onRbacUpdate);
  }, []);
  const canDropPins = useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'dropPins'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canEditDocs = useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'editDocs'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canManageBlueprints = useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'manageBlueprints'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canApprovePunches = useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'approvePunches'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canExportProject = useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'exportReports'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canUpdateWorkStatus = useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'updateWorkStatus'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );
  const canAssignPunches = useMemo(
    () => !isDemoMode && hasCapability(currentUser?.role, 'assignPunches'),
    [isDemoMode, currentUser?.role, rbacVersion]
  );

  return {
    isDemoMode,
    canDropPins,
    canEditDocs,
    canManageBlueprints,
    canApprovePunches,
    canExportProject,
    canUpdateWorkStatus,
    canAssignPunches,
  };
}
