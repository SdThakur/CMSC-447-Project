import { useRef, useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import { usePunchActions } from '../app/usePunchActions';

const mockUpdateStatus = vi.fn();
vi.mock('../services/api', () => ({
  api: {
    updatePinStatus: (...args) => mockUpdateStatus(...args),
    assignPin: vi.fn(),
  },
}));

const initial = [
  { id: 'p1', item_number: 101, title: 'Door closer', status: 'Open' },
  { id: 'p2', item_number: 102, title: 'Outlet cover', status: 'In Progress' },
];

/** The hook plus the list it updates, the way App wires it. */
function setup() {
  const showAppToast = vi.fn();
  const addAuditLog = vi.fn();
  const view = renderHook(() => {
    const [punchItems, setPunchItems] = useState(initial);
    const punchItemsRef = useRef(punchItems);
    punchItemsRef.current = punchItems;
    const actions = usePunchActions({
      currentUser: { name: 'Sam Field', role: 'admin', company: 'Facilities' },
      activeProject: { id: 'proj-1' },
      activeSheet: null,
      punchItemsRef,
      setPunchItems,
      setSheets: vi.fn(),
      setSelectedPinId: vi.fn(),
      setPendingPunchDraft: vi.fn(),
      addAuditLog,
      showAppToast,
      canDropPins: true,
      onOpenPunch: vi.fn(),
    });
    return { punchItems, ...actions };
  });
  const status = (id) => view.result.current.punchItems.find((p) => p.id === id).status;
  return { view, status, showAppToast, addAuditLog };
}

describe('usePunchActions', () => {
  beforeEach(() => {
    mockUpdateStatus.mockReset();
  });

  it('resolving offers Undo, and Undo restores the previous status', async () => {
    mockUpdateStatus.mockImplementation((id, s) => Promise.resolve({ id, status: s }));
    const { view, status, showAppToast, addAuditLog } = setup();

    act(() => view.result.current.handleUpdatePunchStatus('p1', 'Resolved'));
    expect(status('p1')).toBe('Resolved'); // shown at once
    await waitFor(() => expect(showAppToast).toHaveBeenCalled());
    const [message, type, action] = showAppToast.mock.calls[0];
    expect(message).toBe('Punch item #101 marked resolved.');
    expect(type).toBe('success');
    expect(action.label).toBe('Undo');
    expect(addAuditLog).toHaveBeenCalledWith(expect.objectContaining({ pinId: 'p1', projectId: 'proj-1' }));

    act(() => action.onClick());
    await waitFor(() => expect(showAppToast).toHaveBeenCalledTimes(2));
    expect(mockUpdateStatus).toHaveBeenLastCalledWith('p1', 'Open');
    expect(showAppToast.mock.calls[1][0]).toBe('Undone. Punch item #101 is open again.');
    expect(status('p1')).toBe('Open');
  });

  it('rolls back and says why when the server refuses', async () => {
    mockUpdateStatus.mockRejectedValue(new Error('Only the general contractor can close this item.'));
    const { view, status, showAppToast } = setup();

    act(() => view.result.current.handleUpdatePunchStatus('p1', 'Resolved'));
    await waitFor(() => expect(showAppToast).toHaveBeenCalled());
    expect(showAppToast).toHaveBeenCalledWith('Only the general contractor can close this item.', 'error');
    expect(status('p1')).toBe('Open');
  });

  it('hides network jargon behind a plain message', async () => {
    mockUpdateStatus.mockRejectedValue(new TypeError('Failed to fetch'));
    const { view, showAppToast } = setup();
    act(() => view.result.current.handleUpdatePunchStatus('p2', 'Resolved'));
    await waitFor(() => expect(showAppToast).toHaveBeenCalled());
    expect(showAppToast.mock.calls[0][0]).toBe('Couldn’t change the status. Check your connection and try again.');
  });

  it('bulk change reports a partial failure and keeps the failed item as it was', async () => {
    mockUpdateStatus.mockImplementation((id, s) => (id === 'p2'
      ? Promise.reject(new Error('Not allowed for this item.'))
      : Promise.resolve({ id, status: s })));
    const { view, status, showAppToast } = setup();

    let result;
    await act(async () => { result = await view.result.current.handleBulkUpdateStatus(['p1', 'p2'], 'Resolved'); });
    expect(result).toEqual({ done: 1, failed: 1 });
    expect(status('p1')).toBe('Resolved');
    expect(status('p2')).toBe('In Progress');
    expect(showAppToast).toHaveBeenCalledWith('1 of 2 changed. 1 item couldn’t be changed: Not allowed for this item.', 'error');
  });

  it('bulk change skips items already in that status', async () => {
    const { view, showAppToast } = setup();
    await act(async () => { await view.result.current.handleBulkUpdateStatus(['p1'], 'Open'); });
    expect(mockUpdateStatus).not.toHaveBeenCalled();
    expect(showAppToast).toHaveBeenCalledWith('Already open.');
  });
});
