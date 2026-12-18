import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import AppShell from '../components/AppShell';
import { expectNoSeriousA11yIssues } from '../test/axe';

describe('AppShell Component', () => {
  const mockUser = {
    name: 'Jane Doe',
    email: 'jane@punchlistpro.demo',
    role: 'admin',
  };

  const defaultProps = {
    activeModule: 'dashboard',
    onNavigate: vi.fn(),
    selectedBuildingId: 'eng',
    selectedFloorId: 'Floor 1',
    onSelectUmbcBuilding: vi.fn(),
    onSelectUmbcFloor: vi.fn(),
    currentUser: mockUser,
    openPunchCount: 4,
    syncState: 'synced',
    onToggleSyncState: vi.fn(),
    onOpenQuickSearch: vi.fn(),
    onNewPunch: vi.fn(),
    onLogout: vi.fn(),
  };

  const rail = (container) => within(container.querySelector('.desktop-rail'));

  it('renders full-width topbar with search pill and collapsed icon rail by default', () => {
    const { container } = render(
      <AppShell {...defaultProps}>
        <div>Workspace Content</div>
      </AppShell>
    );

    expect(screen.getByText('Search pins and sheets')).toBeInTheDocument();
    expect(rail(container).getByLabelText('New punch item')).toBeInTheDocument();
    expect(rail(container).queryByText('New punch')).not.toBeInTheDocument();
    expect(screen.getByText('Workspace Content')).toBeInTheDocument();
  });

  it('expands the left rail when the topbar hamburger button is clicked', () => {
    const { container } = render(<AppShell {...defaultProps} />);

    const menuBtn = screen.getByLabelText('Expand main menu');
    fireEvent.click(menuBtn);

    expect(screen.getByLabelText('Collapse main menu')).toBeInTheDocument();
    expect(rail(container).getByText('New punch')).toBeInTheDocument();
    expect(screen.getByText('Workspace')).toBeInTheDocument();
    expect(screen.getByText('Manage')).toBeInTheDocument();
  });

  it('triggers onNewPunch and onOpenQuickSearch from shell controls', () => {
    const onNewPunch = vi.fn();
    const onOpenQuickSearch = vi.fn();
    const { container } = render(
      <AppShell
        {...defaultProps}
        onNewPunch={onNewPunch}
        onOpenQuickSearch={onOpenQuickSearch}
      />
    );

    fireEvent.click(rail(container).getByLabelText('New punch item'));
    expect(onNewPunch).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Search pins and sheets' }));
    expect(onOpenQuickSearch).toHaveBeenCalledTimes(1);
  });

  it('opens user account menu and triggers sign out', () => {
    const onLogout = vi.fn();
    render(<AppShell {...defaultProps} onLogout={onLogout} />);

    fireEvent.click(screen.getByRole('button', { name: 'Account menu for Jane Doe' }));
    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
    expect(screen.getByText('Facility Administrator')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: /Sign out/i }));
    expect(onLogout).toHaveBeenCalledTimes(1);
  });

  it('shows the small-screen New punch button on work pages, not on Settings', () => {
    const onNewPunch = vi.fn();
    const { container, rerender } = render(<AppShell {...defaultProps} onNewPunch={onNewPunch} />);
    const fab = container.querySelector('.mobile-new-punch');
    expect(fab).not.toBeNull();
    fireEvent.click(fab);
    expect(onNewPunch).toHaveBeenCalledTimes(1);

    rerender(<AppShell {...defaultProps} onNewPunch={onNewPunch} activeModule="settings" />);
    expect(container.querySelector('.mobile-new-punch')).toBeNull();
  });

  it('hides New Punch compose button when onNewPunch is omitted (sub_contractor / owner)', () => {
    render(<AppShell {...defaultProps} onNewPunch={undefined} />);
    expect(screen.queryByLabelText('New punch item')).not.toBeInTheDocument();
  });

  it('filters buildings, selects via Enter, and picks a floor in BuildingFloorSelector', () => {
    const onSelectUmbcBuilding = vi.fn();
    const onSelectUmbcFloor = vi.fn();
    render(
      <AppShell
        {...defaultProps}
        selectedBuildingId={null}
        selectedFloorId={null}
        onSelectUmbcBuilding={onSelectUmbcBuilding}
        onSelectUmbcFloor={onSelectUmbcFloor}
      />
    );

    fireEvent.click(screen.getByTitle('Select building'));
    const searchInput = screen.getByLabelText('Search buildings');
    fireEvent.change(searchInput, { target: { value: 'Academic IV' } });
    fireEvent.keyDown(searchInput, { key: 'Enter' });

    expect(onSelectUmbcBuilding).toHaveBeenCalledWith('academic-iv');

    fireEvent.click(screen.getByText('Ground Floor'));
    expect(onSelectUmbcFloor).toHaveBeenCalledWith('Ground Floor', 'academic-iv');
  });

  it('clears selected building and floor via the Clear action', () => {
    const onSelectUmbcBuilding = vi.fn();
    render(
      <AppShell
        {...defaultProps}
        selectedBuildingId="academic-iv"
        selectedFloorId="Ground Floor"
        onSelectUmbcBuilding={onSelectUmbcBuilding}
      />
    );

    fireEvent.click(screen.getByTitle('Select building'));
    fireEvent.click(screen.getByLabelText('Clear selected building and level'));
    expect(onSelectUmbcBuilding).toHaveBeenCalledWith(null);
  });

  it('clamps the desktop Building & Level Navigator left offset when anchored near the right viewport edge', () => {
    const origInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });

    render(<AppShell {...defaultProps} selectedBuildingId={null} selectedFloorId={null} />);
    const selector = document.querySelector('.selector');
    vi.spyOn(selector, 'getBoundingClientRect').mockReturnValue({
      left: 780,
      top: 12,
      right: 940,
      bottom: 50,
      width: 160,
      height: 38,
    });

    const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        return this.classList?.contains('sel-panel') ? 600 : 0;
      },
    });

    try {
      fireEvent.click(screen.getByTitle('Select building'));
      const panel = screen.getByRole('dialog', { name: 'Building and level navigator' });
      // 780 + 600 = 1380 > 1280 - 16 (1264), so panel shifts left by -116px
      expect(panel.style.left).toBe('-116px');
    } finally {
      if (origOffsetWidth) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', origOffsetWidth);
      } else {
        delete HTMLElement.prototype.offsetWidth;
      }
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: origInnerWidth });
    }
  });
  it('has no serious accessibility issues', async () => {
    const { container } = render(<AppShell {...defaultProps} />);
    await expectNoSeriousA11yIssues(container);
  });
});
