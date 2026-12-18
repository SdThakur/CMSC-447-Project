import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import TeamPage from '../components/TeamPage';
import { api } from '../services/api';
import { expectNoSeriousA11yIssues } from '../test/axe';

vi.mock('../services/api', () => ({
  api: {
    getTeam: vi.fn(),
    getCompanies: vi.fn(),
    addTeamMember: vi.fn(),
    suspendTeamMember: vi.fn(),
    deleteTeamMember: vi.fn(),
  },
}));

describe('TeamPage Component — 6 Canonical Roles & Onboarding', () => {
  const adminUser = {
    id: 'u-admin',
    name: 'Admin User',
    email: 'admin@punchlistpro.demo',
    role: 'admin',
  };

  const sampleProjects = [
    { id: 'proj-1', name: 'UMBC Engineering', status: 'active' },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    api.getTeam.mockResolvedValue([
      { id: 'u1', name: 'Alice Admin', email: 'alice@test.com', role: 'admin', status: 'active' },
      { id: 'u2', name: 'Bob GC', email: 'bob@test.com', role: 'general_contractor', status: 'active' },
      { id: 'u3', name: 'Cara Arch', email: 'cara@test.com', role: 'architect', status: 'active' },
      { id: 'u4', name: 'Dan Inspector', email: 'dan@test.com', role: 'field_inspector', status: 'active' },
      { id: 'u5', name: 'Eve Sub', email: 'eve@test.com', role: 'sub_contractor', status: 'active', trade: 'EL' },
      { id: 'u6', name: 'Frank Owner', email: 'frank@test.com', role: 'owner', status: 'active' },
    ]);
    api.getCompanies.mockResolvedValue([]);
    api.addTeamMember.mockResolvedValue({
      user: {
        id: 'u7',
        name: 'Grace Architect',
        email: 'grace@design.com',
        role: 'architect',
        status: 'pending_invitation',
      },
      invitation_token: 'tok-arch-123',
    });
  });

  it('renders all 6 canonical role tabs and displays members from every role in the unified directory', async () => {
    render(<TeamPage currentUser={adminUser} projects={sampleProjects} />);

    expect(await screen.findByText('Alice Admin')).toBeInTheDocument();
    expect(screen.getByText('Bob GC')).toBeInTheDocument();
    expect(screen.getByText('Cara Arch')).toBeInTheDocument();
    expect(screen.getByText('Dan Inspector')).toBeInTheDocument();
    expect(screen.getByText('Eve Sub')).toBeInTheDocument();
    expect(screen.getByText('Frank Owner')).toBeInTheDocument();

    expect(document.getElementById('team-container-all')).toBeInTheDocument();
    expect(document.getElementById('team-container-admin')).toBeInTheDocument();
    expect(document.getElementById('team-container-general_contractor')).toBeInTheDocument();
    expect(document.getElementById('team-container-architect')).toBeInTheDocument();
    expect(document.getElementById('team-container-field_inspector')).toBeInTheDocument();
    expect(document.getElementById('team-container-sub_contractor')).toBeInTheDocument();
    expect(document.getElementById('team-container-owner')).toBeInTheDocument();

    // Filtering by Field Inspector isolates Dan Inspector
    fireEvent.click(document.getElementById('team-container-field_inspector'));
    expect(screen.getByText('Dan Inspector')).toBeInTheDocument();
    expect(screen.queryByText('Alice Admin')).not.toBeInTheDocument();
  });

  it('onboards a newly provisioned Architect using the existing invitation flow', async () => {
    render(<TeamPage currentUser={adminUser} projects={sampleProjects} />);

    const archTab = await waitFor(() => document.getElementById('team-container-architect'));
    fireEvent.click(archTab);

    fireEvent.click(screen.getByRole('button', { name: /Add architect \/ engineer/i }));

    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Grace Architect' } });
    fireEvent.change(screen.getByLabelText(/Work Email/i), { target: { value: 'grace@design.com' } });

    const roleSelect = screen.getByLabelText(/Role \/ Position Title/i);
    expect(roleSelect.value).toBe('architect');

    fireEvent.submit(roleSelect.closest('form'));

    await waitFor(() => {
      expect(api.addTeamMember).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Grace Architect',
          email: 'grace@design.com',
          role: 'architect',
          teamCategory: 'architect',
        })
      );
    });
  });

  it('renders tall user directories inside an uncompressed scrollable container', async () => {
    const manyUsers = Array.from({ length: 30 }, (_, idx) => ({
      id: `u-bulk-${idx + 1}`,
      name: `Field Member ${idx + 1}`,
      email: `member${idx + 1}@test.com`,
      role: 'sub_contractor',
      status: 'active',
    }));
    api.getTeam.mockResolvedValueOnce(manyUsers);

    const { container } = render(<TeamPage currentUser={adminUser} projects={sampleProjects} />);
    expect(await screen.findByText('Field Member 30')).toBeInTheDocument();

    const pageEl = container.querySelector('.page-container.team-page');
    const cardEl = container.querySelector('.team-directory-card');
    const scrollEl = container.querySelector('.team-directory-scroll');
    expect(pageEl).toBeInTheDocument();
    expect(cardEl).toBeInTheDocument();
    expect(scrollEl).toBeInTheDocument();
    expect(container.querySelectorAll('tbody tr')).toHaveLength(30);
  });

  it('asks before suspending, and suspends only after confirming', async () => {
    api.suspendTeamMember.mockResolvedValue({ id: 'u2', status: 'suspended' });
    render(<TeamPage currentUser={adminUser} projects={sampleProjects} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Suspend Bob GC' }));
    const dialog = screen.getByRole('dialog', { name: 'Suspend Bob GC?' });
    expect(api.suspendTeamMember).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.suspendTeamMember).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Suspend Bob GC' }));
    fireEvent.click(screen.getByRole('button', { name: 'Suspend account' }));
    await waitFor(() => expect(api.suspendTeamMember).toHaveBeenCalledWith('u2'));
    expect(dialog).not.toBeInTheDocument();
  });

  it('keeps a member in the list when removing them fails on the server', async () => {
    api.deleteTeamMember.mockRejectedValue(new Error('Server said no'));
    render(<TeamPage currentUser={adminUser} projects={sampleProjects} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Cara Arch' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove account' }));
    await waitFor(() => expect(api.deleteTeamMember).toHaveBeenCalledWith('u3'));
    expect(await screen.findByText('Server said no')).toBeInTheDocument();
    expect(screen.getByText('Cara Arch')).toBeInTheDocument();
  });

  it('has no serious accessibility issues', async () => {
    const { container } = render(<TeamPage currentUser={adminUser} projects={sampleProjects} />);
    await screen.findAllByText(/./);
    await expectNoSeriousA11yIssues(container);
  });
});
