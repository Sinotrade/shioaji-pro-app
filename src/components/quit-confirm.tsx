// src/components/quit-confirm.tsx — 「還有 N 張條件單在盯價」 before the App
// quits or restarts for an update (lib/conditional/quit-guard).

import { useEffect, useRef, useSyncExternalStore } from 'react';
import { answerLeave, getLeaveAsk, listenQuitRequests, protectiveText, subscribeLeaveAsk } from '../lib/conditional/quit-guard';
import { ConfirmDialog } from '../ui';

export function QuitConfirmHost() {
    const ask = useSyncExternalStore(subscribeLeaveAsk, getLeaveAsk);
    // the wording stays while the dialog fades out
    const last = useRef(ask);
    if (ask) last.current = ask;
    useEffect(() => {
        let gone = false;
        let stop: (() => void) | undefined;
        void listenQuitRequests().then(un => { if (gone) un(); else stop = un; }).catch(() => undefined);
        return () => { gone = true; stop?.(); };
    }, []);
    const shown = ask ?? last.current;
    const protective = shown && protectiveText(shown.armed);
    return (
        <ConfirmDialog
            open={!!ask}
            title={`還有 ${shown?.armed.total ?? 0} 張條件單在盯價`}
            confirm={shown?.why === 'update' ? '仍要更新並重新啟動' : '仍要結束'}
            onClose={() => answerLeave(false)}
            onConfirm={() => answerLeave(true)}
        >
            {protective && <>{protective}<br /></>}
            {shown?.why === 'update'
                ? '重新啟動期間沒有人盯價，停損停利不會觸發。啟動後若已穿價，會先等你確認。'
                : '結束後沒有人盯價，停損停利不會觸發。下次開啟時若已穿價，會先等你確認。'}
        </ConfirmDialog>
    );
}
