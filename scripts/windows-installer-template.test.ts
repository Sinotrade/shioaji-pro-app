import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8').replace(/\r\n/g, '\n');

// installer.nsi of tauri-bundler as shipped with this CLI version. When the CLI
// is upgraded, follow installer/windows/README.md and update both values.
const TAURI_CLI = '2.11.2';
const UPSTREAM_SHA256 = 'ee84148e405adc4d736a46456dd8345a644751bd1f28a335dd7fd833a32d7c3e';

it('keeps the installer template equal to the Tauri one outside our marked blocks', () => {
    const upstream = read('installer/windows/installer.nsi')
        .replace(/^ *; >>> SJPRO\n[\s\S]*?^ *; <<< SJPRO\n/gm, '');
    expect(createHash('sha256').update(upstream).digest('hex')).toBe(UPSTREAM_SHA256);
});

it('is based on the Tauri CLI version we build with', () => {
    const versions = new Set([...read('pnpm-lock.yaml').matchAll(/'@tauri-apps\/cli@([\d.]+)'/g)].map(m => m[1]));
    expect([...versions]).toEqual([TAURI_CLI]);
});

it('has every text in both languages', () => {
    const texts = [...read('installer/windows/strings.nsh').matchAll(/^LangString (\w+) \$\{(\w+)\}/gm)];
    const names = (language: string) => texts.filter(m => m[2] === language).map(m => m[1]).sort();
    expect(names('LANG_ENGLISH').length).toBeGreaterThan(0);
    expect(names('LANG_TRADCHINESE')).toEqual(names('LANG_ENGLISH'));
});
