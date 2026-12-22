// src/design-gallery/main.tsx — 元件展示頁（design.html，只在開發時用）。
// 網址參數：theme=dark|light（預設 dark）、conv=tw|intl（預設 tw）、view=all|order|titles（預設 all）、scale=1|1.15|1.3
// 不經過 theme-store，不寫 localStorage；根字級照 theme-store 的算法（16px × 字級設定）

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { themeClasses } from '../theme.css';
import { Gallery } from './gallery';

const q = new URLSearchParams(location.search);
const mode = q.get('theme') === 'light' ? 'light' : 'dark';
const conv = q.get('conv') === 'intl' ? 'intl' : 'tw';
const scale = Number(q.get('scale')) || 1.15;
const root = document.documentElement;
const cls = themeClasses[`${mode}-${conv}`];
if (cls) root.classList.add(cls);
root.style.colorScheme = mode;
root.style.fontSize = `${16 * scale}px`;
document.body.style.margin = '0';

const el = document.getElementById('root');
if (el) {
    createRoot(el).render(
        <StrictMode>
            <Gallery view={q.get('view') === 'order' ? 'order' : q.get('view') === 'titles' ? 'titles' : 'all'} mode={mode} />
        </StrictMode>,
    );
}
