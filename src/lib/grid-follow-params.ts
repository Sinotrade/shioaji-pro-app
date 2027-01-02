// src/lib/grid-follow-params.ts — 網格動態跟隨啟動時記下的參數；和啟動時不同就停止跟隨

export interface FollowParams {
    startOff: number;
    levels: number;
    step: number;
    qtyPer: number;
}

const LABEL: Record<keyof FollowParams, string> = {
    startOff: '起始檔距',
    levels: '檔數',
    step: '間隔',
    qtyPer: '每檔量',
};
const FIELDS = Object.keys(LABEL) as (keyof FollowParams)[];

/** 第一個和啟動時不同的參數；都相同時是 undefined */
export const changedFollowParam = (followed: FollowParams, now: FollowParams) => FIELDS.find(k => now[k] !== followed[k]);

/** 停止時可能刪了還沒補，或前一筆還沒回覆：不說「沒有送單／刪單」 */
export const followChangedMessage = (field: keyof FollowParams) =>
    `跟隨中${LABEL[field]}已變更，已停止跟隨；停止前送出的委託或刪單仍可能完成，刪掉的檔位不會補回${
        field === 'qtyPer' ? '，已掛出的委託維持原數量' : ''}。請先到委託確認再重新啟動`;
