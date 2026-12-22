// src/components/quit-confirm.tsx — 「還有 N 張條件單在盯價」 before the App
// quits or restarts for an update (lib/conditional/quit-guard).

import { Power } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { answerLeave, getLeaveAsk, listenQuitRequests, protectiveText, subscribeLeaveAsk } from '../lib/conditional/quit-guard';
import { Dialog } from './conditional-ui';
import * as styles from './conditional-panel.css';
import { icon } from './controls.css';

export function QuitConfirmHost() {
    const ask = useSyncExternalStore(subscribeLeaveAsk, getLeaveAsk);
    useEffect(() => {
        let gone = false;
        let stop: (() => void) | undefined;
        void listenQuitRequests().then(un => { if (gone) un(); else stop = un; }).catch(() => undefined);
        return () => { gone = true; stop?.(); };
    }, []);
    if (!ask) return null;
    const update = ask.why === 'update';
    const protective = protectiveText(ask.armed);
    // the 條件單 dialog frame: src/ui's lies under the 待確認 cards, which
    // would cover the question in a narrow window
    return (
        <Dialog
            narrow
            title={`還有 ${ask.armed.total} 張條件單在盯價`}
            icon={<Power className={icon.sm} aria-hidden />}
            onClose={() => answerLeave(false)}
            footer={(
                <>
                    <span className={styles.grow} />
                    <button type='button' autoFocus className={styles.button.plain} onClick={() => answerLeave(false)}>取消</button>
                    <button type='button' className={styles.button.dangerSolid} onClick={() => answerLeave(true)}>
                        {update ? '仍要更新並重新啟動' : '仍要結束'}
                    </button>
                </>
            )}
        >
            {protective && <div>{protective}</div>}
            <div>
                {update
                    ? '重新啟動期間沒有人盯價，停損停利不會觸發。啟動後若已穿價，會先等你確認。'
                    : '結束後沒有人盯價，停損停利不會觸發。下次開啟時若已穿價，會先等你確認。'}
            </div>
        </Dialog>
    );
}
