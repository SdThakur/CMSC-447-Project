import { describe, it, expect } from 'vitest';
import { relativeTime, sentenceCase, isAccountEvent } from '../utils/activityFormat';

describe('relativeTime', () => {
  const now = new Date('2026-12-17T12:00:00Z');
  it('describes recent times in words', () => {
    expect(relativeTime('2026-12-17T11:59:40Z', now)).toBe('Just now');
    expect(relativeTime('2026-12-17T11:50:00Z', now)).toBe('10 min ago');
    expect(relativeTime('2026-12-17T09:00:00Z', now)).toBe('3 h ago');
    expect(relativeTime('2026-12-16T11:00:00Z', now)).toBe('Yesterday');
    expect(relativeTime('2026-12-13T12:00:00Z', now)).toBe('4 days ago');
  });
  it('returns empty text for unknown times', () => {
    expect(relativeTime('Live Sync', now)).toBe('');
    expect(relativeTime(null, now)).toBe('');
  });
});

describe('sentenceCase', () => {
  it('turns codes and title case into sentence case', () => {
    expect(sentenceCase('PHOTO_UPLOADED')).toBe('Photo uploaded');
    expect(sentenceCase('Pin Status Changed')).toBe('Pin status changed');
    expect(sentenceCase('CREATED')).toBe('Created');
  });
  it('keeps acronyms', () => {
    expect(sentenceCase('Assigned To GC')).toBe('Assigned to GC');
    expect(sentenceCase('PDF Exported')).toBe('PDF exported');
  });
});

describe('isAccountEvent', () => {
  it('separates account events from field events', () => {
    expect(isAccountEvent({ category: 'Team', action: 'Member added' })).toBe(true);
    expect(isAccountEvent({ category: 'Status', action: 'User suspended' })).toBe(true);
    expect(isAccountEvent({ category: 'Status', action: 'Account reactivated' })).toBe(true);
    expect(isAccountEvent({ category: 'Assignments', action: 'Pin created' })).toBe(false);
  });
});
