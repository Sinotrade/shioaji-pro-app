// src/components/opt-alert.tsx — 選擇權提醒
//
// 主視窗掛著 OptAlertWatcher（App.tsx）：在設定的星期與時間內盯加權指數（或台指期近月），
// 跌破／漲破設定的幾 % 時用 notify() 跳右上角的通知（停留時間在面板設定，預設按 X 才關）、寫進通知中心、可以嗶兩聲。
// 面板只放設定與今天的狀態，關掉面板照樣會提醒。

import { useEffect, useState } from 'react';
import { optAlert, useOptAlertMonitor } from '../hooks/use-opt-alert';
import {
    LEVEL_MAX_PCT,
    LEVEL_MIN_PCT,
    NOTICE_TTL_SECONDS_CHOICES,
    SOURCE_LABEL,
    TEXT_MAX,
    WEEKDAYS,
    fmtSignedPct,
    fmtValue,
    levelsText,
    noticeTtlLabel,
    parseLevels,
    twParts,
    type OptAlertSettings,
    type OptAlertSource,
    type Reading,
    type WindowState,
} from '../lib/opt-alert';
import { Segmented, Switch } from '../ui';
import * as c from './controls.css';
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

// ── 盯盤：主視窗一直掛著（App.tsx），面板關掉照樣會提醒 ──

export function OptAlertWatcher() {
    useOptAlertMonitor({ fire: true });
    return null;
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
    const { snap, state, reading, now } = useOptAlertMonitor({ watchAlways: true });
    const set = snap.settings;
    const today = twParts(now).date;
    const day = snap.day?.date === today ? snap.day : null;
    const firedText = day ? [...day.downLevelsPct.map((l) => `跌破 ${l}%`), ...day.upLevelsPct.map((l) => `漲破 ${l}%`)].join('、') || '還沒有' : '還沒有';
    const statusKind = state === 'on' ? 'on' : 'idle';
    const toggleDay = (d: number, on: boolean) => optAlert.setSettings({ days: on ? [...set.days, d] : set.days.filter((x) => x !== d) });

    return (
        <div className={s.wrap}>
            <div className={s.status[statusKind]}>
                <span className={s.statusLine}>{stateText(state, set)}</span>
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
                        <LevelsInput value={set.downLevelsPct} label='跌幅門檻' onSave={(v) => optAlert.setSettings({ downLevelsPct: v })} />
                        <span>%</span>
                    </div>
                    <div className={s.row}>
                        <span className={c.fieldLabel}>通知寫</span>
                        <TextInput value={set.downText} label='下跌時通知的字' onSave={(v) => optAlert.setSettings({ downText: v })} />
                    </div>
                </div>

                <div className={s.group}>
                    <span className={`${s.groupTitle} ${s.up}`}>上漲</span>
                    <div className={s.row}>
                        <span className={c.fieldLabel}>漲幅到</span>
                        <LevelsInput value={set.upLevelsPct} label='漲幅門檻' onSave={(v) => optAlert.setSettings({ upLevelsPct: v })} />
                        <span>%</span>
                    </div>
                    <div className={s.row}>
                        <span className={c.fieldLabel}>通知寫</span>
                        <TextInput value={set.upText} label='上漲時通知的字' onSave={(v) => optAlert.setSettings({ upText: v })} />
                    </div>
                </div>
                <div className={s.hint}>
                    門檻用逗號隔開（{LEVEL_MIN_PCT}～{LEVEL_MAX_PCT}%，最多 8 級）。每一級每天只跳一次；一次跨好幾級（例如開盤就跌 5.5%）只跳最深的那一級。
                </div>

                <div className={s.row}>
                    <label className={c.fieldLabel} htmlFor='optalert-ttl'>
                        通知停留
                    </label>
                    <select
                        id='optalert-ttl'
                        className={`${c.select} ${s.ttl}`}
                        value={set.noticeTtlSeconds}
                        onChange={(e) => optAlert.setSettings({ noticeTtlSeconds: Number(e.target.value) })}
                    >
                        {NOTICE_TTL_SECONDS_CHOICES.map((sec) => (
                            <option key={sec} value={sec}>
                                {noticeTtlLabel(sec)}
                            </option>
                        ))}
                    </select>
                </div>
                <div className={s.hint}>通知跳在右上角，同時寫進通知中心。選「不會自己消失」時，要按通知上的 X 才關。</div>

                <div className={s.row}>
                    <Switch checked={set.sound} label='跳出時嗶兩聲' onChange={(v) => optAlert.setSettings({ sound: v })} />
                    <span>跳出時嗶兩聲</span>
                </div>

                <div className={s.btns}>
                    <button type='button' className={c.button({ tone: 'neutral', size: 'sm' })} onClick={() => optAlert.test(Date.now())}>
                        試播通知
                    </button>
                    <button type='button' className={c.button({ tone: 'outline', size: 'sm' })} disabled={!day} onClick={optAlert.resetToday}>
                        重設今天的紀錄
                    </button>
                </div>
            </div>

            <div className={s.disclaimer}>
                條件與通知的字都是你自己設定的；這只是指數漲跌提醒，不是投資建議。結算日選擇權價格變化很快，買方可能整筆權利金虧光。設定只存在這台電腦，App 要開著才會提醒。
            </div>
        </div>
    );
}
