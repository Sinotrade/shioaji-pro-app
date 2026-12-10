import { describe, expect, it } from 'vitest';
import { serverHealthIssue, serverHealthReady } from './server-health';

describe('server health', () => {
    it('healthy and degraded are ready unless the session is recovering', () => {
        expect(serverHealthReady({ status: 'healthy', session_recovering: false })).toBe(true);
        expect(serverHealthReady({ status: 'degraded' })).toBe(true);
        expect(serverHealthReady({ status: 'unhealthy', session_recovering: true })).toBe(false);
    });

    // SDK 1.8.1：401 斷線後 /health 回 503，status unhealthy、session_recovering false
    it('names a disconnected session apart from a recovering one', () => {
        const disconnected = { status: 'unhealthy', session_recovering: false };
        expect(serverHealthReady(disconnected)).toBe(false);
        expect(serverHealthIssue(disconnected)).toBe('disconnected');
        expect(serverHealthIssue({ status: 'unhealthy', session_recovering: true })).toBe('recovering');
        expect(serverHealthIssue({ status: 'healthy', session_recovering: false })).toBeNull();
        expect(serverHealthIssue({ status: 'degraded' })).toBeNull();
        expect(serverHealthIssue(null)).toBeNull();
    });
});
