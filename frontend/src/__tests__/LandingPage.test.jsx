import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import LandingPage from '../components/LandingPage';
import { api } from '../services/api';
import { expectNoSeriousA11yIssues } from '../test/axe';

vi.mock('../services/api', () => ({
  api: { getDemoStatus: vi.fn() },
}));

const renderLanding = (props = {}) => render(
  <LandingPage onLaunchWorkspace={vi.fn()} onOpenLogin={vi.fn()} onLegalPage={vi.fn()} {...props} />
);

describe('LandingPage', () => {
  beforeEach(() => {
    api.getDemoStatus.mockResolvedValue(false);
  });

  it('leads with the headline and a single Sign in action', async () => {
    const onOpenLogin = vi.fn();
    renderLanding({ onOpenLogin });
    expect(screen.getByRole('heading', { level: 1, name: /Mark defects on the drawing/i })).toBeInTheDocument();
    const signIn = screen.getAllByRole('button', { name: /^Sign in$/i });
    expect(signIn.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(signIn[0]);
    expect(onOpenLogin).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('.ui-btn--primary')).toHaveLength(1);
    await waitFor(() => expect(api.getDemoStatus).toHaveBeenCalled());
  });

  it('hides Try the demo unless the server has demo mode on', async () => {
    renderLanding();
    await waitFor(() => expect(api.getDemoStatus).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /Try the demo/i })).not.toBeInTheDocument();
  });

  it('shows Try the demo when demo mode is on', async () => {
    api.getDemoStatus.mockResolvedValue(true);
    const onLaunchWorkspace = vi.fn();
    renderLanding({ onLaunchWorkspace });
    const demo = await screen.findByRole('button', { name: /Try the demo/i });
    fireEvent.click(demo);
    expect(onLaunchWorkspace).toHaveBeenCalledTimes(1);
  });

  it('selecting a pin on the sheet shows that item', () => {
    renderLanding();
    const pin = screen.getByRole('button', { name: /Item 109/i });
    fireEvent.click(pin);
    expect(pin).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Fire door closer rubs the frame')).toBeInTheDocument();
  });

  it('keeps the four numbered steps and toggles questions', () => {
    renderLanding();
    expect(screen.getAllByRole('listitem').filter((li) => li.classList.contains('lp-step'))).toHaveLength(4);
    const q = screen.getByRole('button', { name: /Can a subcontractor close their own item/i });
    fireEvent.click(q);
    expect(q).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/A general contractor or admin approves it/i)).toBeVisible();
  });
});

describe('LandingPage accessibility', () => {
  it('has no serious accessibility issues', async () => {
    const { container } = renderLanding();
    await expectNoSeriousA11yIssues(container);
  });
});
