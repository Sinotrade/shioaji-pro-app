// src/lib/conditional/unknown-exits.ts — the trigger orders of this window
// whose result is not known and that may still be working at the broker: a
// 全平並取消 leaves their product alone until the user decided (#585).

import type { ExitRecord } from '../trigger-engine';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The session a moment belongs to, cut in the closed gaps as the background
 * engine does (Taipei): 05:00–14:30 is the day session, else the night one. */
export function sessionKey(ms: number): string {
    const local = ms + 8 * HOUR;
    const day = Math.floor(local / DAY);
    const tod = local - day * DAY;
    if (tod < 5 * HOUR) return `${day - 1}/night`;
    return `${day}/${tod < 14.5 * HOUR ? 'day' : 'night'}`;
}

/** Without those of the other mode, and those of an earlier session: whatever
 * came of them, they are not at the exchange any more. */
export function openUnknownExits(exits: readonly ExitRecord[], env: string | null, now = Date.now()): ExitRecord[] {
    const session = sessionKey(now);
    return exits.filter(e => e.status === 'unknown' && !e.acknowledged && (!env || e.env === env)
        && (!e.at || sessionKey(e.at) === session));
}
