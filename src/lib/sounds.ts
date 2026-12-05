// src/lib/sounds.ts — WebAudio cues: deal ding / order click / alert chirp

import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'sj-pro-sound';

/**
 * 讀取設定。localStorage 在無痕／受限環境會直接拋錯（測試環境也沒有），
 * 讀不到就當成「開」—— 這是原本的預設行為，不要因為讀取失敗就靜音。
 */
function readEnabled(): boolean {
    try {
        return globalThis.localStorage?.getItem(STORAGE_KEY) !== 'off';
    } catch {
        return true;
    }
}

let enabled = readEnabled();
let ctx: AudioContext | null = null;
const listeners = new Set<() => void>();

export function soundEnabled(): boolean {
    return enabled;
}

/**
 * 音效開關有兩個入口：設定頁（音效與隱私）與語音播報面板。
 * 兩邊共用這一個函式與同一份儲存值，任一處切換另一處立刻反映。
 */
export function setSoundEnabled(on: boolean) {
    enabled = on;
    try {
        globalThis.localStorage?.setItem(STORAGE_KEY, on ? 'on' : 'off');
    } catch {
        // 存不起來只影響下次啟動，這次 session 仍然照設定播放
    }
    listeners.forEach((l) => l());
}

export function subscribeSoundEnabled(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

/** 面板／設定頁共用：開關狀態的唯一來源 */
export function useSoundEnabled(): boolean {
    return useSyncExternalStore(subscribeSoundEnabled, soundEnabled, soundEnabled);
}

// popout 視窗改了音效設定，主視窗也要跟著變（storage 只在其他視窗觸發）
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', (e: StorageEvent) => {
        if (e.key !== STORAGE_KEY && e.key !== null) return;
        enabled = readEnabled();
        listeners.forEach((l) => l());
    });
}

function audio(): AudioContext | null {
    if (!enabled) return null;
    try {
        ctx ??= new AudioContext();
        if (ctx.state === 'suspended') void ctx.resume();
        return ctx;
    } catch {
        return null;
    }
}

function tone(
    freq: number,
    startAt: number,
    duration: number,
    volume = 0.12,
    type: OscillatorType = 'sine',
) {
    const ac = audio();
    if (!ac) return;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, ac.currentTime + startAt);
    gain.gain.linearRampToValueAtTime(volume, ac.currentTime + startAt + 0.01);
    gain.gain.exponentialRampToValueAtTime(
        0.0001,
        ac.currentTime + startAt + duration,
    );
    osc.connect(gain).connect(ac.destination);
    osc.start(ac.currentTime + startAt);
    osc.stop(ac.currentTime + startAt + duration + 0.05);
}

// 成交 — two-tone ding
export function playDeal() {
    tone(880, 0, 0.12);
    tone(1320, 0.09, 0.18);
}

// 委託回報 — soft click
export function playOrder() {
    tone(520, 0, 0.07, 0.08, 'triangle');
}

// 警示 — urgent chirp
export function playAlert() {
    tone(990, 0, 0.1, 0.14, 'square');
    tone(990, 0.16, 0.1, 0.14, 'square');
    tone(1480, 0.32, 0.2, 0.14, 'square');
}

// 錯誤 — low buzz
export function playError() {
    tone(180, 0, 0.22, 0.1, 'sawtooth');
}
