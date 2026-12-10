import { describe, expect, it } from 'vitest';
import { indicatorLabel, indicatorTone, serverLayer, serverLayerTone, STREAM_LABEL, type ServerPhase } from './connection-indicator';
import type { StreamStatus } from './stream';

describe('頂欄的單一連線指示點', () => {
    it('伺服器運行中且行情即時才是綠', () => {
        expect(indicatorTone('ok', 'live')).toBe('ok');
    });

    it('啟動、暖機、自癒中，或串流同步中／資料停住是黃', () => {
        const cases: [ServerPhase, StreamStatus][] = [
            ['starting', 'down'], // 剛按啟動，串流本來就還沒連上：不閃紅
            ['starting', 'connecting'],
            ['connecting', 'connecting'],
            ['connecting', 'stale'],
            ['connecting', 'live'],
            ['recovering', 'live'],
        ];
        for (const [phase, stream] of cases) expect(indicatorTone(phase, stream), `${phase}/${stream}`).toBe('warn');
    });

    it('伺服器停止、連線中斷，或串流斷線是紅（取最差的那一層）', () => {
        const cases: [ServerPhase, StreamStatus][] = [
            ['down', 'down'],
            ['down', 'connecting'],
            ['disconnected', 'live'],
            ['connecting', 'down'],
            ['recovering', 'down'],
        ];
        for (const [phase, stream] of cases) expect(indicatorTone(phase, stream), `${phase}/${stream}`).toBe('down');
    });

    it('浮層的伺服器那一層只看伺服器本身', () => {
        expect(serverLayer('connecting', true, true)).toBe('running');
        expect(serverLayer('ok', true, true)).toBe('running');
        expect(serverLayer('connecting', true, undefined)).toBe('warming');
        expect(serverLayer('down', false, undefined)).toBe('stopped');
        // 狀態還沒讀到或伺服器狀態未確認、串流有動靜：連線中（黃），不是未運行
        expect(serverLayer('connecting', false, undefined)).toBe('connecting');
        expect(serverLayerTone('connecting')).toBe('warn');
        expect(serverLayer('starting', false, undefined)).toBe('starting');
        expect(serverLayer('disconnected', true, false)).toBe('disconnected');
        expect(serverLayerTone('running')).toBe('ok');
        expect(serverLayerTone('warming')).toBe('warn');
        expect(serverLayerTone('stopped')).toBe('down');
    });

    it('按鈕的名稱以畫面上的字開頭，說出兩層的狀態', () => {
        expect(indicatorLabel('伺服器', 'running', 'live')).toBe('伺服器：伺服器運行中，行情串流即時');
        expect(STREAM_LABEL).toEqual({ live: '即時', connecting: '同步中', stale: '資料停住', down: '斷線' });
    });
});
