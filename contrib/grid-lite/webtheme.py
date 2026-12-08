# -*- coding: utf-8 -*-
"""簡易蛛網 網頁版：畫面配色跟著網頁版 Shioaji Pro 的主題（深色／淺色／自訂、紅漲綠跌／綠漲紅跌）。

webhost.page() 送出畫面前呼叫 themable()：把 ui/web-theme.js 整段插在 <head> 最前面，畫面出來之前就把顏色變數設在 <html> 上
（網頁版改主題時那支會收到 storage 事件、馬上跟著換）。ui/app.css 只用這些變數，最前面的 :root 是 web-theme.js 沒跑起來時的
深色備用值，所以這裡不用改 CSS。ui/web-theme.css 有的話插在 </head> 前面（沒有也可以）。
"""
from __future__ import annotations

from pathlib import Path

JS_FILE = "web-theme.js"
CSS_FILE = "web-theme.css"
STYLE_ID = "gl-web-theme"


def themable(html: str, ui_dir: Path) -> str:
    """畫面加上跟著網頁版配色的程式（與樣式）；ui/web-theme.js 不在就原樣（照 app.css 的深色備用值）。"""
    try:
        js = (Path(ui_dir) / JS_FILE).read_text(encoding="utf-8")
    except OSError:
        return html
    try:
        extra = (Path(ui_dir) / CSS_FILE).read_text(encoding="utf-8")
    except OSError:
        extra = ""
    i = html.find("<head>")
    script = "\n<script>\n" + js + "\n</script>"
    html = html[: i + 6] + script + html[i + 6:] if i >= 0 else script + html
    if extra:
        j = html.find("</head>")
        if j >= 0:
            html = html[:j] + f'<style id="{STYLE_ID}">\n' + extra + "\n</style>\n" + html[j:]
    return html
