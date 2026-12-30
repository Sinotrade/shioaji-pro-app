// src/components/alert-system-notify-setting.tsx — 到價警示系統通知 (#458).
// Opt-in; turning it on asks the OS for permission first and stays off when
// the OS refuses. Desktop only.

import { useEffect, useState } from 'react';
import { setConditionalSettings, useConditionalSettings } from '../lib/conditional/settings';
import {
    requestSystemNotifyPermission,
    systemNotifyPermission,
    systemNotifySupported,
    type SystemNotifyPermission,
} from '../lib/system-notification';
import { Switch } from '../ui';
import * as styles from './conditional-panel.css';

export const ALERT_SYSTEM_NOTIFY_TEXT = {
    name: '到價警示系統通知',
    hint: '到價警示觸發時，另外發一則系統通知（App 不在前景也看得到）；只顯示商品、條件、現價與時間。停損停利結果不明或未送出時一律會發，不受這個開關影響',
    desktopOnly: '只在桌面版提供',
    denied: '系統已關閉 Shioaji Pro 的通知。請到 系統設定 › 通知 › Shioaji Pro 允許後，再開啟這個選項。',
    notGranted: '尚未取得系統通知權限，沒有開啟。',
    unavailable: '無法取得系統通知權限，沒有開啟。',
    // tauri-plugin-notification on desktop always reports 'granted': the
    // macOS / Windows per-app switch is not readable from the App
    osCheck: '沒看到通知時，請到系統設定的「通知」確認 Shioaji Pro 已允許（App 讀不到這個系統開關）。',
} as const;

/** One 條件單設定 row (same layout as the dialog's Row), with the permission note under the hint. */
export function AlertSystemNotifySetting() {
    const s = useConditionalSettings();
    const [perm, setPerm] = useState<SystemNotifyPermission | null>(null);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<string | null>(null);
    const supported = systemNotifySupported();

    useEffect(() => {
        if (!supported) return;
        let alive = true;
        void systemNotifyPermission().then(p => { if (alive) setPerm(p); });
        return () => { alive = false; };
    }, [supported]);

    const toggle = async (on: boolean) => {
        setNote(null);
        if (!on) { setConditionalSettings({ alertSystemNotify: false }); return; }
        setBusy(true);
        try {
            const p = await requestSystemNotifyPermission();
            setPerm(p);
            if (p === 'granted') setConditionalSettings({ alertSystemNotify: true });
            else setNote(p === 'denied' ? ALERT_SYSTEM_NOTIFY_TEXT.denied
                : p === 'default' ? ALERT_SYSTEM_NOTIFY_TEXT.notGranted : ALERT_SYSTEM_NOTIFY_TEXT.unavailable);
        } finally {
            setBusy(false);
        }
    };
    // on, but the OS permission was revoked afterwards: say why nothing shows up
    const shown = note ?? (supported && s.alertSystemNotify && perm === 'denied' ? ALERT_SYSTEM_NOTIFY_TEXT.denied : null);

    return (
        <div className={styles.setting}>
            <div className={styles.grow}>
                <div className={styles.settingName}>{ALERT_SYSTEM_NOTIFY_TEXT.name}</div>
                <div className={styles.muted}>{ALERT_SYSTEM_NOTIFY_TEXT.hint}</div>
                {shown && <div className={styles.message.warn} role='status'>{shown}</div>}
                {!shown && supported && s.alertSystemNotify && <div className={styles.message.muted}>{ALERT_SYSTEM_NOTIFY_TEXT.osCheck}</div>}
            </div>
            {supported
                ? <Switch checked={s.alertSystemNotify} label={ALERT_SYSTEM_NOTIFY_TEXT.name} disabled={busy}
                    onChange={v => void toggle(v)} />
                : <span className={styles.muted}>{ALERT_SYSTEM_NOTIFY_TEXT.desktopOnly}</span>}
        </div>
    );
}
