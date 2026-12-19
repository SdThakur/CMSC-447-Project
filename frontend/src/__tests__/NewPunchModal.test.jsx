import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import NewPunchModal from '../components/NewPunchModal';
import { expectNoSeriousA11yIssues } from '../test/axe';

vi.mock('../services/api', () => ({
  api: { getTeam: vi.fn().mockResolvedValue([]), getProjectMembers: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../utils/pinNormalize', async (orig) => ({
  ...(await orig()),
  fetchAssignablePartners: vi.fn().mockResolvedValue([]),
}));

const sheet = {
  id: 'sht-1',
  sheet_number: 'A-101',
  name: 'Level 1 floor plan',
  building_id: 'albin-o-kuhn-library',
  building_name: 'Library',
  floor_level: '1st Floor',
  image_url: 'https://fixtures.test/sheet.svg',
  dimensions: { width: 1600, height: 1100 },
};

const renderForm = (props = {}) => {
  const onSubmit = vi.fn().mockResolvedValue({ id: 'new' });
  const onClose = vi.fn();
  const utils = render(
    <NewPunchModal isOpen onClose={onClose} onSubmit={onSubmit} sheets={[sheet]} activeSheet={sheet} {...props} />,
  );
  return { ...utils, onSubmit, onClose };
};

const createButton = () => screen.getByRole('button', { name: 'Create punch item' });

describe('NewPunchModal', () => {
  it('from the viewer: opens on details with the spot filled, and saves exactly that spot', async () => {
    const location = { x_pct: 37.7, y_pct: 49.9, gridLocation: 'D-3' };
    const { container, onSubmit } = renderForm({ start: { sheetId: 'sht-1', location, source: 'viewer' } });

    expect(container.querySelector('.np-dialog').dataset.step).toBe('details');
    expect(within(container.querySelector('.np-placed')).getByText(/Grid D-3 \(37\.7%, 49\.9%\)/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Loose closer arm' } });
    fireEvent.click(createButton());

    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    const saved = onSubmit.mock.calls[0][0];
    expect([saved.sheetId, saved.x_pct, saved.y_pct, saved.gridLocation]).toEqual(['sht-1', 37.7, 49.9, 'D-3']);
  });

  it('from a New punch button: starts on location and cannot save until the pin and title are given', async () => {
    const { container, onSubmit } = renderForm({ start: { source: 'shell' } });

    expect(container.querySelector('.np-dialog').dataset.step).toBe('location');
    expect(screen.getByText('Still needed: a title and the pin on the drawing.')).toBeInTheDocument();

    fireEvent.click(createButton());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getAllByText('Place the pin on the drawing.').length).toBeGreaterThan(0);
    expect(screen.getByText('Add a title.')).toBeInTheDocument();
  });

  it('places and moves the pin from the keyboard', () => {
    const { container } = renderForm({ start: { source: 'shell' } });
    const drawing = screen.getByRole('application');
    const readout = () => container.querySelector('.np-pin-status__value').textContent;

    fireEvent.keyDown(drawing, { key: 'Enter' });
    const first = readout();

    fireEvent.keyDown(drawing, { key: 'ArrowRight', shiftKey: true });
    const moved = readout();
    const x = (t) => Number(/\(([\d.]+)%/.exec(t)[1]);
    expect(x(moved) - x(first)).toBeCloseTo(5, 5);
  });

  it('keeps what was typed when the drawing goes full screen and back', () => {
    const { container } = renderForm({ start: { sheetId: 'sht-1', location: { x_pct: 10, y_pct: 10, gridLocation: 'A-1' }, source: 'viewer' } });
    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Cracked tile' } });

    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    expect(container.querySelector('.np-dialog')).toHaveClass('is-map-expanded');
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));

    expect(container.querySelector('.np-dialog')).not.toHaveClass('is-map-expanded');
    expect(screen.getByLabelText(/Title/)).toHaveValue('Cracked tile');
  });

  it('a failed save keeps everything entered and says why', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('Server unavailable.'));
    const { onClose } = renderForm({ onSubmit, start: { sheetId: 'sht-1', location: { x_pct: 20, y_pct: 30, gridLocation: 'B-2' }, source: 'viewer' } });
    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Paint touch-up' } });
    fireEvent.click(createButton());

    expect(await screen.findByText(/Couldn’t create the punch item\. Check your connection and try again; everything you entered is still here\./)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Title/)).toHaveValue('Paint touch-up');
  });

  it('trade and priority are radio groups with arrow-key movement', () => {
    renderForm({ start: { sheetId: 'sht-1', location: { x_pct: 5, y_pct: 5, gridLocation: 'A-1' }, source: 'viewer' } });
    const priority = screen.getByRole('radiogroup', { name: 'Priority' });
    const high = within(priority).getByRole('radio', { name: 'High' });
    expect(high).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(high, { key: 'ArrowRight' });
    expect(within(priority).getByRole('radio', { name: 'Medium' })).toHaveAttribute('aria-checked', 'true');
  });

  it('has no serious accessibility issues', async () => {
    const { container } = renderForm({ start: { source: 'shell' } });
    await expectNoSeriousA11yIssues(container);
  });
});
