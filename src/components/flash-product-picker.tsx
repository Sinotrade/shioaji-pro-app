// src/components/flash-product-picker.tsx — 獨立視窗閃電下單的「換商品」
//
// 獨立視窗不跟主視窗連動，在視窗裡自己選：自選（主視窗目前那份清單）、股票、期貨（含選擇權）、美股。
// 對話框用 src/ui 的 Dialog：擋住後面的點價梯（UX-TRADE-10），Esc 關閉不算進雙擊 Esc 全部刪單（UX-KEY-1）。
// 選好才換；換商品＝閃電面板以新的商品重新建立，點價下單與確認中的那筆一起解除（App.tsx 的 PopoutView）。

import { ArrowLeftRight } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useProductSearch } from '../hooks/use-product-search';
import { ensureContract, getCachedContract, primeContract } from '../lib/contracts-cache';
import {
    matchesMember,
    pickActiveList,
    pickTabOf,
    PICK_PLACEHOLDER,
    PICK_TABS,
    QUICK_FUTURES,
    watchMembers,
    type PickTab,
    type WatchMember,
} from '../lib/flash-pick';
import { suggestionLinkKey, type ProductSuggestion } from '../lib/product-search';
import { fetchWatchlists, type ServerWatchlist } from '../lib/shioaji';
import type { SecurityType } from '../lib/types/contract';
import { Dialog, Tabs } from '../ui';
import { AsyncStatus } from './async-status';
import * as c from './controls.css';
import * as s from './flash-product-picker.css';
import { ProductBadge } from './product-badge';
import { optionId, productIdentity, ProductSuggestionRow, SearchOption } from './product-suggestion-row';
import { resultCode, resultMeta, resultName } from './search-surface.css';

// 主視窗目前選的自選清單（同一個網址共用 localStorage；只讀，不改）
const ACTIVE_LIST_KEY = 'sj-pro-active-watchlist';

/** 選單裡的一列：搜尋建議、自選成員或常用期貨 */
interface PickRow {
    id: string;
    key: string;
    code: string;
    name: string;
    securityType?: SecurityType;
    suggestion?: ProductSuggestion;
    us?: boolean;
}

export function FlashProductPicker({
    currentKey,
    onPick,
    disabled = false,
}: {
    /** 目前商品的連動 key */
    currentKey: string | null;
    /** 換成這個 key（合約已在快取） */
    onPick: (key: string) => void;
    disabled?: boolean;
}) {
    const [open, setOpen] = useState(false);
    const pending = useRef<{ key: string } | null>(null);
    const close = () => {
        pending.current = null;
        setOpen(false);
    };
    useLayoutEffect(() => {
        if (disabled) close();
        return () => { pending.current = null; };
    }, [disabled]);
    return (
        <>
            <button type='button' className={`${c.button({ tone: 'ghost', size: 'sm' })} ${s.trigger}`} aria-haspopup='dialog' disabled={disabled} onClick={() => setOpen(true)}>
                <ArrowLeftRight className={c.icon.sm} aria-hidden />
                換商品
            </button>
            <Dialog open={open} onClose={close} title='換商品'>
                {open && (
                    <PickerBody
                        currentKey={currentKey}
                        pending={pending}
                        onPick={(key) => {
                            close();
                            onPick(key);
                        }}
                    />
                )}
            </Dialog>
        </>
    );
}

// 主視窗的自選清單：每次打開讀一次（只讀，不改伺服器上的清單）
function useWatchLists() {
    const [state, setState] = useState<{ lists: ServerWatchlist[]; error: boolean; loading: boolean }>({ lists: [], error: false, loading: true });
    useEffect(() => {
        let alive = true;
        fetchWatchlists().then(
            (lists) => alive && setState({ lists, error: false, loading: false }),
            () => alive && setState({ lists: [], error: true, loading: false }),
        );
        return () => {
            alive = false;
        };
    }, []);
    return state;
}

// 自選成員的名稱：查過的合約放在快取，查完重畫（一次最多查 80 檔）
function useMemberNames(members: WatchMember[]) {
    const [, bump] = useState(0);
    useEffect(() => {
        let alive = true;
        const missing = members.filter((m) => !getCachedContract(m.key)?.name).slice(0, 80);
        if (!missing.length) return;
        void Promise.allSettled(missing.map((m) => ensureContract(m.key, m.us ? undefined : m.securityType))).then(() => {
            if (alive) bump((n) => n + 1);
        });
        return () => {
            alive = false;
        };
    }, [members]);
    return (key: string) => getCachedContract(key)?.name;
}

function PickerBody({ currentKey, onPick, pending }: { currentKey: string | null; onPick: (key: string) => void; pending: React.RefObject<{ key: string } | null> }) {
    const current = currentKey ? getCachedContract(currentKey) : undefined;
    // 打開時停在目前商品那一類：美股、期貨（含選擇權）各自一類，股票從自選開始
    const [tab, setTab] = useState<PickTab>(() =>
        !current ? 'watch' : current.region === 'US' ? 'us' : current.security_type === 'FUT' || current.security_type === 'OPT' ? 'futures' : 'watch',
    );
    const [value, setValue] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [active, setActive] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listId = useId();

    const lists = useWatchLists();
    const [savedListId, setListId] = useState<string | null>(() => {
        try {
            return localStorage.getItem(ACTIVE_LIST_KEY);
        } catch {
            return null;
        }
    });
    const list = pickActiveList(lists.lists, savedListId);
    const members = useMemo(() => watchMembers(list), [list]);
    const nameOf = useMemberNames(members);

    const searchTab = tab !== 'watch';
    const search = useProductSearch(searchTab ? value : '', { limit: 30, enabled: searchTab, progressive: true, resetKey: tab });

    const rows: PickRow[] = useMemo(() => {
        if (tab === 'watch') {
            return members
                .filter((m) => matchesMember(m, nameOf(m.key), value))
                .map((m) => ({ id: `w:${m.key}`, key: m.key, code: m.code, name: nameOf(m.key) ?? '', securityType: m.securityType, us: m.us }));
        }
        if (!value.trim() && tab === 'futures') {
            return QUICK_FUTURES.map((f) => ({ id: `q:${f.code}`, key: f.code, code: f.code, name: f.name, securityType: 'FUT' as SecurityType }));
        }
        return search.suggestions
            .filter((x) => pickTabOf(x) === tab)
            .map((x) => ({ id: productIdentity(x), key: suggestionLinkKey(x), code: x.code, name: x.name, suggestion: x }));
        // nameOf 每次 render 都是新的函式；名稱查完時 members 不變，靠 bump 重畫
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab, members, value, search.suggestions]);

    useEffect(() => setActive(0), [tab, value, rows.length]);
    // 打開與換分類後，游標放在輸入框（等對話框自己的初始焦點處理完）
    useEffect(() => {
        const id = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
        return () => cancelAnimationFrame(id);
    }, [tab]);

    const resetChoice = () => {
        pending.current = null;
        setBusy(null);
        setError(null);
    };
    const choose = async (row: PickRow | undefined) => {
        if (!row || pending.current?.key === row.key) return;
        // 每次選取都用新物件，A → B → A 也不接受第一筆 A 的結果。
        const request = { key: row.key };
        pending.current = request;
        setBusy(row.key);
        setError(null);
        try {
            const x = row.suggestion;
            // 美股建議還沒查到參考價就不預放快取，交給 ensureContract 查完整商品資訊（同命令面板）
            if (x?.contract && (x.region !== 'US' || x.contract.us_reference)) primeContract(x.contract);
            const us = row.us || x?.region === 'US' || row.key.startsWith('US:');
            const contract = await ensureContract(row.key, us ? undefined : (x?.security_type ?? row.securityType ?? undefined));
            if (pending.current !== request) return;
            if (contract.security_type === 'IND') {
                setError('指數不能下單，請選別的商品');
                return;
            }
            onPick(row.key);
        } catch {
            if (pending.current === request) setError(`找不到 ${row.code}，請換一個`);
        } finally {
            if (pending.current === request) {
                pending.current = null;
                setBusy(null);
            }
        }
    };

    const failed = !!error || (tab === 'watch' && lists.error) || (searchTab && search.searchError);
    const loading = busy || (tab === 'watch' ? lists.loading : search.searching);
    const statusText = busy
        ? '切換中…'
        : error
          ? error
          : tab === 'watch'
            ? lists.loading
                ? '讀取自選中…'
                : lists.error
                  ? '自選讀取失敗'
                  : `${list?.name ?? '自選'}：${members.length} 檔`
            : search.searchError
              ? '搜尋失敗，可以再輸入一次'
              : search.searching
                ? '搜尋中…'
                : !value.trim()
                  ? tab === 'futures'
                      ? '常用期貨，或輸入代碼、名稱'
                      : '輸入代碼或名稱'
                  : rows.length
                    ? '上下鍵選擇、Enter 切換、Esc 關閉'
                    : '這一類沒有符合的商品';

    return (
        <Tabs
            value={tab}
            onChange={(t) => {
                setTab(t);
                setValue('');
                resetChoice();
                search.clear();
            }}
            items={PICK_TABS}
            label='商品分類'
            orientation='horizontal'
            // 對話框後面是點價梯：換分類時內容只淡入，不在游標底下移動
            slide={false}
            className={s.tabs}
            listClassName={c.tabList}
            tabClassName={(on) => c.tab({ on, size: 'sm' })}
            panelClassName={s.panel}
        >
            <div className={s.inputRow}>
                <input
                    ref={inputRef}
                    className={`${c.input()} ${s.input}`}
                    placeholder={PICK_PLACEHOLDER[tab]}
                    aria-label={PICK_PLACEHOLDER[tab]}
                    role='combobox'
                    aria-autocomplete='list'
                    aria-expanded={rows.length > 0}
                    aria-controls={listId}
                    aria-activedescendant={rows[active] ? optionId(listId, rows[active]!.id) : undefined}
                    value={value}
                    onCompositionStart={() => { resetChoice(); search.startComposition(); }}
                    onCompositionEnd={(e) => {
                        search.endComposition();
                        setValue(e.currentTarget.value);
                    }}
                    onChange={(e) => {
                        if (searchTab) search.change(e.target.value);
                        setValue(e.target.value);
                        resetChoice();
                    }}
                    onKeyDown={(e) => {
                        if (search.isComposing() || e.nativeEvent.isComposing || e.keyCode === 229) return;
                        if (e.key === 'ArrowDown' && rows.length) {
                            e.preventDefault();
                            setActive((i) => (i + 1) % rows.length);
                        }
                        if (e.key === 'ArrowUp' && rows.length) {
                            e.preventDefault();
                            setActive((i) => (i - 1 + rows.length) % rows.length);
                        }
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            void choose(rows[active]);
                        }
                    }}
                />
                {tab === 'watch' && lists.lists.length > 1 && (
                    <select className={`${c.select} ${s.listSelect}`} aria-label='自選清單' value={list?.id ?? ''} onChange={(e) => { resetChoice(); setListId(e.target.value); }}>
                        {lists.lists.map((l) => (
                            <option key={l.id} value={l.id}>
                                {l.name}
                            </option>
                        ))}
                    </select>
                )}
            </div>
            <div className={s.results} id={listId} role='listbox' aria-label='商品'>
                {rows.map((row, i) =>
                    row.suggestion ? (
                        <ProductSuggestionRow
                            key={row.id}
                            item={row.suggestion}
                            id={optionId(listId, row.id)}
                            active={i === active}
                            className={s.row}
                            disabled={busy === row.key}
                            onMouseMove={() => setActive(i)}
                            onSelect={() => choose(row)}
                        />
                    ) : (
                        <SearchOption
                            key={row.id}
                            id={optionId(listId, row.id)}
                            active={i === active}
                            className={s.row}
                            disabled={busy === row.key}
                            onMouseMove={() => setActive(i)}
                            onSelect={() => choose(row)}
                            title={[row.name, row.code].filter(Boolean).join(' · ')}
                        >
                            <span className={resultCode}>{row.code}</span>
                            <span className={resultName}>{row.name || (row.us ? '美股' : '')}</span>
                            <span className={resultMeta}>
                                {row.key === currentKey && <span className={c.tag({ tone: 'accent' })}>目前</span>}
                                {row.us ? <ProductBadge security_type='STK' /> : row.securityType && <ProductBadge security_type={row.securityType} />}
                            </span>
                        </SearchOption>
                    ),
                )}
            </div>
            <AsyncStatus phase={failed ? 'error' : loading ? 'loading' : 'idle'} text={statusText} className={failed ? s.err : undefined} />
        </Tabs>
    );
}
