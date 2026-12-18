import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { expectNoSeriousA11yIssues } from '../test/axe';

describe('expectNoSeriousA11yIssues', () => {
  it('fails on a button with no accessible name', async () => {
    const { container } = render(<button type="button"><svg aria-hidden="true" /></button>);
    await expect(expectNoSeriousA11yIssues(container)).rejects.toThrow(/button-name/);
  });

  it('passes on a labelled button', async () => {
    const { container } = render(<button type="button" aria-label="Close" />);
    await expect(expectNoSeriousA11yIssues(container)).resolves.toBeUndefined();
  });
});
