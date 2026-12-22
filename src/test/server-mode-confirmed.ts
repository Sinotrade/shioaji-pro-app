import { vi } from 'vitest';

// For tests of something else than the server mode: their fixtures never learn
// it from /info, so every manual send would be refused as "mode unknown".
// The gate itself is covered by src/lib/server-mode-ready.test.ts.
vi.mock('../lib/server-mode-ready', () => ({ MODE_CONFIRM_MS: 1_000, ensureServerMode: vi.fn(async () => undefined) }));
