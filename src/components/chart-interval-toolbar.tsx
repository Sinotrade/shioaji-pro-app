import { useRef, useState } from 'react';
import { ChevronDown, Settings2 } from 'lucide-react';
import { CHART_INTERVALS, isChartInterval, type ChartInterval } from '../lib/workspace';
import { DEFAULT_QUICK_INTERVALS, saveQuickIntervals, useQuickIntervals } from '../lib/chart-interval-prefs';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup,
    DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Label } from './ui/label';
import { tfBtn } from './candle-chart.css';

function intervalName(label: ChartInterval) {
    switch (label) {
        case '4h': return '4 小時';
        case '1D': return '日 K';
        case '1W': return '週 K';
        case '1M': return '月 K';
        default: return `${label.slice(0, -1)} 分鐘`;
    }
}

export function ChartIntervalToolbar({ interval, onPick }: {
    interval: ChartInterval;
    onPick: (interval: ChartInterval) => void;
}) {
    const quick = useQuickIntervals();
    const more = CHART_INTERVALS.filter(label => !quick.includes(label));
    const inMenu = more.includes(interval);
    const trigger = useRef<HTMLButtonElement>(null);
    const [draft, setDraft] = useState<readonly ChartInterval[] | null>(null);

    return <>
        {quick.map(label => (
            <Button key={label} size="compact" variant="outline"
                className={tfBtn[label === interval ? 'active' : 'normal']}
                title={intervalName(label)}
                aria-pressed={label === interval}
                onClick={() => onPick(label)}
            >
                {label}
            </Button>
        ))}
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button ref={trigger} size="compact" variant="outline"
                    className={tfBtn[inMenu ? 'active' : 'normal']}
                    aria-label={inMenu ? `更多 K 線週期，目前為 ${interval}` : '更多 K 線週期'}
                    title="切換週期或自訂工具列"
                >
                    {inMenu ? interval : '更多'}<ChevronDown size={12} aria-hidden />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => setDraft(quick)}>
                    <Settings2 aria-hidden />自訂週期列
                </DropdownMenuItem>
                {more.length > 0 && <>
                    <DropdownMenuSeparator />
                    <DropdownMenuRadioGroup value={interval} onValueChange={value => {
                        if (isChartInterval(value)) onPick(value);
                    }}>
                        {more.map(label => (
                            <DropdownMenuRadioItem key={label} value={label}>
                                {intervalName(label)}
                            </DropdownMenuRadioItem>
                        ))}
                    </DropdownMenuRadioGroup>
                </>}
            </DropdownMenuContent>
        </DropdownMenu>
        {draft && <Dialog open onOpenChange={open => { if (!open) setDraft(null); }}>
            <DialogContent className="max-h-[90vh] w-[calc(100vw-2rem)] max-w-sm overflow-y-auto p-4"
                onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }}>
                <DialogHeader>
                    <DialogTitle className="m-0">自訂週期列</DialogTitle>
                    <DialogDescription className="m-0">所有 K 線圖共用，未勾選的週期收在「更多」。</DialogDescription>
                </DialogHeader>
                <div className="grid grid-cols-4 gap-2">
                    {CHART_INTERVALS.map(label => (
                        <Label key={label} title={intervalName(label)}
                            className="flex min-h-9 cursor-pointer items-center justify-center gap-1.5 rounded-md border font-mono text-xs hover:bg-muted has-[[data-state=checked]]:border-primary">
                            <Checkbox checked={draft.includes(label)} onCheckedChange={checked => {
                                setDraft(checked ? [...draft, label] : draft.filter(item => item !== label));
                            }} />
                            {label}
                        </Label>
                    ))}
                </div>
                <div className="flex items-center gap-2">
                    <Button size="sm" variant="ghost" className="mr-auto" onClick={() => setDraft(DEFAULT_QUICK_INTERVALS)}>恢復預設</Button>
                    <Button size="sm" variant="outline" onClick={() => setDraft(null)}>取消</Button>
                    <Button size="sm" onClick={() => { saveQuickIntervals(draft); setDraft(null); }}>套用</Button>
                </div>
            </DialogContent>
        </Dialog>}
    </>;
}
