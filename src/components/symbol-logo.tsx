import { memo, useState } from 'react';
import { useSymbolLogo } from '../lib/symbol-logos';
import * as css from './symbol-logo.css';

// 載過的圖記著：換清單、捲動時重新掛載不會先閃一下文字
const loaded = new Set<string>();

/** 商品標誌（個股、指數、期權）；沒有圖或圖載不到時是名稱的第一個字，圓的大小一樣。純裝飾，旁邊一定有名稱或代碼。 */
export const SymbolLogo = memo(function SymbolLogo({ code, name, region, exchange, type, root, size }: {
    code: string; name: string | null; region?: string | null; exchange?: string | null;
    type: string | null | undefined; root?: string | null; size: css.LogoSize;
}) {
    const src = useSymbolLogo({ code, region, exchange, security_type: type, root });
    const [, setLoads] = useState(0);
    const shown = !!src && loaded.has(src);
    return <span className={css.logo[size]} data-image={shown || undefined} aria-hidden>
        {!shown && (region === 'US' ? code : name || code).slice(0, 1)}
        {src && <img key={src} className={css.image} data-ready={shown || undefined} src={src} alt="" loading="lazy" decoding="async" draggable={false}
            onLoad={() => { loaded.add(src); setLoads(n => n + 1); }}
            onError={() => { loaded.delete(src); setLoads(n => n + 1); }} />}
    </span>;
});
