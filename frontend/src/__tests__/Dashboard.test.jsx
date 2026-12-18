import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import Dashboard from '../components/Dashboard';
import { expectNoSeriousA11yIssues } from '../test/axe';

const mockExportProjectDeliverable = vi.fn().mockResolvedValue('UMBC-2026_item-102.pdf');

vi.mock('../services/api', () => ({
  api: {
    exportProjectDeliverable: (...args) => mockExportProjectDeliverable(...args),
  },
}));

describe('Dashboard Row Export', () => {
  const samplePunches = [
    {
      id: 'pin-102',
      item_number: 102,
      title: 'Testing',
      room: 'Gate 1',
      trade: 'HVAC & Plumbing',
      priority: 'High',
      status: 'Open',
      assigned_to_company: 'Mechanical Partners Inc',
      due_date: '—',
    },
  ];

  const baseProps = {
    project: { id: 'proj-1', name: 'UMBC Campus', code: 'UMBC-2026' },
    punchItems: samplePunches,
    onSelectPunch: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('hides row export controls when onExportProject is omitted', () => {
    render(<Dashboard {...baseProps} />);
    expect(screen.queryByRole('button', { name: /Export #102/i })).not.toBeInTheDocument();
  });

  it('opens PDF/CSV choice menu without triggering row selection and exports PDF or CSV', async () => {
    render(<Dashboard {...baseProps} onExportProject={vi.fn()} />);

    const exportBtn = screen.getByRole('button', { name: /Export #102/i });
    fireEvent.click(exportBtn);

    expect(baseProps.onSelectPunch).not.toHaveBeenCalled();
    expect(screen.getByRole('menu', { name: /Export #102 format/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: /Summary Report/i }));
    await waitFor(() => {
      expect(mockExportProjectDeliverable).toHaveBeenCalledWith({
        projectId: 'proj-1',
        projectCode: 'UMBC-2026',
        format: 'punch-report',
        pinId: 'pin-102',
        itemNumber: 102,
      });
    });

    fireEvent.click(screen.getByRole('button', { name: /Export #102/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Raw Data/i }));
    await waitFor(() => {
      expect(mockExportProjectDeliverable).toHaveBeenCalledWith({
        projectId: 'proj-1',
        projectCode: 'UMBC-2026',
        format: 'csv',
        pinId: 'pin-102',
        itemNumber: 102,
      });
    });
  });

  it('displays assigned company and person without showing false Unassigned labels', () => {
    const punches = [
      {
        id: 'pin-co-only',
        item_number: 101,
        title: 'Testing',
        room_location: 'Dont know',
        discipline: 'electrical',
        priority: 'High',
        status: 'Open',
        assigned_to_company: 'Metro Plumbing',
        due_date: '2026-12-15',
      },
      {
        id: 'pin-person-and-co',
        item_number: 102,
        title: 'Breaker Labeling',
        room_location: 'Rom 202',
        discipline: 'electrical',
        priority: 'High',
        status: 'Open',
        assigned_to_name: 'Marcus Vance',
        assigned_subcontractor_name: 'Mechanical Partners Inc (HVAC & Plumbing)',
        due_date: '2026-12-18',
      },
      {
        id: 'pin-truly-unassigned',
        item_number: 103,
        title: 'Unassigned Check',
        room_location: 'Corridor',
        discipline: 'architectural',
        priority: 'Low',
        status: 'Open',
        due_date: '2026-12-20',
      },
    ];

    render(<Dashboard project={baseProps.project} punchItems={punches} />);

    // Metro Plumbing (company-only pin) renders Metro Plumbing cleanly, never false Unassigned
    expect(screen.getByText('Metro Plumbing')).toBeInTheDocument();
    expect(screen.getByText('Marcus Vance')).toBeInTheDocument();
    expect(screen.getByText('Mechanical Partners Inc (HVAC & Plumbing)')).toBeInTheDocument();

    // Only the truly unassigned item (#103) shows Unassigned
    expect(screen.getAllByText('Unassigned')).toHaveLength(1);
    expect(screen.queryByText('Trade Partner')).not.toBeInTheDocument();

    // Filtering by person name or company name matches properly
    const filterInput = screen.getByPlaceholderText(/Filter by title, trade, assignee/i);
    fireEvent.change(filterInput, { target: { value: 'Metro Plumbing' } });
    expect(screen.getByText('Testing')).toBeInTheDocument();
    expect(screen.queryByText('Breaker Labeling')).not.toBeInTheDocument();
  });

  it('has no serious accessibility issues', async () => {
    const { container } = render(<Dashboard {...baseProps} />);
    await expectNoSeriousA11yIssues(container);
  });
});

describe('Dashboard status strip, needs you and activity', () => {
  const punches = [
    { id: 'p1', item_number: 1, title: 'Cracked tile', status: 'Open', priority: 'Critical', trade: 'AC' },
    { id: 'p2', item_number: 2, title: 'Loose outlet', status: 'in_progress', priority: 'High', trade: 'EL' },
    { id: 'p3', item_number: 3, title: 'Paint touch-up', status: 'submitted_for_contractor_review', priority: 'Low', trade: 'AC' },
    { id: 'p4', item_number: 4, title: 'Door closer', status: 'Resolved', priority: 'Medium', trade: 'AC' },
  ];

  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('filters the list from the strip and writes the filter to the URL', () => {
    render(<Dashboard project={{ id: 'x' }} punchItems={punches} />);
    const strip = screen.getByRole('group', { name: /Filter the list by status/i });
    const open = Array.from(strip.querySelectorAll('button')).find((b) => b.textContent.includes('Open'));
    fireEvent.click(open);
    expect(open).toHaveAttribute('aria-pressed', 'true');
    expect(window.location.search).toBe('?status=open');
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Cracked tile');
    expect(table).not.toHaveTextContent('Loose outlet');

    fireEvent.click(open);
    expect(window.location.search).toBe('');
    expect(screen.getByRole('table')).toHaveTextContent('Loose outlet');
  });

  it('reads the filter from the URL on load and offers critical items', () => {
    window.history.replaceState(null, '', '/?status=critical');
    render(<Dashboard project={{ id: 'x' }} punchItems={punches} />);
    expect(screen.getByRole('button', { name: /1 critical/i })).toHaveAttribute('aria-pressed', 'true');
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Cracked tile');
    expect(table).not.toHaveTextContent('Door closer');
  });

  it('shows items waiting for sign-off to approvers', () => {
    const onApprovePunch = vi.fn();
    render(<Dashboard project={{ id: 'x' }} punchItems={punches} onApprovePunch={onApprovePunch} />);
    expect(screen.getByRole('heading', { name: /Waiting for your sign-off/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Approve #3: Paint touch-up/i }));
    expect(onApprovePunch).toHaveBeenCalledWith('p3');
  });

  it('tells others what to do when nothing is assigned to them', () => {
    render(<Dashboard project={{ id: 'x' }} punchItems={punches} currentUser={{ id: 'u9', name: 'Nobody' }} onOpenBlueprint={vi.fn()} />);
    expect(screen.getByText('Nothing assigned to you')).toBeInTheDocument();
    expect(screen.getByText(/Open the blueprint to walk the floor/i)).toBeInTheDocument();
  });

  it('groups account events apart from field events, in sentence case', () => {
    const logs = [
      { id: 'a', category: 'Assignments', action: 'PIN_CREATED', actor: 'Sam', target: '#4', created_at: new Date().toISOString() },
      { id: 'b', category: 'Team', action: 'User Suspended', actor: 'Admin', created_at: new Date().toISOString() },
    ];
    render(<Dashboard project={{ id: 'x' }} punchItems={punches} auditLogs={logs} />);
    expect(screen.getByRole('heading', { name: 'Accounts' })).toBeInTheDocument();
    expect(screen.getByText('Pin created')).toBeInTheDocument();
    expect(screen.getByText('User suspended')).toBeInTheDocument();
    expect(screen.getAllByText('Just now').length).toBe(2);
  });
});
