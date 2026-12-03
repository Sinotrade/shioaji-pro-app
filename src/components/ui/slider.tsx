// src/components/ui/slider.tsx — 共用滑桿（Radix Slider 行為＋vanilla-extract 外觀）。
// 取代原生 <input type='range'>：專案內所有滑桿一律用這支（docs/DESIGN_SYSTEM.md）。
//
// 介面刻意只收單一數值：現有用法全是單值，value／onValueChange 直接傳 number，
// 不像 Radix 原生介面要包成陣列。onValueChange 與原生 range 的 onChange 同時機：
// 拖動、點軌道、鍵盤每次改值都會呼叫。

import * as SliderPrimitive from '@radix-ui/react-slider';
import { forwardRef } from 'react';
import * as styles from './slider.css';

export interface SliderProps {
    value: number;
    onValueChange: (value: number) => void;
    /** 放開滑鼠或鍵盤調整結束時呼叫一次（例如寫入設定、記一步復原） */
    onValueCommit?: (value: number) => void;
    min?: number;
    max?: number;
    step?: number;
    disabled?: boolean;
    /** 沒有可見標籤時必填，給螢幕閱讀器 */
    'aria-label'?: string;
    'aria-labelledby'?: string;
    /** 版面用（寬度、flex）；外觀不要在呼叫端覆寫 */
    className?: string;
    size?: styles.SliderVariants['size'];
}

export const Slider = forwardRef<HTMLSpanElement, SliderProps>(function Slider(
    {
        value,
        onValueChange,
        onValueCommit,
        min = 0,
        max = 100,
        step = 1,
        disabled = false,
        'aria-label': ariaLabel,
        'aria-labelledby': ariaLabelledby,
        className,
        size,
    },
    ref,
) {
    // 範圍為空（例如回放還沒有 tick：0–0）時 Radix 算不出位置，
    // 改成 min–min+1 並停用，thumb 停在最左，與原生 range 一致
    const empty = !(max > min);
    const hi = empty ? min + 1 : max;
    // 原生 range 會把超出範圍的值夾回 min–max；Radix 不會，這裡補上
    const shown = empty || !Number.isFinite(value) ? min : Math.min(hi, Math.max(min, value));
    return (
        <SliderPrimitive.Root
            ref={ref}
            className={[styles.root({ size }), className].filter(Boolean).join(' ')}
            value={[shown]}
            onValueChange={(v) => {
                if (v[0] !== undefined) onValueChange(v[0]);
            }}
            onValueCommit={
                onValueCommit
                    ? (v) => {
                          if (v[0] !== undefined) onValueCommit(v[0]);
                      }
                    : undefined
            }
            min={min}
            max={hi}
            step={step}
            disabled={disabled || empty}
        >
            <SliderPrimitive.Track className={styles.track}>
                <SliderPrimitive.Range className={styles.range} />
            </SliderPrimitive.Track>
            <SliderPrimitive.Thumb
                className={styles.thumb}
                aria-label={ariaLabel}
                aria-labelledby={ariaLabelledby}
            />
        </SliderPrimitive.Root>
    );
});
