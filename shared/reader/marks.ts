// Read marks, merged. Each device sends ops stamped with the time of the action;
// the latest stamp per story wins and a tie goes to read, so two devices marking
// at once keep both sets of marks instead of overwriting each other.
import type { z } from 'zod';
import type { MarkOpSchema } from './schemas';

export type MarkOp = z.infer<typeof MarkOpSchema>;
export interface MarkState {
  read: boolean;
  at: number;
}

/** Read marks stay available this long; older ops are ignored and dropped. */
export const MARK_TTL_MS = 30 * 24 * 3_600_000;
/** The unread count stops here; the client shows "999+" at the cap. */
export const UNREAD_COUNT_CAP = 1000;
/** A client clock this far ahead is treated as now. */
export const MARK_MAX_SKEW_MS = 5 * 60_000;

export function mergeMarks(
  batches: { ops: MarkOp[] }[],
): Map<string, MarkState> {
  const out = new Map<string, MarkState>();
  for (const b of batches) {
    for (const op of b.ops) {
      const cur = out.get(op.s);
      if (!cur || op.at > cur.at || (op.at === cur.at && op.r && !cur.read))
        out.set(op.s, { read: op.r, at: op.at });
    }
  }
  return out;
}

/** The landing page's count: "999+" once the server's count hits the cap. */
export function formatUnreadCount(n: number): string {
  return n >= UNREAD_COUNT_CAP ? '999+' : String(n);
}
