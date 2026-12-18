// src/components/post-watch.tsx — 名人發文偵測：面板（今日最新、過去 24 小時、追蹤名單）與頂欄標籤
// 偵測在偵測程式裡跑，這裡只顯示；新貼文同時送進通知中心，並在右上角跳氣泡（PostWatchBubbles，按 X 才關）（src/lib/post-watch.ts）。
// 追蹤名單：內建的只能勾選；使用者可以自己新增（名字＋各平台網址或帳號）、修改、刪除。

import { ExternalLink, Languages, Megaphone, Pause, Play, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePostWatch } from '../hooks/use-post-watch';
import { useToastScale } from '../lib/toast-prefs';
import {
    AI_DISCLAIMER,
    AI_DISCLAIMER_SHORT,
    AI_STALE_MS,
    BUBBLE_TTL_CHOICES,
    OLD_BACKEND_AI_MSG,
    OLD_BACKEND_INTERVAL_MSG,
    OLD_BACKEND_MSG,
    PLATFORM_LABEL,
    PW_POLL,
    TR_DISCLAIMER,
    bubblePosts,
    bubbleTtlLabel,
    checkNow,
    closeAllBubbles,
    closeBubble,
    deleteAiKey,
    deletePerson,
    resetPerson,
    explainPost,
    emptyTextLabel,
    expireBubbles,
    fmtAgo,
    fmtClock,
    fmtFull,
    fmtWhen,
    groupPeople,
    imageUrl,
    isForeign,
    listAiModels,
    markPostsRead,
    onAiSetupRequest,
    paceText,
    platformLine,
    postWatchUsed,
    previewBubble,
    requestAiSetup,
    saveAiSettings,
    savePerson,
    selectPeople,
    setBubbleTtl,
    setPopup,
    snippet,
    setWatchInterval,
    setWatchPaused,
    sourceStateText,
    splitPosts,
    takeAiSetupRequest,
    translatePost,
    type PwAiInput,
    type PwAiView,
    type PwTrMode,
    type PwIntervalValue,
    type PwPerson,
    type PwPlatform,
    type PwPlatformInfo,
    type PwPost,
    type PwSnapshot,
    type PwView,
} from '../lib/post-watch';
import * as c from './controls.css';
import * as s from './post-watch.css';

/** 頭像底色：照代號固定一個顏色 */
function avatarColor(id: string): string {
    let h = 0;
    for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return `hsl(${h % 360} 52% 46%)`;
}
const initialOf = (name: string) => Array.from(name.trim())[0] ?? '?';

type Tone = 'live' | 'warn' | 'bad' | 'idle';
type Tab = 'today' | 'recent' | 'people';

/** 勾選的人裡面，最快哪個時間會再看一次（沒有就是 Infinity） */
export function nextCheckAt(v: PwView | null): number {
    if (!v) return Infinity;
    const next = v.people
        .filter((p) => p.selected)
        .flatMap((p) => p.sources)
        .map((x) => x.nextAt)
        .filter((n) => n > v.now);
    return next.length ? Math.min(...next) : Infinity;
}

/** 第一列的狀態 */
export function overallStatus(snap: PwSnapshot): { tone: Tone; text: string; sub: string } {
    if (snap.status === 'nobackend') return { tone: 'bad', text: '偵測程式沒有載入', sub: '' };
    const v = snap.view;
    if (!v) return snap.status === 'error' ? { tone: 'bad', text: '連不上偵測程式', sub: snap.error } : { tone: 'idle', text: '讀取中…', sub: '' };
    if (v.paused) return { tone: 'idle', text: '已暫停', sub: '按上面的「繼續偵測」鍵繼續' };
    const on = v.people.filter((p) => p.selected);
    if (on.length === 0) return { tone: 'idle', text: '還沒勾選要追蹤的人', sub: '' };
    const srcs = on.flatMap((p) => p.sources);
    const next = nextCheckAt(v);
    const sub = srcs.some((x) => x.state === 'reading') ? '讀取中…' : Number.isFinite(next) ? `下次 ${fmtClock(next)}` : '';
    const bad = srcs.filter((x) => x.state === 'err' || x.state === 'cool').length;
    if (bad > 0) return { tone: 'warn', text: `偵測中・${bad} 個平台讀不到`, sub };
    return { tone: 'live', text: `偵測中・追蹤 ${on.length} 人`, sub };
}

export function PostWatchPanel() {
    const snap = usePostWatch(true);
    const v = snap.view;
    const [tab, setTab] = useState<Tab>('today');
    const [msg, setMsg] = useState('');
    const [busy, setBusy] = useState(false);
    // 貼文上（或右上角的氣泡上）按「AI 解讀」但還沒設定：跳到追蹤名單，直接打開 AI 解讀的設定
    const [aiAsk, setAiAsk] = useState(false);
    const setupAi = useCallback(() => {
        setTab('people');
        setAiAsk(true);
        setMsg('先設定 AI 解讀：選一家 AI、貼上你自己的金鑰');
    }, []);
    useEffect(() => {
        if (takeAiSetupRequest()) setupAi(); // 氣泡上按的時候面板還沒開：打開後接著跳
        return onAiSetupRequest(setupAi);
    }, [setupAi]);
    // 第一次打開、還沒勾任何人：直接到追蹤名單
    const picked = useRef(false);
    useEffect(() => {
        if (picked.current || !v) return;
        picked.current = true;
        if (v.selected.length === 0 && snap.posts.length === 0) setTab('people');
    }, [v, snap.posts.length]);
    // 這次打開之前沒看過的標「新」（畫面開著時不會一下就消失）；看著「今日最新」2 秒後記成已讀（頂欄的數字歸零）
    const readLine = useRef<number | null>(null);
    if (readLine.current === null && snap.fed) readLine.current = snap.readKey;
    useEffect(() => {
        if (tab !== 'today' || snap.unread === 0) return;
        const t = setTimeout(markPostsRead, 2000);
        return () => clearTimeout(t);
    }, [tab, snap.unread]);
    useEffect(() => {
        if (!msg) return;
        const t = setTimeout(() => setMsg(''), 5000);
        return () => clearTimeout(t);
    }, [msg]);

    const st = overallStatus(snap);
    const selectedCount = v?.selected.length ?? 0;
    const run = async (job: () => Promise<string>, ok = '') => {
        setBusy(true);
        const m = await job();
        setBusy(false);
        setMsg(m || ok);
    };
    // 只列勾選中的人（取消勾選、刪掉的人不列）；分成今日最新、過去 24 小時
    const now = Date.now();
    const on = v ? new Set(v.selected) : null;
    const { today, recent } = splitPosts(on ? snap.posts.filter((p) => on.has(p.person)) : snap.posts, now);
    const todayUnread = today.filter((p) => p.key > snap.readKey).length;
    const line = readLine.current ?? Number.MAX_SAFE_INTEGER;
    // 用了 AI 解讀就不能再寫「未經解讀」
    const foot = v?.ai?.ready
        ? '轉貼公開貼文的原文與連結；AI 解讀、翻譯用你自己的金鑰產生，只供參考，不構成投資建議'
        : '只轉貼公開貼文的原文與連結，未經解讀，不構成投資建議';

    return (
        <div className={s.wrap}>
            <div className={s.top}>
                <span className={s.dot[st.tone]} />
                <span className={s.statusText}>{st.text}</span>
                <span className={s.statusSub}>{msg || st.sub}</span>
                <span className={s.spacer} />
                <button
                    type='button'
                    className={s.btn}
                    disabled={busy || !v || v.paused || selectedCount === 0}
                    title='馬上看一次勾選的人（同一個平台一分鐘內不重複看）'
                    onClick={() => void run(() => checkNow(), '開始檢查，有新貼文會出現在「今日最新」')}
                >
                    <RefreshCw className={c.icon.inline} /> 立即檢查
                </button>
                <button
                    type='button'
                    className={s.iconBtn}
                    disabled={busy || !v}
                    title={v?.paused ? '繼續偵測' : '暫停偵測（勾選照留）'}
                    aria-label={v?.paused ? '繼續偵測' : '暫停偵測'}
                    onClick={() => v && void run(() => setWatchPaused(!v.paused))}
                >
                    {v?.paused ? <Play className={c.icon.inline} /> : <Pause className={c.icon.inline} />}
                </button>
            </div>

            <div className={s.tabs} role='tablist'>
                <button
                    type='button'
                    role='tab'
                    aria-selected={tab === 'today'}
                    className={s.tab[tab === 'today' ? 'on' : 'off']}
                    title='開始追蹤之後偵測到的新貼文（今天的）'
                    onClick={() => setTab('today')}
                >
                    今日最新
                    {todayUnread > 0 ? <span className={s.count}>{todayUnread}</span> : today.length > 0 ? <span className={s.countMuted}>{today.length}</span> : null}
                </button>
                <button
                    type='button'
                    role='tab'
                    aria-selected={tab === 'recent'}
                    className={s.tab[tab === 'recent' ? 'on' : 'off']}
                    title='勾選之前就發了的、昨天的貼文（超過 24 小時的不列）'
                    onClick={() => setTab('recent')}
                >
                    過去 24 小時
                    {recent.length > 0 && <span className={s.countMuted}>{recent.length}</span>}
                </button>
                <button type='button' role='tab' aria-selected={tab === 'people'} className={s.tab[tab === 'people' ? 'on' : 'off']} onClick={() => setTab('people')}>
                    追蹤名單
                    {v && <span className={s.countMuted}>{`${selectedCount}/${v.people.length}`}</span>}
                </button>
            </div>

            {snap.status === 'nobackend' && (
                <div className={s.notice.bad}>偵測程式（contrib/post-watch）沒有在跑：先執行 node contrib/post-watch/server.mjs（或重開偵測程式），再重新整理。</div>
            )}

            {tab === 'people' ? (
                <People snap={snap} onMsg={setMsg} aiAsk={aiAsk} onAiAsked={() => setAiAsk(false)} />
            ) : (
                <Feed
                    key={tab}
                    kind={tab}
                    posts={tab === 'today' ? today : recent}
                    snap={snap}
                    now={now}
                    readLine={line}
                    recentCount={recent.length}
                    onGoPeople={() => setTab('people')}
                    onGoRecent={() => setTab('recent')}
                    onSetupAi={setupAi}
                />
            )}

            <div className={s.foot} title={foot}>
                {foot}
            </div>
        </div>
    );
}

function Feed({
    kind,
    posts,
    snap,
    now,
    readLine,
    recentCount,
    onGoPeople,
    onGoRecent,
    onSetupAi,
}: {
    kind: 'today' | 'recent';
    posts: PwPost[];
    snap: PwSnapshot;
    now: number;
    readLine: number;
    recentCount: number;
    onGoPeople: () => void;
    onGoRecent: () => void;
    onSetupAi: () => void;
}) {
    const v = snap.view;
    const [who, setWho] = useState('');
    const people = new Map<string, PwPerson>((v?.people ?? []).map((p) => [p.id, p]));
    const authors = [...new Set(posts.map((p) => p.person))];
    // 篩選按鈕上的篇數
    const countOf = new Map<string, number>();
    for (const p of posts) countOf.set(p.person, (countOf.get(p.person) ?? 0) + 1);
    const list = who && authors.includes(who) ? posts.filter((p) => p.person === who) : posts;

    if (posts.length === 0) {
        let body: ReactNode;
        if (v && v.selected.length === 0) {
            body = (
                <>
                    <span>還沒勾選要追蹤的人。勾選後，偵測到的新貼文會列在「今日最新」，也會送進通知中心。</span>
                    <button type='button' className={s.btn} onClick={onGoPeople}>
                        到追蹤名單勾選
                    </button>
                </>
            );
        } else if (kind === 'today') {
            const next = nextCheckAt(v);
            body = (
                <>
                    <span className={s.emptyTitle}>今天還沒有新貼文</span>
                    <span>
                        {v?.paused
                            ? '偵測暫停中，按上面的「繼續偵測」鍵繼續。'
                            : `偵測中${Number.isFinite(next) ? `，下次檢查 ${fmtClock(next)}` : ''}。有新貼文會自動出現在這裡，也會送進通知中心。`}
                    </span>
                    {recentCount > 0 && (
                        <button type='button' className={s.btn} onClick={onGoRecent}>
                            看過去 24 小時（{recentCount} 則）
                        </button>
                    )}
                </>
            );
        } else {
            const waiting = (v?.people ?? []).some((p) => p.selected && p.sources.some((x) => x.state === 'wait' || (x.state === 'reading' && !x.lastOk)));
            body = <span>{waiting ? '還沒讀完（剛勾選時要等一兩分鐘）。' : '過去 24 小時沒有其他貼文。'}</span>;
        }
        return (
            <div className={s.scroll}>
                <div className={s.empty}>{body}</div>
            </div>
        );
    }
    return (
        <>
            {authors.length > 1 && (
                <div className={s.filters}>
                    <button type='button' className={s.filterChip[who === '' ? 'on' : 'off']} onClick={() => setWho('')}>
                        全部<span className={s.chipCount}>{posts.length}</span>
                    </button>
                    {authors.map((id) => (
                        <button type='button' key={id} className={s.filterChip[who === id ? 'on' : 'off']} onClick={() => setWho(id)}>
                            {people.get(id)?.name ?? id}
                            <span className={s.chipCount}>{countOf.get(id) ?? 0}</span>
                        </button>
                    ))}
                </div>
            )}
            <div className={s.scroll}>
                {list.map((p) => (
                    <PostCard key={p.key} post={p} name={people.get(p.person)?.name ?? p.person} now={now} fresh={p.key > readLine && !p.initial} ai={v?.ai} onSetupAi={onSetupAi} />
                ))}
            </div>
        </>
    );
}

const LONG_CHARS = 220;
const LONG_LINES = 8;
// 翻好了的外文貼文：原文先收成 3 行（譯文就在下面），要看再展開
const SHORT_CHARS = 120;
const SHORT_LINES = 3;

export function PostCard({
    post,
    name,
    now,
    fresh,
    ai,
    onSetupAi,
}: {
    post: PwPost;
    name: string;
    now: number;
    fresh: boolean;
    ai?: PwAiView;
    /** 還沒設定 AI 時按「AI 解讀」：到設定（沒給就不放那顆按鈕） */
    onSetupAi?: () => void;
}) {
    const [open, setOpen] = useState(false);
    const hasText = post.text.trim().length > 0;
    const translated = post.tr?.state === 'done' && !!post.tr.text;
    const long = translated
        ? post.text.length > SHORT_CHARS || post.text.split('\n').length > SHORT_LINES
        : post.text.length > LONG_CHARS || post.text.split('\n').length > LONG_LINES;
    const clampCls = translated ? s.clampShort : s.clamp;
    const media = post.video ? (post.cover ? [post.cover] : []) : post.images;
    const links: { platform: PwPlatform; url: string }[] = [{ platform: post.platform, url: post.url }, ...post.also].filter((l) => !!l.url);
    return (
        <article className={`${s.card} ${fresh ? s.cardNew : ''} ${post.initial ? s.cardOld : ''}`}>
            <div className={s.cardHead}>
                <span className={s.avatar} style={{ background: avatarColor(post.person) }} aria-hidden='true'>
                    {initialOf(name)}
                </span>
                <span className={s.who}>{name}</span>
                {links.map((l, i) => (
                    <a
                        key={l.platform}
                        className={`${s.pf[l.platform]} ${i > 0 ? s.pfAlso : ''}`}
                        href={l.url}
                        target='_blank'
                        rel='noopener noreferrer'
                        title={`${i > 0 ? '也發在' : '發在'} ${PLATFORM_LABEL[l.platform]}（點一下打開原文）`}
                    >
                        {PLATFORM_LABEL[l.platform]}
                    </a>
                ))}
                {fresh && <span className={s.badge.fresh}>新</span>}
                {post.initial && (
                    <span className={s.badge.before} title='勾選這個人的時候已經發了的貼文，沒有通知'>
                        勾選前
                    </span>
                )}
                <span className={s.when} title={`發文 ${fmtFull(post.at)}\n偵測到 ${fmtFull(post.found)}`}>
                    {fmtWhen(post.at, now)}
                </span>
            </div>
            {hasText ? <div className={`${s.text} ${long && !open ? clampCls : ''}`}>{post.text}</div> : <div className={s.noText}>{emptyTextLabel(post)}</div>}
            {hasText && long && (
                <button type='button' className={s.more} onClick={() => setOpen(!open)}>
                    {open ? '收起' : translated ? '展開原文' : '展開全文'}
                </button>
            )}
            <TrBox post={post} ai={ai} onSetup={onSetupAi} />
            {media.length > 0 && (
                <div className={s.media}>
                    {media.map((u) => (
                        <Thumb key={u} src={u} href={post.url} video={post.video} />
                    ))}
                </div>
            )}
            {post.video && media.length === 0 && (
                <span className={s.videoChip}>
                    <Play className={c.icon.inline} /> 影片（到原文看）
                </span>
            )}
            <div className={s.links}>
                {links.map((l) => (
                    <div key={l.platform} className={s.linkRow}>
                        <span className={s.linkLabel}>{PLATFORM_LABEL[l.platform]}</span>
                        <a className={s.link} href={l.url} target='_blank' rel='noopener noreferrer' title={l.url}>
                            {l.url}
                        </a>
                    </div>
                ))}
            </div>
            <AiBox post={post} ai={ai} onSetup={onSetupAi} />
        </article>
    );
}

/**
 * 外文貼文的 AI 翻譯：翻好了的譯文（誰的哪個模型、以原文為準）、翻譯中、失敗的原因。
 * 外文、還沒翻的在原文下面放「翻譯成中文」（像臉書的「查看翻譯」）；還沒設定 AI 的按了到設定。
 * 舊版偵測程式（設定裡沒有 tr）、翻譯關掉、不是外文：不放按鈕。
 */
function TrBox({ post, ai, onSetup }: { post: PwPost; ai?: PwAiView; onSetup?: () => void }) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const [open, setOpen] = useState(false);
    const r = post.tr;
    const go = async () => {
        setBusy(true);
        setErr('');
        const e = await translatePost(post.key);
        setBusy(false);
        setErr(e);
    };
    if (r?.state === 'done' && r.text) {
        const who = ai?.providers.find((x) => x.id === r.provider)?.label ?? r.provider ?? '';
        const long = r.text.length > LONG_CHARS || r.text.split('\n').length > LONG_LINES;
        return (
            <div className={s.trBox}>
                <div className={s.trHead}>
                    <Languages className={c.icon.inline} /> AI 翻譯
                </div>
                <div className={`${s.trText} ${long && !open ? s.clamp : ''}`}>{r.text}</div>
                {long && (
                    <button type='button' className={s.more} onClick={() => setOpen(!open)}>
                        {open ? '收起' : '展開譯文'}
                    </button>
                )}
                <div className={s.aiFoot}>
                    {[who, r.model, r.note].filter(Boolean).join('・')}｜{TR_DISCLAIMER}
                </div>
            </div>
        );
    }
    if (r?.state === 'pending' || busy) return <div className={s.aiPending}>翻譯中…</div>;
    const failed = r?.state === 'error' ? `翻譯失敗：${r.error ?? ''}` : '';
    const can = !!ai && ai.tr !== undefined && ai.tr !== 'off' && post.text.trim().length > 0 && isForeign(post.text);
    const ready = !!ai?.ready;
    if (!can || (!ready && !onSetup)) {
        return failed || err ? (
            <div className={s.aiRow}>
                <span className={s.aiErr}>{err || failed}</span>
            </div>
        ) : null;
    }
    return (
        <div className={s.aiRow}>
            {failed && <span className={s.aiErr}>{failed}</span>}
            {err && <span className={s.aiErr}>{err}</span>}
            <button
                type='button'
                className={ready ? s.trBtn : s.trBtnIdle}
                title={ready ? '用你設定的 AI 把整篇翻成繁體中文' : '還沒設定：按了打開 AI 的設定，貼上你自己的 AI 金鑰'}
                onClick={ready ? () => void go() : onSetup}
            >
                <Languages className={c.icon.inline} /> {failed ? '再翻一次' : '翻譯成中文'}
            </button>
        </div>
    );
}

/** 貼文的 AI 解讀：解讀好了的內容（誰的哪個模型、不是投資建議）、解讀中、失敗的原因；設定好了按了就送，還沒設定的按了到設定 */
function AiBox({ post, ai, onSetup }: { post: PwPost; ai?: PwAiView; onSetup?: () => void }) {
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const r = post.ai;
    const hasText = post.text.trim().length > 0;
    const ready = !!ai?.ready;
    const go = async () => {
        setBusy(true);
        setErr('');
        const e = await explainPost(post.key);
        setBusy(false);
        setErr(e);
    };
    if (r?.state === 'done') {
        const who = ai?.providers.find((x) => x.id === r.provider)?.label ?? r.provider ?? '';
        return (
            <div className={s.aiBox}>
                <div className={s.aiHead}>
                    <Sparkles className={c.icon.inline} /> AI 解讀
                </div>
                <div className={s.aiText}>{r.text}</div>
                <div className={s.aiFoot}>
                    {[who, r.model, r.note].filter(Boolean).join('・')}｜{AI_DISCLAIMER}
                </div>
            </div>
        );
    }
    if (r?.state === 'pending' || busy) return <div className={s.aiPending}>AI 解讀中…</div>;
    if (!hasText) return null;
    // 還沒設定（新的偵測程式才有 ai）：放一顆灰的「AI 解讀」，按了到追蹤名單打開設定
    const setup = !ready && !!ai && !!onSetup;
    if (!ready && !setup && r?.state !== 'error' && !err) return null;
    return (
        <div className={s.aiRow}>
            {r?.state === 'error' && <span className={s.aiErr}>AI 解讀失敗：{r.error}</span>}
            {err && <span className={s.aiErr}>{err}</span>}
            {ready ? (
                <button type='button' className={s.aiBtn} onClick={() => void go()}>
                    <Sparkles className={c.icon.inline} /> {r?.state === 'error' ? '再試一次' : 'AI 解讀'}
                </button>
            ) : setup ? (
                <button type='button' className={s.aiBtnIdle} title='還沒設定：按了打開「AI 解讀」的設定，貼上你自己的 AI 金鑰' onClick={onSetup}>
                    <Sparkles className={c.icon.inline} /> AI 解讀
                </button>
            ) : null}
        </div>
    );
}

function Thumb({ src, href, video }: { src: string; href: string; video: boolean }) {
    const [bad, setBad] = useState(false);
    if (bad) return null;
    return (
        <a className={s.thumb} href={href} target='_blank' rel='noopener noreferrer' title='打開原文'>
            <img src={imageUrl(src)} alt='' loading='lazy' onError={() => setBad(true)} />
            {video && (
                <span className={s.play}>
                    <Play className={c.icon.inline} /> 影片
                </span>
            )}
        </a>
    );
}

// ── 追蹤名單 ──────────────────────────────────────────────────────────────────

interface Draft {
    id?: string;
    /** 改的是內建的人（表單標題、說明不一樣） */
    builtin?: boolean;
    name: string;
    intro: string;
    links: Partial<Record<PwPlatform, string>>;
}

const blankDraft = (): Draft => ({ name: '', intro: '', links: {} });
const draftOf = (p: PwPerson): Draft => ({
    id: p.id,
    builtin: p.builtin === true,
    name: p.name,
    intro: p.intro,
    links: Object.fromEntries(p.sources.map((x) => [x.platform, x.input ?? x.pageUrl])),
});

function People({ snap, onMsg, aiAsk, onAiAsked }: { snap: PwSnapshot; onMsg: (m: string) => void; aiAsk?: boolean; onAiAsked?: () => void }) {
    const v = snap.view;
    const [saving, setSaving] = useState(false);
    const [draft, setDraft] = useState<Draft | null>(null);
    const [confirmId, setConfirmId] = useState('');
    if (!v) return <div className={s.empty}>{snap.status === 'nobackend' ? '偵測程式沒有載入，名單讀不到。' : '讀取中…'}</div>;
    const toggle = async (id: string) => {
        if (saving) return;
        setSaving(true);
        const next = v.selected.includes(id) ? v.selected.filter((x) => x !== id) : [...v.selected, id];
        const err = await selectPeople(next);
        setSaving(false);
        onMsg(err || (next.includes(id) ? '已勾選：一兩分鐘內讀第一次，勾選前的貼文不通知' : '已取消勾選'));
    };
    const remove = async (p: PwPerson) => {
        setSaving(true);
        const err = await deletePerson(p.id);
        setSaving(false);
        setConfirmId('');
        onMsg(err || `已刪掉「${p.name}」`);
    };
    const reset = async (p: PwPerson) => {
        setSaving(true);
        const err = await resetPerson(p.id);
        setSaving(false);
        setConfirmId('');
        onMsg(err || `「${p.name}」已還原成內建的設定`);
    };
    const edit = (d: Draft | null) => {
        setDraft(d);
        setConfirmId('');
    };
    const done = (name: string, added: boolean) => {
        setDraft(null);
        onMsg(added ? `已加入「${name}」：一兩分鐘內讀第一次，加入前的貼文不通知` : `已儲存「${name}」`);
    };
    const platforms = v.platforms ?? [];
    const canAdd = platforms.length > 0;
    const full = !!v.custom && v.custom.count >= v.custom.max;
    const now = Date.now();
    return (
        <div className={s.scroll}>
            <Settings snap={snap} onMsg={onMsg} />
            <AiSettings snap={snap} onMsg={onMsg} ask={aiAsk} onAsked={onAiAsked} />
            {draft && !draft.id ? (
                <PersonForm draft={draft} platforms={platforms} onDone={done} onCancel={() => edit(null)} />
            ) : (
                <div className={s.addRow}>
                    <button type='button' className={s.addBtn} disabled={!canAdd || full || saving} onClick={() => edit(blankDraft())}>
                        <Plus className={c.icon.inline} /> 新增追蹤的人
                    </button>
                    {!canAdd ? <span className={s.addNote}>{OLD_BACKEND_MSG}</span> : full ? <span className={s.addNote}>自己新增的最多 {v.custom?.max} 位</span> : null}
                </div>
            )}
            {groupPeople(v.people).map((g, _i, all) => (
                <Fragment key={`g-${g.title}`}>
                    {all.length > 1 && (
                        <div className={s.groupTitle}>
                            {g.title}
                            <span className={s.groupCount}>
                                勾了 {g.people.filter((p) => p.selected).length}／{g.people.length}
                            </span>
                        </div>
                    )}
                    {g.people.map((p) =>
                draft?.id === p.id ? (
                    <PersonForm key={p.id} draft={draft} platforms={platforms} onDone={done} onCancel={() => edit(null)} />
                ) : (
                    <div key={p.id} className={`${s.person} ${p.selected ? '' : s.personOff}`}>
                        <input type='checkbox' className={c.checkbox} checked={p.selected} disabled={saving} onChange={() => void toggle(p.id)} aria-label={`追蹤 ${p.name}`} />
                        <span className={s.avatar} style={{ background: avatarColor(p.id) }} aria-hidden='true'>
                            {initialOf(p.name)}
                        </span>
                        <span className={s.personName}>
                            <span className={s.personNameText} onClick={() => void toggle(p.id)}>
                                {p.name}
                            </span>
                            {p.custom && <span className={s.tagCustom}>自己新增</span>}
                            {p.edited && (
                                <span className={s.tagCustom} title='這位內建的人你改過（名字、備註或平台），按「還原」回到內建的設定'>
                                    改過
                                </span>
                            )}
                            {(p.custom || p.builtin) && (
                                <span className={s.personActions}>
                                    <button
                                        type='button'
                                        className={s.textBtn}
                                        disabled={saving}
                                        onClick={() => edit(draftOf(p))}
                                        title={p.custom ? undefined : '加平台（例如 X）、改名字或備註'}
                                    >
                                        修改
                                    </button>
                                    {p.custom ? (
                                        <button type='button' className={s.textBtnDanger} disabled={saving} onClick={() => setConfirmId(p.id)}>
                                            刪除
                                        </button>
                                    ) : p.edited ? (
                                        <button type='button' className={s.textBtn} disabled={saving} onClick={() => setConfirmId(`reset:${p.id}`)}>
                                            還原
                                        </button>
                                    ) : null}
                                </span>
                            )}
                        </span>
                        {p.intro && <span className={s.intro}>{p.intro}</span>}
                        {confirmId === `reset:${p.id}` && (
                            <div className={s.confirm}>
                                <span>把「{p.name}」還原成內建的設定？你加的平台會拿掉，那些平台的貼文也會從列表拿掉。</span>
                                <button type='button' className={s.dangerBtn} disabled={saving} onClick={() => void reset(p)}>
                                    還原
                                </button>
                                <button type='button' className={s.btn} disabled={saving} onClick={() => setConfirmId('')}>
                                    取消
                                </button>
                            </div>
                        )}
                        {confirmId === p.id && (
                            <div className={s.confirm}>
                                <span>確定刪掉「{p.name}」？這個人的貼文會一起從列表拿掉。</span>
                                <button type='button' className={s.dangerBtn} disabled={saving} onClick={() => void remove(p)}>
                                    刪除
                                </button>
                                <button type='button' className={s.btn} disabled={saving} onClick={() => setConfirmId('')}>
                                    取消
                                </button>
                            </div>
                        )}
                        {p.selected ? (
                            <div className={s.sources}>
                                {p.sources.map((src) => {
                                    const line = sourceStateText(src, now);
                                    return (
                                        <div key={src.platform} className={s.sourceRow}>
                                            <span className={s.pf[src.platform]}>{src.label}</span>
                                            <span className={s.sdot[src.state]} />
                                            <span className={`${s.sourceText} ${src.state === 'err' ? s.sourceTextBad : ''}`} title={line}>
                                                {line}
                                            </span>
                                            <a className={s.open} href={src.pageUrl} target='_blank' rel='noopener noreferrer' title={`打開 ${src.label} 頁面`}>
                                                <ExternalLink className={c.icon.inline} />
                                            </a>
                                        </div>
                                    );
                                })}
                            </div>
                        ) : (
                            // 沒勾的只列平台（點了開那個平台的頁面），勾了才列每個平台的狀態
                            <div className={s.sourceChips}>
                                {p.sources.map((src) => (
                                    <a
                                        key={src.platform}
                                        className={`${s.pf[src.platform]} ${s.chipLink}`}
                                        href={src.pageUrl}
                                        target='_blank'
                                        rel='noopener noreferrer'
                                        title={`打開 ${src.label} 頁面`}
                                    >
                                        {src.label}
                                    </a>
                                ))}
                            </div>
                        )}
                    </div>
                ),
                    )}
                </Fragment>
            ))}
            <div className={s.help}>
                只讀各平台公開的頁面，不登入任何帳號、不用註冊。偵測在這台電腦的偵測程式（contrib/post-watch）裡跑：網頁關掉也照常偵測，偵測程式關掉就停，再開時補看 24 小時內的。
                <br />
                多久看一次照上面的「偵測間隔」，實際會再晚幾秒到幾十秒；追蹤的人多時同一個平台要排隊，會自動拉長。平台要求登入或說讀太快時，那個平台會先停一陣子。影片內容、圖片上的字、限時動態、留言讀不到。
            </div>
        </div>
    );
}

/** 追蹤名單最上面的設定：偵測間隔（偵測程式多久去讀一次）、新貼文要不要跳出提示 */
function Settings({ snap, onMsg }: { snap: PwSnapshot; onMsg: (m: string) => void }) {
    const v = snap.view;
    const [busy, setBusy] = useState(false);
    if (!v) return null;
    const iv = v.interval;
    const choices = iv?.choices?.length ? iv.choices : [5, 10, 15, 30, 60];
    const dense = Math.min(...choices);
    // 寫勾選的人用到的平台（沒勾人就三個都寫）
    const used = [...new Set(v.people.filter((p) => p.selected).flatMap((p) => p.sources.map((x) => x.platform)))];
    const change = async (raw: string) => {
        const value: PwIntervalValue = raw === 'auto' ? 'auto' : Number(raw);
        setBusy(true);
        const err = await setWatchInterval(value);
        setBusy(false);
        onMsg(err || `偵測間隔改成${value === 'auto' ? '自動' : `每 ${value} 分鐘`}`);
    };
    return (
        <div className={s.settings}>
            <label className={s.setRow}>
                <span className={s.setLabel}>偵測間隔</span>
                <select className={s.select} value={iv ? String(iv.value) : 'auto'} disabled={!iv || busy} onChange={(e) => void change(e.target.value)}>
                    <option value='auto'>自動（建議）</option>
                    {choices.map((n) => (
                        <option key={n} value={String(n)}>
                            {n === dense ? `每 ${n} 分鐘（越密越容易被擋）` : `每 ${n} 分鐘`}
                        </option>
                    ))}
                </select>
            </label>
            {iv ? (
                <>
                    <div className={s.setNote}>
                        {iv.value === 'auto' ? `自動：${iv.autoText}。` : ''}
                        {paceText(iv, used)}。
                    </div>
                    {iv.value === dense && <div className={s.setWarn}>越密越容易被平台暫時擋住：被擋時那個平台先停 15 分鐘起、最久 6 小時，反而更久看不到。</div>}
                    {typeof iv.value === 'number' && iv.value >= 30 && (
                        <div className={s.setNote}>間隔越長，兩次檢查之間連發好幾篇時，比較早的可能漏掉（臉書首頁一次只看得到最新一篇）。</div>
                    )}
                </>
            ) : (
                <div className={s.setWarn}>{OLD_BACKEND_INTERVAL_MSG}</div>
            )}
            <label className={s.setCheck}>
                <input type='checkbox' className={c.checkbox} checked={snap.popup} onChange={(e) => setPopup(e.target.checked)} />
                新貼文在右上角跳氣泡（面板沒開也會跳；不勾也會記在通知中心）
            </label>
            <label className={s.setRow}>
                <span className={s.setLabel}>氣泡</span>
                <select
                    className={s.select}
                    value={String(snap.bubbleTtl)}
                    disabled={!snap.popup}
                    title='滑鼠停在氣泡上時先不消失；AI 解讀中的等解讀好了才開始算'
                    onChange={(e) => {
                        const sec = Number(e.target.value);
                        setBubbleTtl(sec);
                        onMsg(`氣泡改成${bubbleTtlLabel(sec)}`);
                    }}
                >
                    {BUBBLE_TTL_CHOICES.map((n) => (
                        <option key={n} value={String(n)}>
                            {bubbleTtlLabel(n)}
                        </option>
                    ))}
                </select>
                <button
                    type='button'
                    className={s.btn}
                    title='用勾選中的人最新那篇，在右上角跳一個氣泡看看'
                    onClick={() => onMsg(previewBubble() ? `右上角跳了一則（最新那篇），${snap.bubbleTtl > 0 ? bubbleTtlLabel(snap.bubbleTtl) : '看完按 X 關掉'}` : '還沒有貼文可以試跳')}
                >
                    試跳一則
                </button>
            </label>
            {snap.popup && snap.bubbleTtl > 0 && <div className={s.setNote}>滑鼠停在氣泡上時先不消失；AI 解讀中的，等解讀好了才開始算。</div>}
        </div>
    );
}

/** AI 解讀（選用）：選一家 AI、貼上自己的金鑰、選模型；平常收起來，只寫一行狀態 */
function AiSettings({ snap, onMsg, ask, onAsked }: { snap: PwSnapshot; onMsg: (m: string) => void; ask?: boolean; onAsked?: () => void }) {
    const ai = snap.view?.ai;
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<PwAiInput | null>(null);
    const [key, setKey] = useState('');
    const [models, setModels] = useState<string[]>([]);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [note, setNote] = useState('');
    const [busy, setBusy] = useState(false);
    const [confirmDel, setConfirmDel] = useState(false);
    // 從貼文上的「AI 解讀」過來：直接打開（打開後就清掉，之後回到這一頁不會自己打開）
    useEffect(() => {
        if (!ask) return;
        setOpen(true);
        onAsked?.();
    }, [ask, onAsked]);
    if (!snap.view) return null;
    if (!ai) {
        return (
            <div className={s.settings}>
                <span className={s.setLabel}>AI 解讀</span>
                <div className={s.setWarn}>{OLD_BACKEND_AI_MSG}</div>
            </div>
        );
    }
    const d: PwAiInput = draft ?? {
        provider: ai.provider || ai.providers[0]?.id || '',
        model: ai.model,
        baseUrl: ai.baseUrl,
        auto: ai.auto,
        tr: ai.tr,
        images: ai.images,
        dailyMax: ai.dailyMax,
        prompt: ai.prompt,
    };
    // 舊版偵測程式沒有翻譯：設定裡不放那一格
    const hasTr = ai.tr !== undefined;
    const prov = ai.providers.find((x) => x.id === d.provider);
    const sameEndpoint = d.provider === ai.provider && (d.baseUrl ?? '').replace(/\/+$/, '') === ai.baseUrl;
    const keySaved = ai.hasKey && sameEndpoint;
    const set = (patch: Partial<PwAiInput>) => {
        setDraft({ ...d, ...patch });
        setErrors({});
    };
    const close = () => {
        setOpen(false);
        setDraft(null);
        setKey('');
        setErrors({});
        setNote('');
        setModels([]);
        setConfirmDel(false);
    };
    const readModels = async () => {
        setBusy(true);
        setNote('');
        const r = await listAiModels({ provider: d.provider, baseUrl: d.baseUrl, key: key.trim() || undefined });
        setBusy(false);
        if (!r.ok || !r.models) {
            setErrors({ model: r.error || '讀不到' });
            return;
        }
        setModels(r.models);
        setErrors({});
        if (!d.model && prov?.model && r.models.includes(prov.model)) set({ model: prov.model });
        setNote(`金鑰可以用，讀到 ${r.models.length} 個模型：點「模型」那一格選一個`);
    };
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const r = await saveAiSettings({ ...d, key: key.trim() || undefined });
        setBusy(false);
        if (!r.ok) {
            setErrors(r.errors ?? { _: r.error || '存不起來' });
            return;
        }
        onMsg(r.keyCleared ? '已儲存：換了 AI 公司或網址，原本的金鑰已清掉，請貼這一家的金鑰' : '已儲存 AI 解讀的設定');
        close();
    };
    const removeKey = async () => {
        setBusy(true);
        const err = await deleteAiKey();
        setBusy(false);
        setConfirmDel(false);
        onMsg(err || (hasTr ? '已刪掉 AI 金鑰，自動解讀、自動翻譯也關掉了' : '已刪掉 AI 金鑰，自動解讀也關掉了'));
    };
    const label = ai.providers.find((x) => x.id === ai.provider)?.label ?? '';
    const trNote = ai.tr === 'auto' ? '・外文自動翻譯' : ai.tr === 'manual' ? '・外文按了才翻譯' : '';
    return (
        <div className={s.settings}>
            <div className={s.setRow}>
                <span className={s.setLabel}>{hasTr ? 'AI 解讀／翻譯' : 'AI 解讀'}</span>
                <span className={s.setNote}>
                    {ai.ready
                        ? `${label}・${ai.model}${ai.auto ? '・新貼文自動解讀' : '・按了才解讀'}${trNote}${ai.images ? '・看附圖' : ''}；今天 ${ai.usedToday}／${ai.dailyMax} 次`
                        : hasTr
                          ? '選用：用你自己的 AI 金鑰，幫貼文寫重點、把外文翻成中文'
                          : '選用：用你自己的 AI 金鑰，幫貼文寫重點'}
                </span>
                <button type='button' className={open ? s.textBtn : s.aiSetBtn} onClick={() => (open ? close() : setOpen(true))}>
                    {open ? '收起' : '設定AI API'}
                </button>
            </div>
            {open && (
                <form className={s.form} onSubmit={(e) => void submit(e)}>
                    <div className={s.formHelp}>
                        只把貼文的文字送到你選的 AI 公司；金鑰加密存在這台電腦，畫面上不會再顯示。解讀只整理原文，不給買賣建議
                        {hasTr ? '；翻譯只翻原文，不加評論' : ''}。費用照那一家 AI 的價格算在你的帳號。
                    </div>
                    <Field label='AI 公司' error={errors.provider}>
                        <select className={s.select} value={d.provider} disabled={busy} onChange={(e) => set({ provider: e.target.value, model: '', baseUrl: '' })}>
                            {!d.provider && <option value=''>選一家</option>}
                            {ai.providers.map((x) => (
                                <option key={x.id} value={x.id}>
                                    {x.label}
                                </option>
                            ))}
                        </select>
                    </Field>
                    {prov?.needsBase && (
                        <Field label='網址' error={errors.baseUrl}>
                            <input className={s.input} value={d.baseUrl ?? ''} placeholder='https://api.example.com/v1' onChange={(e) => set({ baseUrl: e.target.value })} />
                        </Field>
                    )}
                    <Field label='金鑰' error={errors.key}>
                        <input
                            className={s.input}
                            type='password'
                            autoComplete='off'
                            value={key}
                            placeholder={keySaved ? `已存（…${ai.keyTail}）：要換才貼新的` : '貼上這家 AI 的 API 金鑰'}
                            onChange={(e) => {
                                setKey(e.target.value);
                                setErrors({});
                            }}
                        />
                    </Field>
                    {ai.hasKey && !sameEndpoint && <div className={s.setWarn}>換了 AI 公司或網址：存著的金鑰會清掉，請貼這一家的金鑰。</div>}
                    <Field label='模型' error={errors.model}>
                        <input className={s.input} list='pw-ai-models' value={d.model} placeholder={prov?.model || '按「讀取可用的模型」再選一個'} onChange={(e) => set({ model: e.target.value })} />
                        <datalist id='pw-ai-models'>
                            {models.map((m) => (
                                <option key={m} value={m} />
                            ))}
                        </datalist>
                    </Field>
                    <div className={s.addRow}>
                        <button type='button' className={s.btn} disabled={busy || (!key.trim() && !keySaved)} onClick={() => void readModels()}>
                            讀取可用的模型（順便確認金鑰）
                        </button>
                        {note && <span className={s.addNote}>{note}</span>}
                    </div>
                    <label className={s.setCheck}>
                        <input type='checkbox' className={c.checkbox} checked={d.auto} onChange={(e) => set({ auto: e.target.checked })} />
                        新貼文自動解讀（不勾就是在貼文上按「AI 解讀」才送；會用掉你的 AI 額度）
                    </label>
                    {ai.images !== undefined && (
                        <label className={s.setCheck}>
                            <input type='checkbox' className={c.checkbox} checked={d.images !== false} onChange={(e) => set({ images: e.target.checked })} />
                            解讀時一起看貼文附圖（最多 2 張：報價截圖、圖上的字也看得懂；會多用一些 AI 額度，DeepSeek 不收圖）
                        </label>
                    )}
                    {hasTr && (
                        <Field label='外文翻譯' error={errors.tr}>
                            <select className={s.select} value={d.tr ?? 'manual'} disabled={busy} onChange={(e) => set({ tr: e.target.value as PwTrMode })}>
                                <option value='manual'>按了才翻譯（外文貼文下面多一個「翻譯成中文」）</option>
                                <option value='auto'>新貼文是外文就自動翻譯（會用掉你的 AI 額度）</option>
                                <option value='off'>不翻譯</option>
                            </select>
                        </Field>
                    )}
                    <Field label='每天最多' error={errors.dailyMax}>
                        <input className={s.input} inputMode='numeric' value={d.dailyMax} onChange={(e) => set({ dailyMax: Number(e.target.value.replace(/\D/g, '')) || 0 })} />
                        <span className={s.setNote}>
                            {hasTr ? `次（解讀、翻譯、自動的都算；今天已經 ${ai.usedToday} 次）` : `次（自動的也算；今天已經 ${ai.usedToday} 次）`}
                        </span>
                    </Field>
                    <Field label='解讀格式（選填）' error={errors.prompt}>
                        <textarea className={s.input} rows={4} value={d.prompt} placeholder={ai.defaultPrompt} onChange={(e) => set({ prompt: e.target.value })} />
                    </Field>
                    <div className={s.setNote}>空白＝用上面灰字那個格式。不管怎麼寫，解讀都只整理原文，不給買賣建議、不預測漲跌。</div>
                    {errors._ && <div className={s.formErr}>{errors._}</div>}
                    <div className={s.formBtns}>
                        <button type='submit' className={s.btnPrimary} disabled={busy}>
                            儲存
                        </button>
                        <button type='button' className={s.btn} disabled={busy} onClick={close}>
                            取消
                        </button>
                        {ai.hasKey &&
                            (confirmDel ? (
                                <span className={s.confirm}>
                                    <span>確定刪掉存著的金鑰？</span>
                                    <button type='button' className={s.dangerBtn} disabled={busy} onClick={() => void removeKey()}>
                                        刪除
                                    </button>
                                    <button type='button' className={s.btn} disabled={busy} onClick={() => setConfirmDel(false)}>
                                        取消
                                    </button>
                                </span>
                            ) : (
                                <button type='button' className={s.textBtnDanger} disabled={busy} onClick={() => setConfirmDel(true)}>
                                    刪除金鑰
                                </button>
                            ))}
                    </div>
                </form>
            )}
        </div>
    );
}

function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
    return (
        <label className={s.field}>
            <span className={s.fieldLabel}>{label}</span>
            {children}
            {error && <span className={s.fieldErr}>{error}</span>}
        </label>
    );
}

/** 新增／修改追蹤的人：名字＋各平台（網址或 @帳號，至少一個）＋備註；檢查在偵測程式那邊做，錯誤寫在那一格下面 */
function PersonForm({ draft, platforms, onDone, onCancel }: { draft: Draft; platforms: PwPlatformInfo[]; onDone: (name: string, added: boolean) => void; onCancel: () => void }) {
    const [d, setD] = useState<Draft>(draft);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    const editing = !!draft.id;
    const set = (patch: Partial<Draft>, field: string) => {
        setD((x) => ({ ...x, ...patch }));
        if (errors[field] || errors._) setErrors((e) => ({ ...e, [field]: '', _: '' }));
    };
    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        const r = await savePerson({ id: d.id, name: d.name, intro: d.intro, links: d.links });
        setBusy(false);
        if (r.ok) onDone(d.name.trim(), !editing);
        else setErrors(r.errors ?? { _: r.error || '存不了，再試一次' });
    };
    return (
        <form className={s.form} onSubmit={(e) => void submit(e)}>
            <div className={s.formTitle}>{editing ? `修改「${draft.name}」${draft.builtin ? '（內建）' : ''}` : '新增追蹤的人'}</div>
            <Field label='名字' error={errors.name}>
                <input className={s.input} value={d.name} maxLength={20} placeholder='例如：某某老師' onChange={(e) => set({ name: e.target.value }, 'name')} />
            </Field>
            {platforms.map((pf) => (
                <Field key={pf.id} label={pf.label} error={errors[pf.id]}>
                    <input
                        className={s.input}
                        value={d.links[pf.id] ?? ''}
                        placeholder={pf.placeholder}
                        spellCheck={false}
                        autoComplete='off'
                        onChange={(e) => set({ links: { ...d.links, [pf.id]: e.target.value } }, pf.id)}
                    />
                </Field>
            ))}
            <Field label='備註' error={errors.intro}>
                <input className={s.input} value={d.intro} maxLength={40} placeholder='選填，例如：常在盤中發文' onChange={(e) => set({ intro: e.target.value }, 'intro')} />
            </Field>
            {errors._ && <div className={s.formErr}>{errors._}</div>}
            {draft.builtin && <div className={s.formHelp}>內建的人可以加平台（例如之後開了 X）、改名字或備註；改了以後名單上標「改過」，隨時可以按「還原」回到內建的設定。</div>}
            <div className={s.formHelp}>至少填一個平台。只讀得到公開的內容：FB 要是粉絲專頁或公開的個人頁，Threads、IG、X 要是公開帳號；社團、私人帳號讀不到。X 沒登入只看得到最新幾篇，不含回覆。</div>
            <div className={s.formBtns}>
                <button type='submit' className={s.btnPrimary} disabled={busy}>
                    {busy ? '儲存中…' : editing ? '儲存' : '加入並開始追蹤'}
                </button>
                <button type='button' className={s.btn} disabled={busy} onClick={onCancel}>
                    取消
                </button>
            </div>
        </form>
    );
}

// ── 右上角的新貼文氣泡 ──

/** 氣泡裡的本文：翻好了的外文貼文放譯文（標「譯」），不然放原文；沒有文字寫附了什麼 */
function bubbleBody(p: PwPost): { text: string; tr: boolean } {
    if (p.tr?.state === 'done' && p.tr.text) return { text: snippet(p.tr.text, 140), tr: true };
    if (p.text.trim()) return { text: snippet(p.text, 140), tr: false };
    return { text: emptyTextLabel(p), tr: false };
}

/** AI 解讀的每一行：「重點：…」這種短標題加粗（格式可以自己改，看不出標題就照原樣） */
function aiLines(text: string): ReactNode[] {
    return text.split('\n').map((line, i) => {
        const m = /^([^：:\s]{1,8})[：:](.*)$/.exec(line);
        return (
            <Fragment key={i}>
                {i > 0 && '\n'}
                {m ? (
                    <>
                        <b className={s.bubbleAiLabel}>{m[1]}：</b>
                        {m[2]}
                    </>
                ) : (
                    line
                )}
            </Fragment>
        );
    });
}

/** AI 解讀在氣泡裡大約幾行（全形字算 1、半形算 0.55，一行大約 27 個全形字）：超過 6 行先收起來，按「看完整解讀」展開 */
const BUBBLE_AI_LINES = 6;
function visualLines(text: string): number {
    return text.split('\n').reduce((n, line) => {
        const w = Array.from(line).reduce((a, ch) => a + ((ch.codePointAt(0) ?? 0) > 0x2e7f ? 1 : 0.55), 0);
        return n + Math.max(1, Math.ceil(w / 27));
    }, 0);
}

/**
 * 氣泡裡的 AI 解讀：好了放解讀（空行壓掉、最多 6 行、可以展開、哪家哪個模型＋不是投資建議）；
 * 解讀中寫「好了會直接出現在這裡」；失敗、中斷了放「再試一次」；今天的次數用完寫出來；
 * 沒開自動解讀的放「AI 解讀」按鈕；還沒設定的放灰的「設定 AI 解讀」（到面板的設定）；舊版偵測程式（沒有 AI）不放。
 */
function BubbleAi({ post, ai, now, onSetupAi }: { post: PwPost; ai?: PwAiView; now: number; onSetupAi: () => void }) {
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [err, setErr] = useState('');
    const r = post.ai;
    const go = async () => {
        setBusy(true);
        setErr('');
        const e = await explainPost(post.key);
        setBusy(false);
        setErr(e);
    };
    if (r?.state === 'done' && r.text) {
        const text = r.text.replace(/\n\s*\n/g, '\n').trim();
        const long = visualLines(text) > BUBBLE_AI_LINES;
        // 地方小：「Claude（Anthropic）」只寫「Claude」，後面接模型名
        const who = (ai?.providers.find((x) => x.id === r.provider)?.label ?? r.provider ?? '').replace(/（[^）]*）$/, '');
        return (
            <div className={s.bubbleAi}>
                <div className={s.bubbleAiHead}>
                    <Sparkles className={c.icon.inline} aria-hidden='true' /> AI 解讀
                </div>
                <div className={`${s.bubbleAiText} ${long && !open ? s.bubbleAiClamp : ''}`}>{aiLines(text)}</div>
                {long && (
                    <button type='button' className={s.bubbleLink} aria-expanded={open} onClick={() => setOpen(!open)}>
                        {open ? '收起' : '看完整解讀'}
                    </button>
                )}
                <div className={s.bubbleAiFoot}>
                    {[who, r.model, r.note].filter(Boolean).join('・')}｜{AI_DISCLAIMER_SHORT}
                </div>
            </div>
        );
    }
    const stale = r?.state === 'pending' && now - r.at >= AI_STALE_MS;
    if ((r?.state === 'pending' && !stale) || busy) {
        return (
            <div className={s.bubbleAiWait}>
                <Sparkles className={c.icon.inline} aria-hidden='true' /> AI 解讀中…好了會直接出現在這裡
            </div>
        );
    }
    if (!ai || !post.text.trim()) return null;
    if (!ai.ready) {
        return (
            <div className={s.bubbleAiRow}>
                <button type='button' className={s.bubbleAiIdle} title='還沒設定：按了打開名人發文面板的「AI 解讀」設定，貼上你自己的 AI 金鑰' onClick={onSetupAi}>
                    <Sparkles className={c.icon.inline} aria-hidden='true' /> 設定 AI 解讀
                </button>
            </div>
        );
    }
    const capped = !r && ai.usedToday >= ai.dailyMax;
    return (
        <div className={s.bubbleAiRow}>
            {r?.state === 'error' && <span className={s.bubbleAiErr}>AI 解讀失敗：{r.error}</span>}
            {stale && <span className={s.bubbleAiErr}>AI 解讀沒有回來（可能中斷了）</span>}
            {err && <span className={s.bubbleAiErr}>{err}</span>}
            {capped ? (
                <span className={s.bubbleAiNote}>今天的 AI 次數用完了（{ai.dailyMax} 次），可以在設定調高</span>
            ) : (
                <button type='button' className={s.bubbleAiBtn} onClick={() => void go()}>
                    <Sparkles className={c.icon.inline} aria-hidden='true' /> {r ? '再試一次' : 'AI 解讀'}
                </button>
            )}
        </div>
    );
}

/**
 * 氣泡本體（不含掛到畫面最上層那一層，測試直接畫這個）：新的在最上面，最多疊 show 個（預設 BUBBLE_SHOW），其餘寫「還有幾則」；
 * 每個都要按 X 才關（設了幾秒後自己消失的照時間收），兩個以上多一顆「全部關閉」。有 AI 解讀（或正在解讀）的，原文收成 2 行、下面放解讀。
 * onHover：滑鼠進出整疊氣泡（停在上面時先不自己消失）。
 */
export function BubbleStack({
    posts,
    nameOf,
    now,
    onOpen,
    ai,
    onSetupAi = onOpen,
    show = PW_POLL.BUBBLE_SHOW,
    onHover,
}: {
    posts: PwPost[];
    nameOf: (id: string) => string;
    now: number;
    onOpen: () => void;
    ai?: PwAiView;
    onSetupAi?: () => void;
    show?: number;
    onHover?: (on: boolean) => void;
}) {
    const shown = posts.slice(0, Math.max(1, show));
    const more = posts.length - shown.length;
    return (
        <div className={s.bubbleStack} role='region' aria-label='名人發文的新貼文' onMouseEnter={() => onHover?.(true)} onMouseLeave={() => onHover?.(false)}>
            {shown.map((p) => {
                const name = nameOf(p.person);
                const body = bubbleBody(p);
                const withAi = p.ai?.state === 'done' || p.ai?.state === 'pending';
                const also = p.also.map((a) => PLATFORM_LABEL[a.platform] ?? a.platform);
                // 一行寫完「誰 在哪裡發文・多久前 X」：平台用文字寫，不用小方框（X 的方框會被當成關閉鈕）
                const where = `在 ${PLATFORM_LABEL[p.platform] ?? p.platform} 發文${also.length > 0 ? `（${also.join('、')} 也有）` : ''}`;
                return (
                    <section key={p.key} className={s.bubble} aria-label={`名人發文：${name} 在 ${platformLine(p)} 發文`}>
                        <div className={s.bubbleHead}>
                            <span className={s.bubbleAvatar} style={{ background: avatarColor(p.person) }} aria-hidden='true'>
                                {initialOf(name)}
                            </span>
                            <span className={s.bubbleName}>{name}</span>
                            <span className={s.bubbleWhere} title={where}>
                                {where}
                            </span>
                            <span className={s.bubbleWhen} title={`發文 ${fmtFull(p.at)}\n偵測到 ${fmtFull(p.found)}`}>
                                {fmtAgo(p.at, now)}
                            </span>
                            <button type='button' className={s.bubbleClose} title='關閉這則' aria-label={`關閉 ${name} 這則`} onClick={() => closeBubble(p.key)}>
                                <X className={c.icon.inline} />
                            </button>
                        </div>
                        <div className={withAi ? s.bubbleTextShort : s.bubbleText}>
                            {body.tr && (
                                <span className={s.bubbleTr} title='AI 翻譯；以原文為準'>
                                    譯
                                </span>
                            )}
                            {body.text}
                        </div>
                        <BubbleAi post={p} ai={ai} now={now} onSetupAi={onSetupAi} />
                        <div className={s.bubbleActions}>
                            <a className={s.bubbleBtnMain} href={p.url} target='_blank' rel='noopener noreferrer' title={p.url}>
                                看原文 <ExternalLink className={c.icon.inline} />
                            </a>
                            <button type='button' className={s.bubbleBtn} onClick={onOpen}>
                                在面板看
                            </button>
                            <span className={s.bubbleSrc}>
                                <Megaphone className={c.icon.inline} aria-hidden='true' />
                                名人發文
                            </span>
                        </div>
                    </section>
                );
            })}
            {posts.length > 1 && (
                <div className={s.bubbleFoot}>
                    <span className={s.bubbleMore}>{more > 0 ? `還有 ${more} 則（關掉上面的就會出來）` : `共 ${posts.length} 則`}</span>
                    <button type='button' className={s.bubbleBtn} onClick={closeAllBubbles}>
                        全部關閉
                    </button>
                </div>
            )}
        </div>
    );
}

// 視窗高度：矮的螢幕少疊幾個，「全部關閉」才不會掉出畫面外
const subscribeResize = (l: () => void) => {
    if (typeof window === 'undefined') return () => {};
    window.addEventListener('resize', l);
    return () => window.removeEventListener('resize', l);
};
const viewportHeight = () => (typeof window === 'undefined' ? 1080 : window.innerHeight);
/** 一次疊幾個：有 AI 解讀的一個大約 280px 高 */
export const bubbleShowFor = (height: number) => (height >= 980 ? PW_POLL.BUBBLE_SHOW : height >= 700 ? 2 : 1);

/** 滑鼠離開氣泡後，時間已經到的再留這麼久才收（不會一移開就不見） */
const BUBBLE_LEAVE_GRACE_MS = 3000;

/**
 * 右上角的新貼文氣泡：跟著頂欄標籤一直掛著（面板沒開也會跳），畫在整個畫面最上層。
 * 預設不會自己消失、要按 X 才關；設了「幾秒後自己消失」的照時間收（滑鼠停在上面時先不收）。
 * 大小跟著「通知大小」設定（跟一般的跳出提示一樣）。
 */
export function PostWatchBubbles({ onOpen }: { onOpen: () => void }) {
    const snap = usePostWatch(false);
    const scale = useToastScale();
    const height = useSyncExternalStore(subscribeResize, viewportHeight, viewportHeight);
    const posts = bubblePosts(snap);
    const has = posts.length > 0;
    const [, setTick] = useState(0);
    const [hover, setHover] = useState(false);
    const graceUntil = useRef(0);
    useEffect(() => {
        // 「幾分鐘前」每 30 秒更新一次
        if (!has) return undefined;
        const t = setInterval(() => setTick((n) => n + 1), 30_000);
        return () => clearInterval(t);
    }, [has]);
    useEffect(() => {
        // 幾秒後自己消失：排到下一個到期的時間；滑鼠停在上面時不收，離開後再留一下
        if (!has || snap.bubbleTtl <= 0 || hover) return undefined;
        let t: ReturnType<typeof setTimeout> | undefined;
        const check = () => {
            const wait = graceUntil.current - Date.now();
            if (wait > 0) {
                t = setTimeout(check, wait);
                return;
            }
            const next = expireBubbles(Date.now());
            if (next !== null) t = setTimeout(check, Math.max(200, next - Date.now()));
        };
        check();
        return () => clearTimeout(t);
    }, [has, snap.bubbleTtl, snap.bubbles, snap.posts, hover]);
    const onHover = (on: boolean) => {
        if (!on) graceUntil.current = Date.now() + BUBBLE_LEAVE_GRACE_MS;
        setHover(on);
    };
    if (!has) return null;
    const nameOf = (id: string) => snap.view?.people.find((p) => p.id === id)?.name ?? id;
    const setupAi = () => {
        requestAiSetup();
        onOpen();
    };
    const layer = (
        <div className={s.bubbleLayer} style={{ fontSize: `${scale}rem`, width: `${23 * scale}rem` }}>
            <BubbleStack
                posts={posts}
                nameOf={nameOf}
                now={Date.now()}
                onOpen={onOpen}
                ai={snap.view?.ai}
                onSetupAi={setupAi}
                show={bubbleShowFor(height / scale)}
                onHover={onHover}
            />
        </div>
    );
    // 畫在 body 最上層（不受頂欄、面板的版面影響）；沒有網頁可掛（測試）就畫在原地
    return typeof document === 'undefined' ? layer : createPortal(layer, document.body);
}

/** 頂欄標籤＋右上角的新貼文氣泡（標籤沒出現時，還沒關的氣泡照樣在） */
export function PostWatchChip({ onClick }: { onClick: () => void }) {
    return (
        <>
            <ChipButton onClick={onClick} />
            <PostWatchBubbles onOpen={onClick} />
        </>
    );
}

/** 頂欄標籤：有勾人才出現；未讀幾篇、讀不到時變黃 */
function ChipButton({ onClick }: { onClick: () => void }) {
    const snap = usePostWatch(false);
    const v = snap.view;
    if (snap.status === 'nobackend' || !v) return null;
    const on = v.people.filter((p) => p.selected);
    if (on.length === 0 && snap.unread === 0) return null;
    const trouble = !v.paused && on.some((p) => p.sources.some((x) => x.state === 'err' && x.fails >= 3));
    const title = v.paused
        ? '名人發文：偵測暫停中（點一下打開）'
        : `名人發文：追蹤 ${on.length} 人${snap.unread > 0 ? `，${snap.unread} 篇新貼文` : ''}${trouble ? '；有平台讀不到' : ''}（點一下打開）`;
    return (
        <button type='button' className={`${s.chip} ${trouble ? s.chipWarn : ''}`} title={title} onClick={onClick}>
            <Megaphone className={c.icon.inline} />
            發文
            {snap.unread > 0 ? <span className={s.count}>{snap.unread}</span> : v.paused ? <span className={s.countMuted}>暫停</span> : null}
        </button>
    );
}

/**
 * 官方頂欄用：這個瀏覽器用過名人發文（拿到過一次新貼文清單）才掛標籤與右上角的氣泡；
 * 沒有跑偵測程式（contrib/post-watch）的人不掛，背景不會一直去問。
 */
export function PostWatchHeader({ onOpen }: { onOpen: () => void }) {
    if (!postWatchUsed()) return null;
    return <PostWatchChip onClick={onOpen} />;
}
