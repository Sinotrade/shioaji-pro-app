// 名人發文：網址檢查、名單存取、交給 AI Agent 的提問
import { describe, expect, it } from 'vitest';
import {
    agentPrompt,
    checkDraft,
    linkLabel,
    loadPeople,
    MAX_LINKS,
    MAX_PEOPLE,
    MAX_POST,
    parseLinks,
    savePeople,
    STORAGE_KEY,
    type PwPerson,
} from './post-watch';

const memory = (saved?: string) => {
    const m = new Map<string, string>();
    if (saved !== undefined) m.set(STORAGE_KEY, saved);
    return {
        m,
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => {
            m.set(k, v);
        },
    };
};

const person = (id: string, name: string, links = ['https://x.com/a']): PwPerson => ({ id, name, links });

describe('網址', () => {
    it('一行一個；沒寫開頭的補 https://；重複的只留一個', () => {
        expect(parseLinks('x.com/elonmusk\n\nhttps://x.com/elonmusk\n  https://www.threads.com/@zuck  ')).toEqual({
            links: ['https://x.com/elonmusk', 'https://www.threads.com/@zuck'],
        });
        expect(parseLinks('   ')).toEqual({ links: [] });
    });

    it('只收 https；看不懂的網址寫出是哪一個', () => {
        expect(parseLinks('http://x.com/a').error).toBe('只收 https:// 開頭的網址：http://x.com/a');
        expect(parseLinks('ftp://example.com/a').error).toBe('只收 https:// 開頭的網址：ftp://example.com/a');
        expect(parseLinks('javascript:alert(1)').error).toBe('看不懂這個網址：javascript:alert(1)');
        expect(parseLinks('localhost').error).toBe('看不懂這個網址：localhost');
    });

    it(`最多 ${MAX_LINKS} 個`, () => {
        const many = Array.from({ length: MAX_LINKS + 1 }, (_, i) => `https://example.com/${i}`).join('\n');
        expect(parseLinks(many).error).toBe(`網址最多 ${MAX_LINKS} 個`);
    });

    it('常見的社群寫平台和帳號，看不出帳號只寫平台；其他寫網域', () => {
        expect(linkLabel('https://x.com/elonmusk')).toBe('X elonmusk');
        expect(linkLabel('https://twitter.com/elonmusk/status/1')).toBe('X elonmusk');
        expect(linkLabel('https://www.threads.com/@zuck')).toBe('Threads @zuck');
        expect(linkLabel('https://truthsocial.com/@realDonaldTrump')).toBe('Truth Social @realDonaldTrump');
        expect(linkLabel('https://m.facebook.com/zuck')).toBe('Facebook zuck');
        expect(linkLabel('https://www.facebook.com/profile.php?id=4')).toBe('Facebook');
        expect(linkLabel('https://www.instagram.com/')).toBe('Instagram');
        expect(linkLabel('https://www.example.com/news/1')).toBe('example.com');
    });
});

describe('名單', () => {
    it('名字要填、不能重複（修改自己不算）；至少一個網址', () => {
        const people = [person('a', '甲'), person('b', '乙')];
        expect(checkDraft({ name: ' ', links: '' }, people)).toEqual({ ok: false, errors: { name: '請填名字', links: '至少填一個網址' } });
        expect(checkDraft({ name: '乙', links: 'x.com/b' }, people)).toEqual({ ok: false, errors: { name: '名單裡已經有這個名字' } });
        expect(checkDraft({ name: ' 乙 ', links: 'x.com/b' }, people, 'b')).toEqual({ ok: true, name: '乙', links: ['https://x.com/b'] });
        expect(checkDraft({ name: '丙', links: 'http://x.com/c' }, people)).toEqual({
            ok: false,
            errors: { links: '只收 https:// 開頭的網址：http://x.com/c' },
        });
    });

    it(`最多 ${MAX_PEOPLE} 人（修改不受影響）`, () => {
        const full = Array.from({ length: MAX_PEOPLE }, (_, i) => person(`p${i}`, `人${i}`));
        expect(checkDraft({ name: '新的人', links: 'x.com/n' }, full)).toEqual({ ok: false, errors: { name: `名單最多 ${MAX_PEOPLE} 人` } });
        expect(checkDraft({ name: '人0', links: 'x.com/n' }, full, 'p0').ok).toBe(true);
    });

    it('存起來、讀回來一樣', () => {
        const store = memory();
        const people = [person('a', '甲', ['https://x.com/a', 'https://www.threads.com/@a'])];
        expect(savePeople(people, store)).toBe(true);
        expect(loadPeople(store)).toEqual(people);
    });

    it('沒存過、壞掉的、不是清單：當沒有名單', () => {
        expect(loadPeople(memory())).toEqual([]);
        expect(loadPeople(memory('{oops'))).toEqual([]);
        expect(loadPeople(memory('{"a":1}'))).toEqual([]);
        expect(loadPeople(undefined)).toEqual([]);
    });

    it('讀回來時只留 https 網址；沒有網址、沒名字、重複 id 的不要', () => {
        const saved = JSON.stringify([
            { id: 'a', name: ' 甲 ', links: ['javascript:alert(1)', 'https://x.com/a', 'http://x.com/a', 7] },
            { id: 'b', name: '乙', links: ['http://x.com/b'] },
            { id: 'c', name: '', links: ['https://x.com/c'] },
            { id: 'a', name: '甲二', links: ['https://x.com/a2'] },
            'oops',
        ]);
        expect(loadPeople(memory(saved))).toEqual([person('a', '甲', ['https://x.com/a'])]);
    });

    it('存不進去回 false', () => {
        expect(savePeople([], undefined)).toBe(false);
        expect(
            savePeople([], {
                setItem: () => {
                    throw new Error('QuotaExceededError');
                },
            }),
        ).toBe(false);
    });
});

describe('交給 AI Agent 的提問', () => {
    it('寫出是誰的貼文、原文；只整理資訊，不要買賣建議', () => {
        const text = agentPrompt('  We will build more fabs.  ', '某某執行長');
        expect(text.startsWith('請幫我解讀 某某執行長 的這則貼文：')).toBe(true);
        expect(text).toContain('"""\nWe will build more fabs.\n"""');
        expect(text).toContain('不要給買進、賣出或目標價之類的建議');
    });

    it('沒指定是誰；太長的截掉', () => {
        const text = agentPrompt('a'.repeat(MAX_POST + 50));
        expect(text.startsWith('請幫我解讀這則貼文：')).toBe(true);
        expect(text).toContain(`"""\n${'a'.repeat(MAX_POST)}\n"""`);
        expect(text).not.toContain('a'.repeat(MAX_POST + 1));
    });
});
