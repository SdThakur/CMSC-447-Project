import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import SettingsPage from '../components/SettingsPage';

import { api } from '../services/api';
import { expectNoSeriousA11yIssues } from '../test/axe';

// Mock api
vi.mock('../services/api', () => ({
  api: {
    updateProfile: vi.fn().mockResolvedValue({
      user: { id: 'usr-admin-1', name: 'Satya Thakur', avatar_url: 'https://example.com/new-avatar.jpg' }
    }),
    getOfflineSyncPrefs: vi.fn().mockReturnValue({ autoSyncCellular: false, backgroundSync: true }),
    saveOfflineSyncPrefs: vi.fn(),
    getOfflineCacheStats: vi.fn().mockResolvedValue({ sheetsCount: 3, pinsCount: 5, queuedCount: 2 }),
    purgeOfflineCache: vi.fn().mockResolvedValue({ sheetsCount: 0, pinsCount: 0, queuedCount: 2 }),
    processSyncQueue: vi.fn().mockResolvedValue({ synced: 2 }),
    getRolePermissions: vi.fn().mockResolvedValue(null),
    saveRolePermissions: vi.fn().mockImplementation(async (perms) => ({ permissions: perms })),
    resetRolePermissions: vi.fn().mockResolvedValue(null),
    updateProject: vi.fn().mockImplementation(async (id, p) => ({ id, ...p })),
  },
}));

describe('SettingsPage', () => {
  let onUpdateUser;
  let onSaveProject;
  const admin = {
    id: 'usr-admin-1',
    name: 'Satya Thakur',
    email: 'admin@example.test',
    role: 'admin',
    company: 'UMBC Facility Operations',
    avatar: 'https://ui-avatars.com/api/?name=Satya+Thakur',
    phone: '+1 (410) 455-1000',
  };
  const project = { id: 'proj-1', name: 'UMBC Campus', code: 'UMBC-2026', address: '1000 Hilltop Cir', client_name: 'UMBC' };

  const renderPage = (props = {}) => render(
    <SettingsPage currentUser={admin} onUpdateUser={onUpdateUser} onSaveProject={onSaveProject} project={project} {...props} />
  );
  const openSection = (name) => fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }));

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    onUpdateUser = vi.fn();
    onSaveProject = vi.fn();
  });

  it('groups settings as Profile, Project, Notifications, Offline and Permissions, with no stock avatars or badges', () => {
    renderPage();
    const nav = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(Array.from(nav.querySelectorAll('button')).map((b) => b.textContent.replace(/\d+$/, ''))).toEqual(
      ['Profile', 'Project', 'Notifications', 'Offline', 'Permissions']
    );
    expect(screen.queryByText(/SOC 2/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Superintendent/i })).not.toBeInTheDocument();
  });

  it('shows initials instead of a generated placeholder image and saves the profile', async () => {
    renderPage();
    expect(screen.getByRole('img', { name: 'Satya Thakur' })).toHaveTextContent('ST');
    expect(document.querySelector('img[src*="ui-avatars"]')).toBeNull();

    fireEvent.change(screen.getByLabelText(/Full name/), { target: { value: 'Satya T.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledWith({ name: 'Satya T.', phone: '+1 (410) 455-1000', avatar_url: null }));
    expect(onUpdateUser).toHaveBeenCalledWith(expect.objectContaining({ name: 'Satya T.' }));
    expect(await screen.findByText('Profile saved.')).toBeInTheDocument();
  });

  it('shows an error and does not update the user when saving the profile fails', async () => {
    api.updateProfile.mockRejectedValueOnce(new Error('Network down'));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Network down')).toBeInTheDocument();
    expect(onUpdateUser).not.toHaveBeenCalled();
  });

  it('edits and saves the real project', async () => {
    renderPage();
    openSection('Project');
    const name = screen.getByLabelText(/Project name/);
    expect(name).toHaveValue('UMBC Campus');
    fireEvent.change(name, { target: { value: 'UMBC North' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save project' }));
    await waitFor(() => expect(api.updateProject).toHaveBeenCalledWith('proj-1', expect.objectContaining({ name: 'UMBC North', code: 'UMBC-2026' })));
    expect(onSaveProject).toHaveBeenCalledWith(expect.objectContaining({ name: 'UMBC North' }));
  });

  it('makes the project read-only for roles that cannot change it', () => {
    renderPage({ currentUser: { ...admin, role: 'sub_contractor' } });
    openSection('Project');
    expect(screen.getByText('View only')).toBeInTheDocument();
    expect(screen.getByLabelText(/Project name/)).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save project' })).not.toBeInTheDocument();
  });

  it('keeps notification choices on this device and says delivery is not set up', () => {
    renderPage();
    openSection('Notifications');
    expect(screen.getByText(/delivery isn’t set up yet/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: /Morning summary/ }));
    expect(JSON.parse(localStorage.getItem('punchlist_notification_prefs')).dailyDigest).toBe(true);
  });

  it('shows the real sync state and queue, and asks before clearing saved sheets', async () => {
    renderPage();
    openSection('Offline');
    expect(await screen.findByText('2 changes waiting to sync')).toBeInTheDocument();
    expect(screen.getByText('Sheets saved').nextSibling).toHaveTextContent('3');

    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(api.processSyncQueue).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Clear saved sheets' }));
    expect(api.purgeOfflineCache).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(api.purgeOfflineCache).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText('Sheets saved').nextSibling).toHaveTextContent('0'));
  });

  it('lets admins edit and save role permissions', async () => {
    renderPage();
    openSection('Permissions');
    expect(screen.getByText('View Blueprints')).toBeInTheDocument();
    expect(screen.getByText('Admin Settings')).toBeInTheDocument();

    const adminLock = screen.getByLabelText('Admin Settings for Facility Administrator');
    expect(adminLock).toBeDisabled();
    expect(adminLock).toBeChecked();

    const exportForInspector = screen.getByLabelText('Export PDF & CSV for Field Inspector');
    expect(exportForInspector).not.toBeChecked();
    fireEvent.click(exportForInspector);
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save permissions' }));
    await waitFor(() => expect(api.saveRolePermissions).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: /Reset to defaults/ }));
    await waitFor(() => expect(api.resetRolePermissions).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText('Export PDF & CSV for Field Inspector')).not.toBeChecked();
  });

  it('hides permissions from non-admins', () => {
    renderPage({ currentUser: { ...admin, role: 'sub_contractor' } });
    expect(screen.queryByRole('button', { name: /^Permissions/ })).not.toBeInTheDocument();
  });
  it('has no serious accessibility issues', async () => {
    const { container } = renderPage();
    await expectNoSeriousA11yIssues(container);
  });
});
