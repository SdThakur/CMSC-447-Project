import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import Dashboard from '../components/Dashboard';
import { expectNoSeriousA11yIssues } from '../test/axe';

const mockExport = vi.fn().mockResolvedValue('file');
const mockTeam = vi.fn().mockResolvedValue([
  { id: 'u-alex', name: 'Alex Rivera', role: 'sub_contractor', company_id: 'c-1', company: 'Rivera Electric', status: 'active' },
]);

vi.mock('../services/api', () => ({
  api: {
    exportProjectDeliverable: (...args) => mockExport(...args),
    getTeam: (...args) => mockTeam(...args),
    getCompanies: vi.fn().mockResolvedValue([]),
  },
}));

const me = { id: 'u-me', name: 'Sam Field', company: 'Campus Facilities', role: 'admin' };
const items = [
  { id: 'p1', item_number: 101, title: 'Door closer', priority: 'High', status: 'Open', assigned_to: 'u-me' },
  { id: 'p2', item_number: 102, title: 'Outlet cover', priority: 'Low', status: 'Open', assigned_to_name: 'Alex Rivera' },
  { id: 'p3', item_number: 103, title: 'Ceiling tile', priority: 'Medium', status: 'In Progress', assigned_to_name: 'Sam Field' },
];

const baseProps = {
  project: { id: 'proj-1', name: 'UMBC Campus', code: 'UMBC-2026' },
  punchItems: items,
  onSelectPunch: vi.fn(),
  currentUser: me,
};

const rowTitles = () => screen.getAllByRole('row').slice(1).map((r) => r.textContent);

describe('Dashboard: Assigned to me', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/dashboard');
  });

  it('shows only my items, by id or by name, and keeps the choice in the URL', () => {
    render(<Dashboard {...baseProps} />);
    const toggle = screen.getByRole('button', { name: 'Assigned to me (2)' });
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(window.location.search).toContain('mine=1');
    expect(screen.getByRole('heading', { name: 'All items assigned to you' })).toBeInTheDocument();
    const rows = rowTitles();
    expect(rows).toHaveLength(2);
    expect(rows.join(' ')).toContain('Door closer');
    expect(rows.join(' ')).toContain('Ceiling tile');
    expect(rows.join(' ')).not.toContain('Outlet cover');

    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(rowTitles()).toHaveLength(3);
    expect(window.location.search).not.toContain('mine');
  });

  it('opens with the filter on when the URL says so', () => {
    window.history.replaceState(null, '', '/dashboard?mine=1');
    render(<Dashboard {...baseProps} />);
    expect(screen.getByRole('button', { name: 'Assigned to me (2)' })).toHaveAttribute('aria-pressed', 'true');
    expect(rowTitles()).toHaveLength(2);
  });

  it('is not offered in the demo', () => {
    render(<Dashboard {...baseProps} currentUser={{ ...me, isDemo: true }} />);
    expect(screen.queryByRole('button', { name: /Assigned to me/ })).not.toBeInTheDocument();
  });
});

describe('Dashboard: bulk actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(null, '', '/dashboard');
  });

  it('has no row checkboxes when the user can do nothing in bulk', () => {
    render(<Dashboard {...baseProps} />);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('changes the status of the selected items, and selecting does not open the item', async () => {
    const onBulkUpdateStatus = vi.fn().mockResolvedValue({ done: 2, failed: 0 });
    render(<Dashboard {...baseProps} onBulkUpdateStatus={onBulkUpdateStatus} />);

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #101' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #103' }));
    expect(baseProps.onSelectPunch).not.toHaveBeenCalled();

    const bar = screen.getByRole('region', { name: 'Actions for selected items' });
    expect(bar).toHaveTextContent('2 selected');
    const apply = within(bar).getByRole('button', { name: 'Apply' });
    expect(apply).toBeDisabled();
    fireEvent.change(within(bar).getByRole('combobox', { name: 'New status for the selected items' }), { target: { value: 'Resolved' } });
    fireEvent.click(apply);

    await waitFor(() => expect(onBulkUpdateStatus).toHaveBeenCalledWith(['p1', 'p3'], 'Resolved'));
  });

  it('select all picks every shown item; a filter drops hidden ones from the selection', () => {
    render(<Dashboard {...baseProps} onBulkUpdateStatus={vi.fn()} />);
    const all = screen.getByRole('checkbox', { name: 'Select all shown items' });
    fireEvent.click(all);
    expect(screen.getByRole('region', { name: 'Actions for selected items' })).toHaveTextContent('3 selected');

    fireEvent.click(screen.getByRole('button', { name: /Assigned to me/ }));
    expect(screen.getByRole('region', { name: 'Actions for selected items' })).toHaveTextContent('2 selected');

    fireEvent.click(screen.getByRole('button', { name: 'Clear selection' }));
    expect(screen.queryByRole('region', { name: 'Actions for selected items' })).not.toBeInTheDocument();
  });

  it('assigns the selected items to a person from the team', async () => {
    const onBulkAssign = vi.fn().mockResolvedValue({ done: 1, failed: 0 });
    render(<Dashboard {...baseProps} onBulkAssign={onBulkAssign} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #102' }));

    const select = screen.getByRole('combobox', { name: 'Assign the selected items to' });
    fireEvent.focus(select);
    await screen.findByRole('option', { name: 'Alex Rivera (Rivera Electric)' });
    fireEvent.change(select, { target: { value: 'usr:u-alex' } });
    fireEvent.click(screen.getByRole('button', { name: 'Assign' }));

    await waitFor(() => expect(onBulkAssign).toHaveBeenCalled());
    const [ids, payload, label] = onBulkAssign.mock.calls[0];
    expect(ids).toEqual(['p2']);
    expect(payload).toMatchObject({ user_id: 'u-alex', subcontractor_company_id: 'c-1', assigned_to_name: 'Alex Rivera' });
    expect(label).toBe('Alex Rivera');
  });

  it('exports only the selection', async () => {
    render(<Dashboard {...baseProps} onExportProject={vi.fn()} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #101' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #102' }));
    fireEvent.click(screen.getByRole('button', { name: 'PDF report' }));
    await waitFor(() => expect(mockExport).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'proj-1',
      format: 'punch-report',
      pinIds: ['p1', 'p2'],
    })));
  });

  it('shows the reason when a bulk action fails', async () => {
    const onBulkUpdateStatus = vi.fn().mockRejectedValue(new Error('Server unavailable'));
    render(<Dashboard {...baseProps} onBulkUpdateStatus={onBulkUpdateStatus} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #101' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'New status for the selected items' }), { target: { value: 'Open' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Server unavailable');
  });

  it('has no serious accessibility issues with a selection', async () => {
    const { container } = render(
      <Dashboard {...baseProps} onBulkUpdateStatus={vi.fn()} onBulkAssign={vi.fn()} onExportProject={vi.fn()} />
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select #101' }));
    await expectNoSeriousA11yIssues(container);
  });
});
