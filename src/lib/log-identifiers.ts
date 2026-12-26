// Keep the boundary cases in sync with sidecar_logs.rs. Consume escaped
// separators and a lone x before trying the old two-letter resident ID form.
const PERSON_ID_RE = /(%2f|\\[nt]|(?:^|[^a-z0-9])x?)[a-z][1289a-d]\d{8}(?!\d|[a-f\d]{2})/gi;
const SESSION_RE = /((?:#P2P|PYAPI)(?:\\?\/|%2F)|\b(?:client[ _-]?(?:name|ip)|topic)(?:\\?["'])?[ \t]*[:=][ \t]*(?:\\?["'])?)([^\s"',;}]+)/gi;
const ADDRESS_RE = /%2f|[a-z0-9:.]+/gi;

function maskAddress(token: string): string {
    const v4 = /^((?:\d{1,3}\.){3}\d{1,3})(:\d{1,5})?$/.exec(token);
    if (v4 && v4[1]!.split('.').every(n => Number(n) <= 255 && String(Number(n)) === n)) {
        return '[IP]' + (v4[2] ?? '');
    }
    // Require a valid IPv6 literal, not a timestamp or a Rust module path.
    if (token.length <= 45 && /^[a-f\d:.]*:[a-f\d:.]*:/i.test(token)) {
        try {
            new URL('http://[' + token + ']/');
            return '[IP]';
        } catch { /* not IPv6 */ }
    }
    return token;
}

export function maskLogIdentifiers(text: string): string {
    return text.replace(PERSON_ID_RE, '$1**********')
        .replace(SESSION_RE, (_, prefix: string, value: string) => prefix + value.replace(ADDRESS_RE, maskAddress));
}
