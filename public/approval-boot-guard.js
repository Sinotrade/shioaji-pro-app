// approval-boot-guard.js — Agent 交易核可視窗的開機守門（#515）
//
// 一般 script（非 module、不 import 任何東西），比核可頁的 module 先執行。
// 核可頁的 JS 載入失敗、模組初始化丟錯、渲染崩潰，或逾時沒掛載時，
// 不要留一個全白視窗等 Rust 端 15 秒逾時：直接在視窗顯示原因，並對
// 待核可請求回「拒絕」，讓 Agent 立刻拿到結果。之後重新載入頁面再試，
// 讓下一筆請求有機會正常顯示（連續失敗有上限，避免一直重載）。
//
// 守門只會送 approved: false，絕不核准。
// 語法刻意維持 ES5／Safari 13 可執行（不用 replaceChildren 等新 API）。
(function () {
    var MOUNT_TIMEOUT_MS = 8000;
    var POLL_MS = 1000;
    var RELOAD_AFTER_MS = 3000;
    var MAX_RELOADS = 3;
    var RELOAD_KEY = 'sj-approval-boot-reloads';
    var mounted = false;
    var failed = false;
    var inFlight = null; // 正在送拒絕的請求 id
    var deniedId = null; // 最近一筆 Rust 已收下拒絕的請求 id
    var onFail = [];

    function tauri() {
        return window.__TAURI_INTERNALS__;
    }

    function storage() {
        try {
            return window.sessionStorage;
        } catch (_) {
            return null;
        }
    }

    function denyPending() {
        var t = tauri();
        if (!t || typeof t.invoke !== 'function' || inFlight) return;
        t.invoke('agent_approval_pending')
            .then(function (request) {
                if (!request || !request.id || request.id === deniedId || inFlight) return;
                var id = request.id;
                inFlight = id;
                return t
                    .invoke('agent_approval_respond', { id: id, approved: false })
                    .then(
                        function () {
                            deniedId = id;
                            inFlight = null;
                        },
                        function () {
                            // 沒送成功就下一輪重送；請求已結束時 pending 會變 null
                            inFlight = null;
                        },
                    );
            })
            .catch(function () {
                // 指令被拒（例如視窗尚未就緒）就等下一輪；Rust 端逾時仍會拒絕
            });
    }

    function el(tag, css, text) {
        var node = document.createElement(tag);
        node.style.cssText = css;
        if (text) node.textContent = text;
        return node;
    }

    function render(reason) {
        var root = document.getElementById('root') || document.body;
        if (!root) return;
        document.documentElement.style.background = '#16181d';
        var box = el('div', 'padding:24px;color:#f1f3f5;font:14px/1.6 system-ui,sans-serif;');
        box.setAttribute('role', 'alert');
        box.appendChild(
            el('div', 'font-size:16px;font-weight:600;margin-bottom:8px;', '核可視窗無法顯示，已自動拒絕'),
        );
        box.appendChild(
            el(
                'div',
                '',
                '這個視窗沒有正常載入，無法讓你確認委託內容，所以待核可的 Agent 交易一律拒絕、不會送出。視窗會自動重新載入；若仍發生請重新啟動 Shioaji Pro 並回報。',
            ),
        );
        box.appendChild(
            el(
                'div',
                'margin-top:12px;color:#9aa1ab;font-size:12px;word-break:break-all;',
                '原因：' + reason,
            ),
        );
        while (root.firstChild) root.removeChild(root.firstChild);
        root.appendChild(box);
    }

    function scheduleReload() {
        var store = storage();
        var count = store ? Number(store.getItem(RELOAD_KEY)) || 0 : MAX_RELOADS;
        if (count >= MAX_RELOADS) return; // 一直失敗就停在這頁，持續拒絕
        setTimeout(function () {
            store.setItem(RELOAD_KEY, String(count + 1));
            window.location.reload();
        }, RELOAD_AFTER_MS);
    }

    function fail(reason, force) {
        if (failed || (mounted && !force)) return;
        failed = true;
        clearTimeout(timer);
        // 先讓頁面停掉自己的畫面（React 卸載），避免蓋掉下面的錯誤說明
        for (var i = 0; i < onFail.length; i++) {
            try {
                onFail[i]();
            } catch (_) {
                // 卸載失敗也要繼續顯示與拒絕
            }
        }
        render(String(reason || '未知錯誤'));
        denyPending();
        setInterval(denyPending, POLL_MS);
        scheduleReload();
    }

    var timer = setTimeout(function () {
        fail('核可頁面 ' + MOUNT_TIMEOUT_MS / 1000 + ' 秒內沒有載入完成');
    }, MOUNT_TIMEOUT_MS);

    // 掛載前未捕捉的例外，以及 script／css 載入失敗（capture：資源的
    // error 事件不會冒泡到 window）
    window.addEventListener(
        'error',
        function (event) {
            var target = event && event.target;
            var source = target && (target.src || target.href);
            fail(event && event.message ? event.message : '無法載入 ' + (source || '頁面資源'));
        },
        true,
    );

    window.__sjApprovalBoot = {
        // 核可頁第一次完成渲染時呼叫；之後的一般錯誤交給頁面自己處理
        mounted: function () {
            if (failed) return;
            mounted = true;
            clearTimeout(timer);
            var store = storage();
            if (store) store.removeItem(RELOAD_KEY);
        },
        // 渲染崩潰（React 卸載整棵樹）時呼叫：即使已掛載也要顯示並拒絕
        fail: function (reason) {
            fail(reason, true);
        },
        isFailed: function () {
            return failed;
        },
        // 頁面註冊：守門判定失敗時先停掉頁面自己的渲染
        onFail: function (callback) {
            onFail.push(callback);
        },
    };
})();
