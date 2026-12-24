// src/components/post-watch.tsx — 名人發文面板：自己整理的追蹤名單；看到想問的貼文，交給 AI Agent 解讀。
//
// 不會自動讀取任何網站，也不存任何金鑰（見 src/lib/post-watch.ts 開頭）。
// 外觀照 docs/design/README.md〈介面規範〉：按鈕、輸入框、下拉選單、標籤、圖示用 controls.css.ts（UI-KIT-1）。

import { Check, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import {
    agentPrompt,
    checkDraft,
    linkLabel,
    loadPeople,
    MAX_LINKS,
    MAX_POST,
    newId,
    savePeople,
    type PwDraft,
    type PwDraftErrors,
    type PwPerson,
} from '../lib/post-watch';
import { focusPanel } from '../lib/shortcuts/panels';
import { notify } from '../lib/trade';
import { AsyncStatus } from './async-status';
import * as c from './controls.css';
import { ExternalLink } from './external-link';
import { panelBody } from './panel.css';
import * as s from './post-watch.css';

type Editing = (PwDraft & { id?: string }) | null;
// 交給 AI Agent 之後：切過去了／複製了但版面上沒有 AI Agent／沒辦法複製
type Handed = 'focused' | 'copied' | 'failed';

const HANDED_TEXT: Record<Handed, string> = {
    focused: '已複製，也切到 AI Agent 了：在 AI Agent 貼上送出就好。',
    copied: '已複製。版面上還沒有 AI Agent：從面板庫加入「AI Agent」後貼上送出。',
    failed: '沒辦法自動複製：請選取下面的文字自己複製，再到 AI Agent 貼上送出。',
};

export function PostWatchPanel() {
    const [people, setPeople] = useState<PwPerson[]>(() => loadPeople());
    const [editing, setEditing] = useState<Editing>(null);
    const [errors, setErrors] = useState<PwDraftErrors>({});
    const [post, setPost] = useState('');
    const [whoId, setWhoId] = useState('');
    const [handed, setHanded] = useState<Handed | null>(null);
    const [manual, setManual] = useState('');
    const [done, setDone] = useState(false);
    const id = useId();
    const nameRef = useRef<HTMLInputElement>(null);
    const doneTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const formOpen = editing !== null;

    useEffect(() => () => clearTimeout(doneTimer.current), []);
    useEffect(() => {
        if (formOpen) nameRef.current?.focus();
    }, [formOpen, editing?.id]);

    const store = (next: PwPerson[]) => {
        setPeople(next);
        if (!savePeople(next)) {
            notify({ kind: 'warn', title: '名單沒有存起來', body: '這台電腦的瀏覽器儲存空間不能用，關掉 App 後名單會不見' });
        }
    };

    const closeForm = () => {
        setEditing(null);
        setErrors({});
    };

    const save = () => {
        if (!editing) return;
        const r = checkDraft(editing, people, editing.id);
        if (!r.ok) {
            setErrors(r.errors);
            return;
        }
        store(
            editing.id
                ? people.map((p) => (p.id === editing.id ? { ...p, name: r.name, links: r.links } : p))
                : [...people, { id: newId(), name: r.name, links: r.links }],
        );
        closeForm();
    };

    const remove = (p: PwPerson) => {
        store(people.filter((x) => x.id !== p.id));
        if (whoId === p.id) setWhoId('');
        if (editing?.id === p.id) closeForm();
    };

    const handOff = async () => {
        if (!post.trim()) return;
        const text = agentPrompt(post, people.find((p) => p.id === whoId)?.name);
        let copied = false;
        try {
            await navigator.clipboard.writeText(text);
            copied = true;
        } catch {
            copied = false;
        }
        if (!copied) {
            setManual(text);
            setHanded('failed');
            return;
        }
        setManual('');
        setHanded(focusPanel({ type: 'assistant' }) ? 'focused' : 'copied');
        setDone(true);
        clearTimeout(doneTimer.current);
        doneTimer.current = setTimeout(() => setDone(false), 2000);
    };

    const nameErr = `${id}-name-err`;
    const linksErr = `${id}-links-err`;

    return (
        <div className={panelBody}>
            <div className={s.wrap}>
                <section className={s.section} aria-labelledby={`${id}-people`}>
                    <div className={s.sectionHead}>
                        <h3 id={`${id}-people`} className={s.sectionTitle}>追蹤名單</h3>
                        <span className={s.count}>{`${people.length} 人`}</span>
                        <span className={s.spacer} />
                        {!formOpen && (
                            <button
                                type='button'
                                className={c.button({ tone: 'outline', size: 'sm' })}
                                onClick={() => {
                                    setEditing({ name: '', links: '' });
                                    setErrors({});
                                }}
                            >
                                <Plus className={c.icon.sm} aria-hidden='true' />
                                新增
                            </button>
                        )}
                    </div>

                    {editing && (
                        <div className={s.form} role='group' aria-label={editing.id ? '修改名單' : '新增到名單'}>
                            <div className={s.field}>
                                <label className={c.fieldLabel} htmlFor={`${id}-name`}>名字</label>
                                <input
                                    ref={nameRef}
                                    id={`${id}-name`}
                                    className={c.input({ size: 'sm' })}
                                    value={editing.name}
                                    placeholder='例：某某公司執行長'
                                    aria-invalid={errors.name ? 'true' : undefined}
                                    aria-describedby={nameErr}
                                    onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) save();
                                    }}
                                />
                                <p id={nameErr} className={c.fieldError} aria-live='polite' data-on={errors.name ? '' : undefined}>
                                    {errors.name ?? ''}
                                </p>
                            </div>
                            <div className={s.field}>
                                <label className={c.fieldLabel} htmlFor={`${id}-links`}>{`網址（一行一個，最多 ${MAX_LINKS} 個）`}</label>
                                <textarea
                                    id={`${id}-links`}
                                    className={s.textarea}
                                    rows={3}
                                    spellCheck={false}
                                    value={editing.links}
                                    placeholder={'https://x.com/帳號\nhttps://www.threads.com/@帳號'}
                                    aria-invalid={errors.links ? 'true' : undefined}
                                    aria-describedby={linksErr}
                                    onChange={(e) => setEditing({ ...editing, links: e.target.value })}
                                />
                                <p id={linksErr} className={c.fieldError} aria-live='polite' data-on={errors.links ? '' : undefined}>
                                    {errors.links ?? ''}
                                </p>
                            </div>
                            <div className={s.formActions}>
                                <button type='button' className={c.button({ tone: 'ghost', size: 'sm' })} onClick={closeForm}>
                                    取消
                                </button>
                                <button type='button' className={c.button({ tone: 'primary', size: 'sm' })} onClick={save}>
                                    儲存
                                </button>
                            </div>
                        </div>
                    )}

                    {people.length > 0 ? (
                        <ul className={s.list}>
                            {people.map((p) => (
                                <li key={p.id} className={s.row}>
                                    <div className={s.rowMain}>
                                        <span className={s.name}>{p.name}</span>
                                        <span className={s.links}>
                                            {p.links.map((l) => (
                                                <ExternalLink key={l} href={l} className={s.link}>
                                                    {linkLabel(l)}
                                                </ExternalLink>
                                            ))}
                                        </span>
                                    </div>
                                    <div className={s.rowActions}>
                                        <button
                                            type='button'
                                            className={c.iconButton()}
                                            aria-label={`修改 ${p.name}`}
                                            onClick={() => {
                                                setEditing({ id: p.id, name: p.name, links: p.links.join('\n') });
                                                setErrors({});
                                            }}
                                        >
                                            <Pencil className={c.icon.sm} aria-hidden='true' />
                                        </button>
                                        <button type='button' className={c.iconButton()} aria-label={`刪除 ${p.name}`} onClick={() => remove(p)}>
                                            <Trash2 className={c.icon.sm} aria-hidden='true' />
                                        </button>
                                    </div>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        !formOpen && <AsyncStatus phase='empty' text='還沒有名單。按「新增」填名字和對方頁面的網址，之後按網址就會用瀏覽器打開。' />
                    )}
                </section>

                <section className={s.section} aria-labelledby={`${id}-ask`}>
                    <div className={s.sectionHead}>
                        <h3 id={`${id}-ask`} className={s.sectionTitle}>交給 AI Agent 解讀</h3>
                    </div>
                    <p className={s.hint}>
                        把貼文內容貼在下面，按「複製並開啟 AI Agent」，再到 AI Agent 貼上送出。用的是你在 AI Agent 設定的 AI 帳號。
                    </p>
                    {people.length > 0 && (
                        <div className={s.field}>
                            <label className={c.fieldLabel} htmlFor={`${id}-who`}>誰的貼文</label>
                            <select id={`${id}-who`} className={c.select} value={whoId} onChange={(e) => setWhoId(e.target.value)}>
                                <option value=''>不指定</option>
                                {people.map((p) => (
                                    <option key={p.id} value={p.id}>
                                        {p.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    )}
                    <div className={s.field}>
                        <label className={c.fieldLabel} htmlFor={`${id}-post`}>貼文內容</label>
                        <textarea
                            id={`${id}-post`}
                            className={s.textarea}
                            rows={5}
                            maxLength={MAX_POST}
                            value={post}
                            placeholder='貼上貼文的文字'
                            onChange={(e) => {
                                setPost(e.target.value);
                                setHanded(null);
                                setManual('');
                            }}
                        />
                    </div>
                    <div className={s.askActions}>
                        <button
                            type='button'
                            className={c.button({ tone: 'primary', size: 'sm' })}
                            disabled={!post.trim()}
                            data-done={done ? '' : undefined}
                            onClick={() => void handOff()}
                        >
                            {done ? (
                                <span key='done' className={c.swapIn}>
                                    <Check className={`${c.icon.sm} ${c.drawnCheck}`} aria-hidden='true' />
                                    已複製
                                </span>
                            ) : (
                                <span key='idle' className={c.swapIn}>複製並開啟 AI Agent</span>
                            )}
                        </button>
                        <span className={s.count}>{`${post.length}／${MAX_POST}`}</span>
                    </div>
                    <p className={s.status} aria-live='polite'>
                        {handed ? HANDED_TEXT[handed] : ''}
                    </p>
                    {manual && (
                        <textarea
                            className={s.textarea}
                            rows={6}
                            readOnly
                            value={manual}
                            aria-label='要給 AI Agent 的內容'
                            onFocus={(e) => e.currentTarget.select()}
                        />
                    )}
                </section>

                <p className={s.note}>
                    這個面板不會自動讀取任何網站，新貼文請按名單上的網址到對方頁面看；名單只存在這台電腦。AI 的解讀可能有錯，只供參考，不是投資建議。
                </p>
            </div>
        </div>
    );
}
