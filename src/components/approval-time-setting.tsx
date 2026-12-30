// src/components/approval-time-setting.tsx — Agent Station 每筆委託的核可秒數
//
// 值存在桌面端（agent_approval_get_ttl_seconds／agent_approval_set_ttl_seconds），寫入後以
// 回傳的實際值為準。Agent Station 還沒開放時不顯示。

import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { FEATURES, useFeature } from '../lib/features';
import { isTauri } from '../lib/runtime';
import { Segmented } from '../ui';
import * as hud from './hud-header.css';
import * as styles from './settings-dialog.css';

const SECONDS = [15, 30, 45, 60];

export function ApprovalTimeSetting() {
    // 沒有登記的 feature 會被當成可用，所以先確認已登記
    const { enabled } = useFeature('agent_station');
    const released = FEATURES.some((feature) => feature.key === 'agent_station');
    return isTauri && released && enabled ? <ApprovalTimeControl /> : null;
}

export function ApprovalTimeControl() {
    const [seconds, setSeconds] = useState<number | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        let current = true;
        invoke<number>('agent_approval_get_ttl_seconds')
            .then((value) => current && setSeconds(value))
            .catch((cause) => current && setError(String(cause)));
        return () => {
            current = false;
        };
    }, []);

    const change = async (next: number) => {
        setBusy(true);
        setError('');
        try {
            setSeconds(await invoke<number>('agent_approval_set_ttl_seconds', { seconds: next }));
        } catch (cause) {
            setError(String(cause));
        } finally {
            setBusy(false);
        }
    };

    return (
        <>
            <span className={hud.settingLabel}>下單核可時間</span>
            <Segmented
                label="下單核可時間"
                value={seconds ?? 0}
                disabled={busy || seconds === null}
                onChange={(next) => void change(next)}
                options={SECONDS.map((value) => ({ value, label: `${value} 秒` }))}
            />
            <span className={hud.emptyHint}>
                Agent Station 的委託在核可視窗顯示後，超過這段時間沒有核准就自動拒絕，從下一筆開始套用。原本的 AI Agent 面板不受影響。
            </span>
            {error && <span className={styles.errorText}>{error}</span>}
        </>
    );
}
