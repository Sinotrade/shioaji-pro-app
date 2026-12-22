import { LockKeyhole } from 'lucide-react';
import { SHARED_ORDER_REASON } from '../lib/shared-order';
import { Tooltip } from '../ui';
import { icon, iconButton } from './controls.css';

// aria-disabled 保留 Tab 焦點，鍵盤也能讀到停用原因。沒有刪改事件。
// 行情梯傳 quantity 與自己的格子樣式：列高 22px 放不下圖示按鈕，量也要看得出買賣邊。
export function SharedOrderLock({ quantity, className }: { quantity?: string; className?: string }) {
    return (
        <Tooltip label={SHARED_ORDER_REASON}>
            <button type='button' className={className ?? iconButton({ size: 'sm' })} data-seg={quantity ? 'working' : undefined} aria-label={SHARED_ORDER_REASON}
                aria-disabled style={{ cursor: 'default', opacity: 0.5 }}>
                {quantity ?? <LockKeyhole className={icon.sm} aria-hidden />}
            </button>
        </Tooltip>
    );
}
