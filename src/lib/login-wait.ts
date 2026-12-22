// 券商回「操作異常，請1分鐘後再重新登入」時，60 秒內再登入一樣會被拒絕：
// 倒數期間鎖住啟動／重啟鈕。只記在這個視窗的記憶體，不會自動登入。
import { useEffect, useState } from 'react';

export const LOGIN_WAIT_MS = 60_000;
let until = 0;
const listeners = new Set<() => void>();

/** 還要等幾秒，0 是可以登入 */
export const loginWaitLeft = () => Math.min(LOGIN_WAIT_MS / 1000, Math.max(0, Math.ceil((until - Date.now()) / 1000)));

export function startLoginWait(): void {
    until = Date.now() + LOGIN_WAIT_MS;
    for (const l of [...listeners]) l();
}

export function useLoginWait(): number {
    const [left, setLeft] = useState(loginWaitLeft);
    useEffect(() => {
        let timer: ReturnType<typeof setInterval> | undefined;
        const update = () => {
            const now = loginWaitLeft();
            setLeft(now);
            if (now > 0) timer ??= setInterval(update, 1000);
            else { clearInterval(timer); timer = undefined; }
        };
        listeners.add(update);
        update();
        return () => { listeners.delete(update); clearInterval(timer); };
    }, []);
    return left;
}

export const loginWaitLabel = (label: string, left: number) => left > 0 ? `${label}（${left} 秒後）` : label;
