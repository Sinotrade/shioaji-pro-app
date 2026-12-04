// src/lib/strip-comments.ts — 去掉原始碼裡的註解，給 src/design-rules.test.ts 的文字比對用：
// 註解提到函式名稱或寫法不算用到。

// 「/」前面是運算子、左括號或這些關鍵字時是 regex 字面值；前面是值（名稱、數字、
// 右括號）時是除號。< > } 不算：JSX 的 </div>、<a />、{x} /> 不是 regex
const REGEX_AFTER_CHAR = /[(,=:[!&|?{;+\-*%~^]$/;
const REGEX_AFTER_WORD = /\b(?:return|typeof|case|in|of|new|delete|void|throw|yield|await)$/;

/** 去掉 // 與 /* *\/ 註解（略過字串與 regex 內容） */
export function stripComments(src: string): string {
    let out = '';
    let quote: string | null = null;
    for (let i = 0; i < src.length; i++) {
        const c = src[i]!;
        if (quote) {
            out += c;
            if (c === '\\') out += src[++i] ?? '';
            else if (c === quote) quote = null;
        } else if (c === "'" || c === '"' || c === '`') {
            quote = c;
            out += c;
        } else if (c === '/' && src[i + 1] === '/') {
            while (i < src.length && src[i] !== '\n') i++;
            out += '\n';
        } else if (c === '/' && src[i + 1] === '*') {
            // 換成註解裡的換行（沒有換行時換成一個空白）：前後的字不會黏在一起，行號不變
            const end = src.indexOf('*/', i + 2);
            const body = src.slice(i + 2, end === -1 ? src.length : end);
            out += body.replace(/[^\n]/g, '') || ' ';
            i = end === -1 ? src.length : end + 1;
        } else if (c === '/' && isRegexStart(out)) {
            // regex 原樣保留到結尾的 /（[...] 裡的 / 不算結尾）
            let inClass = false;
            out += c;
            for (i++; i < src.length && src[i] !== '\n'; i++) {
                const r = src[i]!;
                out += r;
                if (r === '\\') out += src[++i] ?? '';
                else if (r === '[') inClass = true;
                else if (r === ']') inClass = false;
                else if (r === '/' && !inClass) break;
            }
        } else {
            out += c;
        }
    }
    return out;
}

function isRegexStart(before: string): boolean {
    const t = before.trimEnd();
    // 箭頭函式的 => 後面不會是除號
    return t === '' || t.endsWith('=>') || REGEX_AFTER_CHAR.test(t) || REGEX_AFTER_WORD.test(t);
}
