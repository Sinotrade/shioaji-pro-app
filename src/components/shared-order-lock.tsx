import { LockKeyhole } from 'lucide-react';
import { SHARED_ORDER_REASON } from '../lib/shared-order';
import { Tooltip } from '../ui';
import { icon, iconButton } from './controls.css';

// aria-disabled 保留 Tab 焦點，鍵盤也能讀到停用原因。沒有刪改事件。
export function SharedOrderLock({ quantity }: { quantity?: string }) {
    return (
        <Tooltip label={SHARED_ORDER_REASON}>
            <button type='button' className={iconButton({ size: 'sm' })} aria-label={SHARED_ORDER_REASON}
                aria-disabled style={{ cursor: 'default', opacity: 0.5 }}>
                {quantity ?? <LockKeyhole className={icon.sm} aria-hidden />}
            </button>
        </Tooltip>
    );
}
