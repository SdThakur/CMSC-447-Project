import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import {
  Avatar, Button, Dialog, EmptyState, Field, FilterBar, IconButton, Input, StatusChip, TradeBadge, initialsOf,
} from '../ui';

describe('Button and IconButton', () => {
  it('renders a typed button with its variant and size', () => {
    render(<Button variant="primary" size="lg">Save</Button>);
    const btn = screen.getByRole('button', { name: 'Save' });
    expect(btn).toHaveAttribute('type', 'button');
    expect(btn.className).toContain('ui-btn--primary');
    expect(btn.className).toContain('ui-btn--lg');
  });

  it('renders a link when given href', () => {
    render(<Button href="mailto:a@b.test">Email</Button>);
    expect(screen.getByRole('link', { name: 'Email' })).toHaveAttribute('href', 'mailto:a@b.test');
  });

  it('gives icon buttons an accessible name from label', () => {
    render(<IconButton label="Suspend account" onClick={() => {}}><span>x</span></IconButton>);
    expect(screen.getByRole('button', { name: 'Suspend account' })).toHaveAttribute('title', 'Suspend account');
  });
});

describe('StatusChip', () => {
  it('shows words, not just color, for account statuses', () => {
    render(<StatusChip status="pending_approval" />);
    expect(screen.getByText('Pending approval').closest('.ui-chip').className).toContain('ui-chip--hold');
  });

  it('maps punch statuses case-insensitively', () => {
    render(<StatusChip kind="punch" status="In Review" />);
    expect(screen.getByText('In review').closest('.ui-chip').className).toContain('ui-chip--review');
  });

  it('defaults a missing account status to active', () => {
    render(<StatusChip />);
    expect(screen.getByText('Active')).toBeInTheDocument();
  });
});

describe('TradeBadge', () => {
  it('names the trade for screen readers', () => {
    render(<TradeBadge trade="el" />);
    expect(screen.getByLabelText('Electrical Systems')).toHaveTextContent('EL');
  });

  it('shows a dash for unknown trades', () => {
    render(<TradeBadge trade={null} />);
    expect(screen.getByLabelText('No trade')).toHaveTextContent('—');
  });
});

describe('Avatar', () => {
  it('falls back to initials without a photo', () => {
    render(<Avatar name="Jordan Lee Miller" />);
    expect(screen.getByRole('img', { name: 'Jordan Lee Miller' })).toHaveTextContent('JM');
  });

  it('computes initials', () => {
    expect(initialsOf('')).toBe('?');
    expect(initialsOf('cher')).toBe('C');
  });
});

describe('Field', () => {
  it('links the label, hint and error to the control', () => {
    render(
      <Field label="Work email" required hint="We send the invite here" error="Enter an email">
        <Input type="email" />
      </Field>,
    );
    const input = screen.getByLabelText(/Work email/);
    expect(input).toBeRequired();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.getAttribute('aria-describedby')).toMatch(/hint/);
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an email');
  });
});

describe('FilterBar', () => {
  function Harness({ variant }) {
    const [value, setValue] = useState('all');
    return (
      <FilterBar
        variant={variant}
        label="Filter"
        value={value}
        onChange={setValue}
        items={[{ key: 'all', label: 'All', count: 3 }, { key: 'gc', label: 'GC', count: 0 }]}
      />
    );
  }

  it('acts as tabs with aria-selected', () => {
    render(<Harness variant="tabs" />);
    fireEvent.click(screen.getByRole('tab', { name: /GC/ }));
    expect(screen.getByRole('tab', { name: /GC/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: /All/ })).toHaveAttribute('aria-selected', 'false');
  });

  it('acts as toggle pills with aria-pressed and hides zero counts', () => {
    render(<Harness variant="pills" />);
    const gc = screen.getByRole('button', { name: 'GC' });
    fireEvent.click(gc);
    expect(gc).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Dialog', () => {
  it('is labelled, focuses inside, and closes on Escape', () => {
    const onClose = vi.fn();
    render(
      <>
        <button type="button">Opener</button>
        <Dialog open onClose={onClose} title="Reject account" description="Recorded in the audit log">
          <Input aria-label="Reason" data-autofocus />
        </Dialog>
      </>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Reject account' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByLabelText('Reason')).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when closed', () => {
    render(<Dialog open={false} onClose={() => {}} title="Hidden">x</Dialog>);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('EmptyState', () => {
  it('shows a title and an action', () => {
    render(<EmptyState title="No members yet" action={<Button>Add member</Button>} />);
    expect(screen.getByText('No members yet')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add member' })).toBeInTheDocument();
  });
});

describe('Avatar placeholders', () => {
  it('draws initials locally instead of loading generated placeholder images', async () => {
    const { isPlaceholderAvatar, Avatar: A } = await import('../ui');
    expect(isPlaceholderAvatar('https://ui-avatars.com/api/?name=A+B')).toBe(true);
    expect(isPlaceholderAvatar('https://i.pravatar.cc/150')).toBe(true);
    expect(isPlaceholderAvatar('https://project.supabase.co/storage/v1/me.jpg')).toBe(false);
    render(<A src="https://ui-avatars.com/api/?name=Ana+Bell" name="Ana Bell" />);
    expect(screen.getByRole('img', { name: 'Ana Bell' })).toHaveTextContent('AB');
  });
});

describe('Toast announcements', () => {
  it('speaks success politely and errors assertively through the shared regions', async () => {
    const { Toast } = await import('../ui');
    const { unmount } = render(<Toast type="success">Pin dropped.</Toast>);
    await waitFor(() => expect(document.querySelector('[data-announcer="polite"]').textContent).toBe('Pin dropped.'));
    // The visible toast is not itself a live region, so nothing is read twice
    expect(document.querySelector('.ui-toast').getAttribute('aria-live')).toBeNull();
    unmount();
    render(<Toast type="error">Couldn’t save. Try again.</Toast>);
    await waitFor(() => expect(document.querySelector('[data-announcer="assertive"]').textContent).toBe('Couldn’t save. Try again.'));
  });
});

