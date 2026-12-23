import { vi } from 'vitest';

// For tests of something else than sending a close twice: nothing is out, so
// the guard lets every 平倉／反手 through without loading the trigger engines.
// The guard itself is covered by src/components/close-once.test.tsx.
vi.mock('../lib/close-guard', () => ({
    CLOSE_BUSY: 'busy',
    closeLockKey: () => `test-${Math.random()}`,
    lockClose: async () => () => undefined,
    closeGuard: async () => ({ room: (units: number) => ({ units, reason: null }), check: () => null, hold: () => () => undefined }),
}));
