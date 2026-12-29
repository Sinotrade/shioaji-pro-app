import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it } from 'vitest';
import { usePastedCodeNotice } from './pasted-code-notice';

function Editor() {
    const { onPaste, notice } = usePastedCodeNotice();
    return <><textarea onPaste={onPaste} />{notice}</>;
}

it('貼上程式碼後才出現來源提醒', () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let view!: ReactTestRenderer;
    act(() => { view = create(<Editor />); });
    expect(JSON.stringify(view.toJSON())).not.toContain('請先確認來源');
    act(() => view.root.findByType('textarea').props.onPaste());
    expect(JSON.stringify(view.toJSON())).toContain('請先確認來源');
    act(() => view.unmount());
});
