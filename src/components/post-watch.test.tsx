// 名人發文面板：名單的新增、修改、刪除（存在這台電腦）、網址用瀏覽器開；貼文交給 AI Agent（複製＋切過去）
import { createElement, type ReactNode } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEY } from '../lib/post-watch';

const m = vi.hoisted(() => ({
    notify: vi.fn(),
    focusPanel: vi.fn<(t: { type: string }) => string | null>(() => 'assistant-1'),
    writeText: vi.fn<(t: string) => Promise<void>>(async () => {}),
    storage: new Map<string, string>(),
    failSave: false,
}));
vi.mock('../lib/trade', () => ({ notify: m.notify }));
vi.mock('../lib/shortcuts/panels', () => ({ focusPanel: m.focusPanel }));
vi.mock('./external-link', () => ({
    ExternalLink: ({ href, className, children }: { href: string; className?: string; children: ReactNode }) =>
        createElement('a', { href, className }, children),
}));

import { PostWatchPanel } from './post-watch';

beforeEach(() => {
    m.storage.clear();
    m.failSave = false;
    m.notify.mockClear();
    m.focusPanel.mockReset().mockReturnValue('assistant-1');
    m.writeText.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal('localStorage', {
        getItem: (k: string) => m.storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
            if (m.failSave) throw new Error('QuotaExceededError');
            m.storage.set(k, v);
        },
    });
    vi.stubGlobal('navigator', { clipboard: { writeText: m.writeText } });
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const text = (n: ReactTestInstance | string): string => (typeof n === 'string' ? n : n.children.map(text).join(''));
const all = (r: ReactTestRenderer) => text(r.root);
const button = (r: ReactTestRenderer, label: string) =>
    r.root.find((n) => n.type === 'button' && (n.props['aria-label'] === label || text(n) === label));
const linksBox = (r: ReactTestRenderer) => r.root.find((n) => n.type === 'textarea' && n.props.rows === 3);
const postBox = (r: ReactTestRenderer) => r.root.find((n) => n.type === 'textarea' && n.props.rows === 5);

function render() {
    let r!: ReactTestRenderer;
    act(() => {
        r = create(createElement(PostWatchPanel));
    });
    return r;
}

function click(r: ReactTestRenderer, label: string) {
    act(() => button(r, label).props.onClick());
}

// 複製是非同步的：等它跑完（含之後的狀態更新）
async function handOff(r: ReactTestRenderer) {
    await act(async () => {
        button(r, '複製並開啟 AI Agent').props.onClick();
        await new Promise((done) => setTimeout(done, 0));
    });
}

function fill(r: ReactTestRenderer, name: string, links: string) {
    act(() => r.root.findByType('input').props.onChange({ target: { value: name } }));
    act(() => linksBox(r).props.onChange({ target: { value: links } }));
}

const saved = () => JSON.parse(m.storage.get(STORAGE_KEY) ?? '[]') as { id: string; name: string; links: string[] }[];

describe('名單', () => {
    it('預設空白：寫怎麼用，不列「誰的貼文」', () => {
        const r = render();
        expect(all(r)).toContain('0 人');
        expect(all(r)).toContain('還沒有名單');
        expect(r.root.findAllByType('select')).toHaveLength(0);
        expect(all(r)).toContain('不會自動讀取任何網站');
    });

    it('新增：存在這台電腦，網址寫平台和帳號、按了用瀏覽器開', () => {
        const r = render();
        click(r, '新增');
        fill(r, '某某執行長', 'x.com/someone\nhttps://www.threads.com/@someone');
        click(r, '儲存');
        expect(saved()).toEqual([
            { id: expect.any(String), name: '某某執行長', links: ['https://x.com/someone', 'https://www.threads.com/@someone'] },
        ]);
        const links = r.root.findAllByType('a');
        expect(links.map((a) => [text(a), a.props.href])).toEqual([
            ['X someone', 'https://x.com/someone'],
            ['Threads @someone', 'https://www.threads.com/@someone'],
        ]);
        expect(all(r)).toContain('1 人');
        expect(r.root.findAllByType('input')).toHaveLength(0);
    });

    it('填錯：寫出哪裡錯，不存', () => {
        const r = render();
        click(r, '新增');
        fill(r, '', 'http://x.com/a');
        click(r, '儲存');
        expect(all(r)).toContain('請填名字');
        expect(all(r)).toContain('只收 https:// 開頭的網址：http://x.com/a');
        expect(r.root.findByType('input').props['aria-invalid']).toBe('true');
        expect(m.storage.has(STORAGE_KEY)).toBe(false);
    });

    it('修改、刪除', () => {
        m.storage.set(STORAGE_KEY, JSON.stringify([{ id: 'a', name: '甲', links: ['https://x.com/a'] }]));
        const r = render();
        click(r, '修改 甲');
        expect(r.root.findByType('input').props.value).toBe('甲');
        expect(linksBox(r).props.value).toBe('https://x.com/a');
        fill(r, '甲二', 'https://x.com/a2');
        click(r, '儲存');
        expect(saved()).toEqual([{ id: 'a', name: '甲二', links: ['https://x.com/a2'] }]);
        click(r, '刪除 甲二');
        expect(saved()).toEqual([]);
        expect(all(r)).toContain('還沒有名單');
    });

    it('存不進去：提醒關掉 App 後名單會不見', () => {
        m.failSave = true;
        const r = render();
        click(r, '新增');
        fill(r, '甲', 'x.com/a');
        click(r, '儲存');
        expect(m.notify).toHaveBeenCalledWith(expect.objectContaining({ kind: 'warn', title: '名單沒有存起來' }));
        expect(all(r)).toContain('1 人');
    });
});

describe('交給 AI Agent', () => {
    it('沒貼內容時不能按', () => {
        const r = render();
        expect(button(r, '複製並開啟 AI Agent').props.disabled).toBe(true);
    });

    it('複製提問（含是誰的貼文）並切到 AI Agent', async () => {
        m.storage.set(STORAGE_KEY, JSON.stringify([{ id: 'a', name: '甲', links: ['https://x.com/a'] }]));
        const r = render();
        act(() => r.root.findByType('select').props.onChange({ target: { value: 'a' } }));
        act(() => postBox(r).props.onChange({ target: { value: 'We will build more fabs.' } }));
        await handOff(r);
        const prompt = m.writeText.mock.calls[0]![0];
        expect(prompt.startsWith('請幫我解讀 甲 的這則貼文：')).toBe(true);
        expect(prompt).toContain('We will build more fabs.');
        expect(m.focusPanel).toHaveBeenCalledWith({ type: 'assistant' });
        expect(all(r)).toContain('已複製，也切到 AI Agent 了');
        expect(button(r, '已複製').props['data-done']).toBe('');
        act(() => r.unmount());
    });

    it('版面上沒有 AI Agent：說要從面板庫加入', async () => {
        m.focusPanel.mockReturnValue(null);
        const r = render();
        act(() => postBox(r).props.onChange({ target: { value: '貼文' } }));
        await handOff(r);
        expect(all(r)).toContain('從面板庫加入「AI Agent」');
        act(() => r.unmount());
    });

    it('沒辦法複製：把提問放在可以選取的框裡，不切走', async () => {
        m.writeText.mockRejectedValue(new Error('NotAllowedError'));
        const r = render();
        act(() => postBox(r).props.onChange({ target: { value: '貼文' } }));
        await handOff(r);
        expect(m.focusPanel).not.toHaveBeenCalled();
        const manual = r.root.find((n) => n.type === 'textarea' && n.props.readOnly === true);
        expect(manual.props.value).toContain('"""\n貼文\n"""');
        expect(all(r)).toContain('沒辦法自動複製');
    });
});
