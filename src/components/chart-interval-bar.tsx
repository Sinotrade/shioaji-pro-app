// K 線週期：上方橫列放收藏的週期，下拉選單列出全部（分／小時／天，各組可收合）並用星號收藏

import { ChevronDown, Star } from 'lucide-react';
import {
    CHART_INTERVAL_GROUPS,
    CHART_INTERVAL_METAS,
    toggleIntervalFavorite,
    useIntervalFavorites,
} from '../lib/chart-intervals';
import type { ChartInterval } from '../lib/workspace';
import { Collapsible, Popover } from '../ui';
import { tfBtn } from './candle-chart.css';
import * as styles from './chart-interval-bar.css';
import { icon, iconButton } from './controls.css';

export function ChartIntervalBar({ value, onPick }: { value: ChartInterval; onPick: (id: ChartInterval) => void }) {
    const favorites = useIntervalFavorites();
    const current = CHART_INTERVAL_METAS.find((m) => m.id === value)!;
    const listed = favorites.includes(value);
    return (
        <>
            {CHART_INTERVAL_METAS.filter((m) => favorites.includes(m.id)).map((m) => (
                <button
                    type='button'
                    key={m.id}
                    className={`${tfBtn[m.id === value ? 'active' : 'normal']} ${styles.favorite}`}
                    aria-pressed={m.id === value}
                    onClick={() => onPick(m.id)}
                >
                    {m.short}
                </button>
            ))}
            <Popover
                // 名稱要帶出按鈕上看得到的週期
                label={listed ? 'K 線週期' : `K 線週期：${current.short}`}
                triggerClassName={`${tfBtn[listed ? 'normal' : 'active']} ${styles.trigger}`}
                // 目前的週期沒收藏時，寫在下拉按鈕上
                trigger={<>{!listed && current.short}<ChevronDown className={icon.sm} aria-hidden /></>}
            >
                {(close) => CHART_INTERVAL_GROUPS.map((g) => (
                    <Collapsible key={g.key} defaultOpen label={g.label} triggerClassName={styles.groupTrigger}>
                        {CHART_INTERVAL_METAS.filter((m) => m.group === g.key).map((m) => {
                            const starred = favorites.includes(m.id);
                            return (
                                <div key={m.id} className={styles.row}>
                                    <button
                                        type='button'
                                        className={styles.item[m.id === value ? 'active' : 'normal']}
                                        aria-pressed={m.id === value}
                                        onClick={() => { onPick(m.id); close(); }}
                                    >
                                        {m.long}
                                    </button>
                                    <button
                                        type='button'
                                        className={iconButton({ size: 'sm' })}
                                        aria-label={`收藏 ${m.long}`}
                                        title={`收藏 ${m.long}`}
                                        aria-pressed={starred}
                                        onClick={() => toggleIntervalFavorite(m.id)}
                                    >
                                        <Star className={`${icon.sm} ${starred ? styles.starred : ''}`} aria-hidden />
                                    </button>
                                </div>
                            );
                        })}
                    </Collapsible>
                ))}
            </Popover>
        </>
    );
}
