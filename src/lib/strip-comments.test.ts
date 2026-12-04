import { describe, expect, it } from 'vitest';
import { stripComments } from './strip-comments';

describe('stripComments', () => {
    it('drops line and block comments but keeps string contents', () => {
        const src = "a: '#fff', // see #142\n/* (#340) */ b: 'http://x'";
        expect(stripComments(src)).toBe("a: '#fff', \n  b: 'http://x'");
    });

    it('replaces a block comment with a space, so the code around it does not join', () => {
        expect(stripComments('a/**/b')).toBe('a b');
    });

    it('keeps the newlines of a multi-line block comment, so line numbers do not change', () => {
        const src = 'a\n/* one\n * two\n */ b\nc';
        expect(stripComments(src).split('\n')).toHaveLength(src.split('\n').length);
        expect(stripComments(src)).toBe('a\n\n\n b\nc');
    });

    it('keeps regex literals, including // and quotes inside them', () => {
        const src = "const u = /https?:\\/\\//; // #1\nconst q = /'/.test(s); // #2\nx = a / b; // #3";
        expect(stripComments(src)).toBe("const u = /https?:\\/\\//; \nconst q = /'/.test(s); \nx = a / b; \n");
    });

    it('keeps a regex right after an arrow, so code after it on the same line stays', () => {
        const src = 'const f = () => /\\//; placeQuickOrder(c); // #1';
        expect(stripComments(src)).toBe('const f = () => /\\//; placeQuickOrder(c); \n');
    });

    it('does not treat JSX closing tags or division as regex', () => {
        const src = "<div>{x}</div> // #1\n<a href={u} /> // #2\nconst r = (a + b) / 2; // #3";
        expect(stripComments(src)).toBe("<div>{x}</div> \n<a href={u} /> \nconst r = (a + b) / 2; \n");
    });
});
