// src/components/opt-alert.tsx — 選擇權提醒
//
// 頂欄的「選擇權」標籤一直掛著（hud-header.tsx）：在設定的星期與時間內盯加權指數（或台指期近月），
// 跌破／漲破設定的幾 % 時，標籤展開成跑馬燈（就在頂欄裡，不蓋住選單），App 使用者按 X 才收掉；
// 同時用 notify() 送通知、可以嗶兩聲。面板只放設定與今天的狀態，關掉面板照樣會提醒。

import { Bell, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { optAlert, useOptAlertMonitor, useOptAlertStore } from '../hooks/use-opt-alert';
import {
    LEVEL_MAX,
    LEVEL_MIN,
    SOURCE_LABEL,
    TEXT_MAX,
    WEEKDAYS,
    alertLine,
    fmtSignedPct,
    fmtValue,
    levelsText,
    parseLevels,
    twParts,
    type AlertItem,
    type OptAlertSettings,
    type OptAlertSource,
    type Reading,
    type WindowState,
} from '../lib/opt-alert';
import { Segmented, Switch } from '../ui';
import * as c from './controls.css';
import * as hud from './hud-header.css';
import * as s from './opt-alert.css';

function daysText(days: number[]): string {
    const names = ['日', '一', '二', '三', '四', '五', '六'];
    return days.length ? `每週${days.map((d) => names[d]).join('、')}` : '沒有勾星期';
}

function stateText(st: WindowState, set: OptAlertSettings): string {
    const span = `${daysText(set.days)} ${set.start}～${set.end}`;
    switch (st) {
        case 'off':
            return '提醒關著';
        case 'day':
            return `今天不是設定的日子（${span}）`;
        case 'before':
            return `${set.start} 開始盯（${span}）`;
        case 'after':
            return `今天的時間已經過了（${span}）`;
        case 'on':
            return `監看中（${span}）`;
    }
}

// ── 跑馬燈（頂欄的標籤展開成跑馬燈） ──

export function OptAlertMarquee({ items, onClose }: { items: AlertItem[]; onClose: () => void }) {
    if (items.length === 0) return null;
    // 最新的放前面
    const lines = [...items].sort((a, b) => b.at - a.at).map(alertLine);
    const text = lines.join('　｜　');
    // 字越多跑越久：大約每秒 7 個字，最少 14 秒一輪
    const seconds = Math.max(14, Math.round(text.length / 7));
    const copy = (dup: boolean) => (
        <span className={dup ? `${s.marqueeCopy} ${s.marqueeDup}` : s.marqueeCopy} aria-hidden={dup || undefined}>
            {lines.map((l, i) => (
                <span key={i}>
                    {i > 0 && <span className={s.marqueeSep}>｜</span>}
                    {l}
                </span>
            ))}
        </span>
    );
    return (
        <div className={s.marquee} aria-live='assertive' aria-label='選擇權提醒'>
            <span className={s.marqueeTag}>選擇權提醒{items.length > 1 ? ` ${items.length}` : ''}</span>
            <div className={s.marqueeTrack}>
                <span className={s.marqueeRun} style={{ animationDuration: `${seconds}s` }}>
                    {copy(false)}
                    {copy(true)}
                </span>
            </div>
            <button type='button' className={c.iconButton({ size: 'sm' })} onClick={onClose} aria-label='關閉提醒' title='關閉提醒'>
                <X className={c.icon.sm} aria-hidden />
            </button>
        </div>
    );
}

// ── 頂欄標籤：一直掛著，負責盯盤與跑馬燈 ──

export function OptAlertChip({ onClick }: { onClick?: () => void }) {
    const { snap, state } = useOptAlertMonitor();
    const active = snap.active;
    if (active.length > 0) return <OptAlertMarquee items={active} onClose={optAlert.dismissAll} />;
    if (!snap.settings.enabled) return null;
    const title = `選擇權提醒：${stateText(state, snap.settings)}`;
    return (
        <button type='button' className={hud.chip} title={title} aria-label={title} onClick={onClick}>
            <Bell className={c.icon.inline} aria-hidden />
            選擇權
            <span className={s.chipState[state === 'on' ? 'on' : 'idle']}>{state === 'on' ? '監看中' : '待命'}</span>
        </button>
    );
}

// ── 設定面板 ──

function ReadingLine({ r, source, state }: { r: Reading | null; source: OptAlertSource; state: WindowState }) {
    if (!r) {
        const why = source === 'index' ? '加權指數 09:00 開盤後才有' : '台指期 08:45 開盤後才有';
        return <span className={s.statusLine}>現在：還沒有今天的{SOURCE_LABEL[source]}行情（{why}）</span>;
    }
    const today = r.date === twParts(Date.now()).date;
    return (
        <span className={s.statusLine}>
            現在：{SOURCE_LABEL[source]}{' '}
            <span className={`${s.reading} ${r.pct < 0 ? s.down : r.pct > 0 ? s.up : ''}`}>
                {fmtValue(r.value)}（{fmtSignedPct(r.pct)}）
            </span>{' '}
            {r.time}
            {!today && '（不是今天的行情，不會提醒）'}
            {today && state !== 'on' && '（不在提醒時間內）'}
        </span>
    );
}

function LevelsInput({ value, onSave, label }: { value: number[]; onSave: (v: number[]) => void; label: string }) {
    const [text, setText] = useState(levelsText(value));
    useEffect(() => setText(levelsText(value)), [value]);
    const save = () => {
        const v = parseLevels(text);
        onSave(v);
        setText(levelsText(v));
    };
    return (
        <input
            className={`${c.input({ size: 'sm', numeric: true })} ${s.levels}`}
            value={text}
            aria-label={label}
            inputMode='decimal'
            onChange={(e) => setText(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
                if (e.key === 'Enter') save();
            }}
        />
    );
}

function TextInput({ value, onSave, label }: { value: string; onSave: (v: string) => void; label: string }) {
    const [text, setText] = useState(value);
    useEffect(() => setText(value), [value]);
    return (
        <input
            className={`${c.input({ size: 'sm' })} ${s.textInput}`}
            value={text}
            maxLength={TEXT_MAX}
            aria-label={label}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => onSave(text)}
            onKeyDown={(e) => {
                if (e.key === 'Enter') onSave(text);
            }}
        />
    );
}

export function OptAlertPanel() {
    const { snap, state, reading, now } = useOptAlertMonitor(true);
    const set = snap.settings;
    const today = twParts(now).date;
    const day = snap.day?.date === today ? snap.day : null;
    const firedText = day ? [...day.down.map((l) => `跌破 ${l}%`), ...day.up.map((l) => `漲破 ${l}%`)].join('、') || '還沒有' : '還沒有';
    const statusKind = snap.active.length > 0 ? 'alert' : state === 'on' ? 'on' : 'idle';
    const toggleDay = (d: number, on: boolean) => optAlert.setSettings({ days: on ? [...set.days, d] : set.days.filter((x) => x !== d) });

    return (
        <div className={s.wrap}>
            <div className={s.status[statusKind]}>
                <span className={s.statusLine}>
                    {snap.active.length > 0 ? `有 ${snap.active.length} 則提醒還沒關（頂欄的跑馬燈按 X 關掉）` : stateText(state, set)}
                </span>
                <ReadingLine r={reading} source={set.source} state={state} />
                <span className={s.statusLine}>今天提醒過：{firedText}</span>
            </div>

            <div className={s.form}>
                <div className={s.row}>
                    <Switch checked={set.enabled} label='開啟提醒' onChange={(v) => optAlert.setSettings({ enabled: v })} />
                    <span>開啟提醒（關掉面板照樣會提醒）</span>
                </div>

                <div className={s.row}>
                    <span className={c.fieldLabel}>看哪個</span>
                    <Segmented
                        value={set.source}
                        label='看哪個'
                        options={[
                            { value: 'index', label: SOURCE_LABEL.index },
                            { value: 'txf', label: SOURCE_LABEL.txf },
                        ]}
                        onChange={(v) => optAlert.setSettings({ source: v })}
                    />
                </div>
                <div className={s.hint}>漲跌幅都是跟昨天比：加權指數比昨收（09:00 開盤後才有），台指期比參考價（08:45 開盤）。</div>

                <div className={s.row}>
                    <span className={c.fieldLabel}>哪幾天</span>
                    {WEEKDAYS.map(({ day: d, label }) => (
                        <label key={d} className={s.check}>
                            <input type='checkbox' className={c.checkbox} checked={set.days.includes(d)} onChange={(e) => toggleDay(d, e.target.checked)} />
                            週{label}
                        </label>
                    ))}
                </div>

                <div className={s.row}>
                    <span className={c.fieldLabel}>時間</span>
                    <input
                        type='time'
                        className={c.input({ size: 'sm' })}
                        value={set.start}
                        aria-label='開始時間'
                        onChange={(e) => e.target.value && optAlert.setSettings({ start: e.target.value })}
                    />
                    到
                    <input
                        type='time'
                        className={c.input({ size: 'sm' })}
                        value={set.end}
                        aria-label='結束時間'
                        onChange={(e) => e.target.value && optAlert.setSettings({ end: e.target.value })}
                    />
                </div>

                <div className={s.group}>
                    <span className={`${s.groupTitle} ${s.down}`}>下跌</span>
                    <div className={s.row}>
                        <span className={c.fieldLabel}>跌幅到</span>
                        <LevelsInput value={set.downLevels} label='跌幅門檻' onSave={(v) => optAlert.setSettings({ downLevels: v })} />
                        <span>%</span>
                    </div>
                    <div className={s.row}>
                        <span className={c.fieldLabel}>跑馬燈寫</span>
                        <TextInput value={set.downText} label='下跌時跑馬燈的字' onSave={(v) => optAlert.setSettings({ downText: v })} />
                    </div>
                </div>

                <div className={s.group}>
                    <span className={`${s.groupTitle} ${s.up}`}>上漲</span>
                    <div className={s.row}>
                        <span className={c.fieldLabel}>漲幅到</span>
                        <LevelsInput value={set.upLevels} label='漲幅門檻' onSave={(v) => optAlert.setSettings({ upLevels: v })} />
                        <span>%</span>
                    </div>
                    <div className={s.row}>
                        <span className={c.fieldLabel}>跑馬燈寫</span>
                        <TextInput value={set.upText} label='上漲時跑馬燈的字' onSave={(v) => optAlert.setSettings({ upText: v })} />
                    </div>
                </div>
                <div className={s.hint}>
                    門檻用逗號隔開（{LEVEL_MIN}～{LEVEL_MAX}%，最多 8 級）。每一級每天只跳一次；一次跨好幾級（例如開盤就跌 5.5%）只跳最深的那一級。
                </div>

                <div className={s.row}>
                    <Switch checked={set.sound} label='跳出時嗶兩聲' onChange={(v) => optAlert.setSettings({ sound: v })} />
                    <span>跳出時嗶兩聲</span>
                </div>

                <div className={s.btns}>
                    <button type='button' className={c.button({ tone: 'neutral', size: 'sm' })} onClick={() => optAlert.test(Date.now())}>
                        試播跑馬燈
                    </button>
                    <button type='button' className={c.button({ tone: 'outline', size: 'sm' })} disabled={!day} onClick={optAlert.resetToday}>
                        重設今天的紀錄
                    </button>
                </div>
            </div>

            <div className={s.disclaimer}>
                條件與跑馬燈的字都是你自己設定的；這只是指數漲跌提醒，不是投資建議。結算日選擇權價格變化很快，買方可能整筆權利金虧光。設定只存在這台電腦，App 要開著才會提醒。
            </div>
        </div>
    );
}
