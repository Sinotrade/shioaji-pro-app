// src/components/switched-ticket.tsx — 閃電面板切到「一般」：上面寫實際下單的商品
// （對應個股期時和來源不同），表單下面高度夠就放五檔。
// 五檔跟著表單的單位：盤中零股看零股的五檔；盤後零股沒有五檔，留整股的並寫明。

import { useState } from 'react';
import { flashSymbolLabel } from '../lib/flash-display';
import type { ContractInfo } from '../lib/types/contract';
import type { StockOrderLot } from '../lib/types/order';
import { DepthLadder } from './depth-ladder';
import * as flashStyles from './flash-order.css';
import * as styles from './order-switch.css';
import { OrderTicket, type TicketDraftRef } from './order-ticket';

export function SwitchedTicket({ contract, onPlaced, draft }: {
    contract: ContractInfo;
    onPlaced: () => void;
    draft: TicketDraftRef;
}) {
    const label = flashSymbolLabel(contract);
    const [lot, setLot] = useState<StockOrderLot>('Common');
    const caption = lot === 'IntradayOdd' ? '盤中零股五檔（股）' : lot === 'Odd' ? '整股五檔（張）・盤後零股沒有五檔' : null;
    return (
        <>
            <div className={flashStyles.symbolRow} title={label.title} data-testid='switched-ticket-symbol'>
                <span className={flashStyles.symbolName}>{label.name}</span>
                <span className={flashStyles.symbolMeta}>{contract.code}</span>
            </div>
            <div className={styles.ticket}>
                <OrderTicket contract={contract} onPlaced={onPlaced} draft={draft} onLotChange={setLot} />
            </div>
            {contract.region !== 'US' && (
                <div className={styles.rest}>
                    <div className={styles.depth[caption ? 'captioned' : 'plain']}>
                        {caption && <div className={styles.depthCaption} data-testid='switched-ticket-depth-caption'>{caption}</div>}
                        <DepthLadder contract={contract} code={contract.code} oddLot={lot === 'IntradayOdd'} />
                    </div>
                </div>
            )}
        </>
    );
}
