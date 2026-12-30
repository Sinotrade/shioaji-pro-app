// 晚回來的權證（#792）：合成批次再顯示與查快照，不可每檔各查一次

/** 第一批等多久；之後每批加倍 */
const FIRST_WAIT_MS = 500;

/**
 * `total` 檔都回來就馬上送；還有沒回來的，先回來的等一下就送，不等最慢的。
 * 等待時間每批加倍，批次數只隨最慢那檔等多久增加（對數），和檔數無關：商品查詢 60 秒沒回應就結束，排隊也有期限，最多約 9 批。
 */
export function createLateBatch<T>(total: number, send: (batch: T[]) => void) {
    let queue: T[] = [];
    let left = total;
    let wait = FIRST_WAIT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const flush = () => {
        clearTimeout(timer);
        timer = undefined;
        const batch = queue;
        queue = [];
        send(batch);
    };
    return {
        push(item: T) {
            if (cancelled) return;
            queue.push(item);
            left -= 1;
            if (left <= 0) flush();
            else if (timer === undefined) {
                timer = setTimeout(flush, wait);
                wait *= 2;
            }
        },
        cancel() {
            cancelled = true;
            clearTimeout(timer);
            queue = [];
        },
    };
}
