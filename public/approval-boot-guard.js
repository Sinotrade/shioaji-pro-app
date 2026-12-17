// approval-boot-guard.js — Agent 交易核可視窗的開機守門（#515）
//
// 一般 script（非 module、不 import 任何東西），比核可頁的 module 先執行。
// 核可頁的 JS 載入失敗、模組初始化丟錯、渲染崩潰，或逾時沒掛載時，
// 不要留一個全白視窗等 Rust 端 15 秒逾時：直接在視窗顯示原因，並對
// 待核可請求回「拒絕」，讓 Agent 立刻拿到結果。
(function () {
    var MOUNT_TIMEOUT_MS = 8000;
    var POLL_MS = 1000;
    var mounted = false;
    var failed = false;
    var denied = {};

    function tauri() {
        return window.__TAURI_INTERNALS__;
    }

    function denyPending() {
        var t = tauri();
        if (!t || typeof t.invoke !== 'function') return;
        t.invoke('agent_approval_pending')
            .then(function (request) {
                if (!request || !request.id || denied[request.id]) return;
                denied[request.id] = true;
                return t.invoke('agent_approval_respond', {
                    id: request.id,
                    approved: false,
                });
            })
            .catch(function () {
                // 指令被拒（例如視窗尚未就緒）就等下一輪；Rust 端逾時仍會拒絕
            });
    }

    function render(reason) {
        var root = document.getElementById('root') || document.body;
        if (!root) return;
        document.documentElement.style.background = '#16181d';
        var box = document.createElement('div');
        box.setAttribute('role', 'alert');
        box.style.cssText =
            'padding:24px;color:#f1f3f5;font:14px/1.6 system-ui,sans-serif;';
        var title = document.createElement('div');
        title.style.cssText = 'font-size:16px;font-weight:600;margin-bottom:8px;';
        title.textContent = '核可視窗無法顯示，已自動拒絕';
        var body = document.createElement('div');
        body.textContent =
            '這個視窗沒有正常載入，無法讓你確認委託內容，所以待核可的 Agent 交易一律拒絕、不會送出。請重新啟動 Shioaji Pro；若仍發生請回報。';
        var detail = document.createElement('div');
        detail.style.cssText = 'margin-top:12px;color:#9aa1ab;font-size:12px;word-break:break-all;';
        detail.textContent = '原因：' + reason;
        box.appendChild(title);
        box.appendChild(body);
        box.appendChild(detail);
        root.replaceChildren(box);
    }

    function fail(reason, force) {
        if (failed || (mounted && !force)) return;
        failed = true;
        render(String(reason || '未知錯誤'));
        denyPending();
        setInterval(denyPending, POLL_MS);
    }

    var timer = setTimeout(function () {
        fail('核可頁面 ' + MOUNT_TIMEOUT_MS / 1000 + ' 秒內沒有載入完成');
    }, MOUNT_TIMEOUT_MS);

    // capture：script／css 載入失敗的 error 事件不會冒泡到 window
    window.addEventListener(
        'error',
        function (event) {
            var target = event && event.target;
            var source = target && (target.src || target.href);
            fail(event && event.message ? event.message : '無法載入 ' + (source || '頁面資源'));
        },
        true,
    );
    window.addEventListener('unhandledrejection', function (event) {
        var reason = event && event.reason;
        fail(reason && reason.message ? reason.message : String(reason));
    });

    window.__sjApprovalBoot = {
        // 核可頁第一次完成渲染時呼叫；之後的一般錯誤交給頁面自己處理
        mounted: function () {
            if (failed) return;
            mounted = true;
            clearTimeout(timer);
        },
        // 渲染崩潰（React 卸載整棵樹）時呼叫：即使已掛載也要顯示並拒絕
        fail: function (reason) {
            fail(reason, true);
        },
        isFailed: function () {
            return failed;
        },
    };
})();
