// src/lib/post-watch.ts — 名人發文：使用者自己整理的追蹤名單，以及交給 AI Agent 解讀時用的提問。
//
// 這個面板不會自動讀取任何網站（社群平台的條款不允許未經同意的自動收集，見 PR #516 的討論）：
// - 名單由使用者自己填、預設空白，只存在這台電腦（localStorage），不上傳。
// - 名單上的網址按了用系統瀏覽器開（ExternalLink），由使用者自己看。
// - 想問 AI 的貼文由使用者自己貼上；這裡只把它整理成一段提問，複製後切到 AI Agent 面板，由使用者自己送出。
//   用的是 AI Agent 裡使用者自己的 AI 帳號，這裡不存任何金鑰。

export interface PwPerson {
    id: string;
    name: string;
    /** https 網址，最多 MAX_LINKS 個 */
    links: string[];
}

export const STORAGE_KEY = 'sj-pro-postwatch-people';
export const MAX_PEOPLE = 50;
export const MAX_LINKS = 6;
export const MAX_NAME = 40;
export const MAX_POST = 4000;

// ── 網址 ──────────────────────────────────────────────────────────────

const SITES: { label: string; hosts: string[] }[] = [
    { label: 'Facebook', hosts: ['facebook.com', 'fb.com'] },
    { label: 'Threads', hosts: ['threads.net', 'threads.com'] },
    { label: 'Instagram', hosts: ['instagram.com'] },
    { label: 'X', hosts: ['x.com', 'twitter.com'] },
    { label: 'Truth Social', hosts: ['truthsocial.com'] },
];

function httpsUrl(raw: string): URL | null {
    try {
        const u = new URL(raw);
        return u.protocol === 'https:' && u.hostname.includes('.') ? u : null;
    } catch {
        return null;
    }
}

/** 連結上顯示的名稱：常見的社群寫「平台 帳號」（看不出帳號就只寫平台），其他寫網域 */
export function linkLabel(url: string): string {
    const u = httpsUrl(url);
    if (!u) return url;
    const host = u.hostname.toLowerCase().replace(/^(?:www|m|mobile)\./, '');
    const site = SITES.find((s) => s.hosts.some((h) => host === h || host.endsWith(`.${h}`)))?.label;
    if (!site) return host;
    const first = u.pathname.split('/').find(Boolean) ?? '';
    return /^@?[A-Za-z0-9_][A-Za-z0-9_.]{0,29}$/.test(first) && !/\.php$/i.test(first) ? `${site} ${first}` : site;
}

/** 使用者填的網址（一行一個）：只收 https；沒寫開頭的補上 https://；重複的只留一個 */
export function parseLinks(text: string): { links: string[]; error?: string } {
    const links: string[] = [];
    for (const s of text.split(/\s+/)) {
        if (!s) continue;
        const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
        const u = httpsUrl(hasScheme ? s : `https://${s}`);
        if (!u) return { links, error: hasScheme && !/^https:/i.test(s) ? `只收 https:// 開頭的網址：${s}` : `看不懂這個網址：${s}` };
        if (!links.includes(u.href)) links.push(u.href);
    }
    if (links.length > MAX_LINKS) return { links, error: `網址最多 ${MAX_LINKS} 個` };
    return { links };
}

// ── 名單 ──────────────────────────────────────────────────────────────

export interface PwDraft {
    name: string;
    /** 一行一個網址 */
    links: string;
}

export interface PwDraftErrors {
    name?: string;
    links?: string;
}

/** 檢查新增／修改的內容；editing 是正在修改的那個人（不算重複） */
export function checkDraft(
    draft: PwDraft,
    people: PwPerson[],
    editing?: string,
): { ok: true; name: string; links: string[] } | { ok: false; errors: PwDraftErrors } {
    const errors: PwDraftErrors = {};
    const name = draft.name.trim();
    if (!name) errors.name = '請填名字';
    else if ([...name].length > MAX_NAME) errors.name = `名字最多 ${MAX_NAME} 個字`;
    else if (people.some((p) => p.id !== editing && p.name === name)) errors.name = '名單裡已經有這個名字';
    else if (!editing && people.length >= MAX_PEOPLE) errors.name = `名單最多 ${MAX_PEOPLE} 人`;
    const parsed = parseLinks(draft.links);
    if (parsed.error) errors.links = parsed.error;
    else if (!parsed.links.length) errors.links = '至少填一個網址';
    return errors.name || errors.links ? { ok: false, errors } : { ok: true, name, links: parsed.links };
}

let seq = 0;
export const newId = (now = Date.now()) => `p${now.toString(36)}${(seq++).toString(36)}`;

function cleanPerson(v: unknown): PwPerson | null {
    if (!v || typeof v !== 'object') return null;
    const { id, name, links } = v as Record<string, unknown>;
    if (typeof id !== 'string' || !id || typeof name !== 'string' || !name.trim() || !Array.isArray(links)) return null;
    const ok = links.filter((l): l is string => typeof l === 'string' && !!httpsUrl(l)).slice(0, MAX_LINKS);
    return ok.length ? { id, name: [...name.trim()].slice(0, MAX_NAME).join(''), links: ok } : null;
}

/** 讀不到、格式不對就當沒有名單；網址只留 https 的 */
export function loadPeople(store: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): PwPerson[] {
    try {
        const list: unknown = JSON.parse(store?.getItem(STORAGE_KEY) ?? '[]');
        if (!Array.isArray(list)) return [];
        const seen = new Set<string>();
        return list
            .map(cleanPerson)
            .filter((p): p is PwPerson => !!p && !seen.has(p.id) && !!seen.add(p.id))
            .slice(0, MAX_PEOPLE);
    } catch {
        return [];
    }
}

/** 存不進去（瀏覽器儲存空間不能用、滿了）回 false */
export function savePeople(people: PwPerson[], store: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage): boolean {
    try {
        if (!store) return false;
        store.setItem(STORAGE_KEY, JSON.stringify(people));
        return true;
    } catch {
        return false;
    }
}

// ── 交給 AI Agent ─────────────────────────────────────────────────────

/** 交給 AI Agent 的提問。只請它整理資訊，不要買賣建議 */
export function agentPrompt(post: string, who?: string): string {
    return [
        who ? `請幫我解讀 ${who} 的這則貼文：` : '請幫我解讀這則貼文：',
        '',
        '"""',
        post.trim().slice(0, MAX_POST),
        '"""',
        '',
        '請用繁體中文回答：',
        '1. 重點：這則貼文在說什麼（三句以內）。',
        '2. 可能相關的市場：可能跟哪些產業、商品或市場有關（台股、期貨、美股都可以），各用一句話說明原因。',
        '3. 待查證：哪些地方還不確定、需要再確認。',
        '只整理資訊，不要給買進、賣出或目標價之類的建議。',
    ].join('\n');
}
