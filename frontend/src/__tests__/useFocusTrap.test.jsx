import React, { useRef, useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { Dialog } from '../ui';

function Trap({ open, onEscape, children }) {
  const ref = useRef(null);
  useFocusTrap(ref, open, { onEscape });
  if (!open) return null;
  return <div ref={ref}>{children}</div>;
}

function Harness({ onEscape = vi.fn() }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      <Trap open={open} onEscape={() => { onEscape(); setOpen(false); }}>
        <button type="button">First</button>
        <button type="button">Last</button>
      </Trap>
    </>
  );
}

// jsdom has no layout, so offsetParent is always null; make every element "visible".
Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get() { return this.parentNode; } });

describe('useFocusTrap', () => {
  it('moves focus in, wraps Tab, and returns focus on Escape', () => {
    const onEscape = vi.fn();
    render(<Harness onEscape={onEscape} />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);

    const first = screen.getByRole('button', { name: 'First' });
    const last = screen.getByRole('button', { name: 'Last' });
    expect(document.activeElement).toBe(first);

    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onEscape).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(opener);
  });

  it('only the innermost trap handles Escape', () => {
    const outer = vi.fn();
    const inner = vi.fn();
    render(
      <Trap open onEscape={outer}>
        <button type="button">Outer</button>
        <Trap open onEscape={inner}><button type="button">Inner</button></Trap>
      </Trap>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it('Dialog keeps focus on the field being typed in when the parent re-renders', () => {
    function Form() {
      const [value, setValue] = useState('');
      return (
        <Dialog open title="Rename" onClose={() => {}}>
          <label htmlFor="name">Name</label>
          <input id="name" value={value} onChange={(e) => setValue(e.target.value)} />
        </Dialog>
      );
    }
    render(<Form />);
    const input = screen.getByLabelText('Name');
    act(() => input.focus());
    fireEvent.change(input, { target: { value: 'A-101' } });
    fireEvent.change(input, { target: { value: 'A-102' } });
    expect(document.activeElement).toBe(input);
  });
});
