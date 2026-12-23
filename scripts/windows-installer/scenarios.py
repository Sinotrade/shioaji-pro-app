"""Installs, updates and removes the test installer the way people do.

    uv run --with pillow scripts/windows-installer/scenarios.py <scenario> ...

Leaves a log per scenario and screenshots in C:\\t\\out. Exit 1 = something was wrong.
"""

import os
import shutil
import subprocess
import sys
import time
import traceback
from pathlib import Path

from win import *  # noqa: F403

NEW_VERSION = os.environ["NEW_VERSION"]
OLD_VERSION = os.environ["OLD_VERSION"]
NEW = f'"{T}\\Shioaji.Pro_{NEW_VERSION}_x64-setup.exe"'
UPDATE = "/P /R /UPDATE /ARGS"  # tauri-plugin-updater 2.10.1, passive mode
ZH = {
    "me": "只有我", "all": "所有人", "install": "安裝", "update": "更新", "cancel": "取消", "retry": "重試",
    "desktop": "建立桌面捷徑", "login": "登入 Windows 時啟動", "open": "裝完後開啟", "open_up": "更新後開啟",
    "default": "用預設位置", "change": "變更", "close_app": "幫我關閉 App", "finished": "安裝完成", "running": "還在執行",
    "still": "還沒關閉", "working": "正在", "now": "目前版本", "close": "關閉", "remove": "解除安裝", "removing": "正在解除安裝", "removed": "已解除安裝", "not_removed": "解除安裝沒有完成",
    "data": "一併刪除設定和版面", "bad": "無法寫入", "path": "完整的資料夾",
}
EN = {
    "me": "Only me", "all": "All users", "install": "Install", "update": "Update", "cancel": "Cancel", "retry": "Retry",
    "desktop": "Desktop shortcut", "login": "Start when I sign in", "open": "Open when finished", "open_up": "Open when finished",
    "default": "Use default", "change": "Change", "close_app": "Close it for me", "finished": "Installed", "running": "still running",
    "still": "still open", "working": "ing", "now": "New version", "close": "Close", "remove": "Uninstall", "removing": "Uninstalling", "removed": "Uninstalled", "not_removed": "Uninstall did not finish",
    "data": "Also delete settings and layouts", "bad": "Can't write", "path": "full folder path",
}


def release_file(version, kind="exe"):
    name = f"Shioaji.Pro_{version}_x64-setup.exe" if kind == "exe" else f"Shioaji.Pro_{version}_x64_en-US.msi"
    if not (T / f"old-{name}").exists():
        subprocess.run(["curl", "-sfL", "-o", str(T / f"old-{name}"),
            f"https://github.com/Sinotrade/shioaji-pro-app/releases/download/v{version}/{name}"], check=True)
    return f'"{T}\\old-{name}"'


def run(who, command, seconds=240):
    say(f"[{who.name}] {command.replace(str(T), '')}")
    code = who.start(command).wait(seconds)
    say(f"  exit code {code}")
    return code


def marker(who):
    said = who.ps(f"& '{T}\\marker.ps1' *>&1", "setmarker")
    if said:
        say(f"marker: {said[:400]}")


def expect_one(s, version, scope, folder):
    check(len(s["apps"]) == 1, f"one entry in the Apps list (found {len(s['apps'])})")
    check(len(s["exes"]) == 1 or "Programs" not in folder and "Program Files" not in folder, f"one copy on disk (found {len(s['exes'])})")
    if s["apps"]:
        e = s["apps"][0]
        check(e["version"] == version, f"version is {version} (found {e['version']})")
        check(e["hive"].startswith("HKLM" if scope == "all" else "HKCU"), f"scope is {scope} (found {e['hive']})")
        check((e["location"] or "").strip('"').rstrip("\\").lower() == folder.lower(), f"folder is {folder} (found {e['location']})")


def kept(s):
    check(all(m["ok"] for m in s["settings"]) and s["settings"], "settings folders were kept")


def desktop(s):
    return [x for x in s["links"] if "Desktop" in x["link"]]


def app_opened(who, seconds=40):
    found = wait_for("App opened", apps, seconds) or []
    if check(bool(found), "the App was opened"):
        p = found[0]
        check(p["owner"].lower() == who.name.lower(), f"opened as {who.name} (found {p['owner']})")
        check(not elevated(p["pid"]), "opened without administrator rights")
    return found


def me_dir(who):
    return rf"C:\Users\{who.name}\AppData\Local\Programs\{PRODUCT}"


PF = rf"C:\Program Files\{PRODUCT}"


def gone(who, note):
    say(f"-- after uninstall: {note}")
    time.sleep(6)
    s = snapshot(who)
    check(not s["apps"] and not s["exes"] and not s["links"], "entry, files and shortcuts are gone")
    check(not s["run_user"] and not s["run_all"], "start at sign-in is gone")
    kept(s)


# ---- every page, as a normal user -----------------------------------------
def pages(lang, percent):
    L, lcid = (ZH, 1028) if lang == "zh" else (EN, 1033)
    n = f"{lang}-{percent}"
    if percent != 100:
        set_resolution(1920, 1080)  # Windows offers 150% only on larger screens
        check(set_scale(percent), f"display scale is {percent}%")
    who = User("sjtest", admin=False)
    marker(who)
    write_policy("ConsentPromptBehaviorUser", 0)  # Windows refuses instead of asking
    setup = f"{NEW} /SJLANG={lcid}"

    p = who.start(setup)
    w = window(L["me"])
    w.shot(f"{n}-01-options-only-me")
    check(w.checked(L["me"]) and not w.checked(L["all"]), "'only me' is the default")
    check(w.checked(L["desktop"]) and not w.checked(L["login"]) and w.checked(L["open"]), "default options: shortcut on, sign-in off, open on")
    check(text(w.edit()) == me_dir(who), f"default folder {text(w.edit())}")
    say("keyboard")
    w.front()
    press(TAB, 2)
    w.grab(f"{n}-02-keyboard-focus")
    order = []
    for _ in range(8):
        order.append(w.focus())
        w.grab(f"{n}-23-focus-{len(order)}")
        press(TAB)
    want = [L["me"], "folder", L["change"], L["desktop"], L["login"], L["open"], L["install"], L["cancel"]]
    check(order == want, f"Tab order {order}")
    check(w.focus() == L["me"], f"Tab goes round to {w.focus()}")
    for h, what in ((w.find(L["install"], "Button"), "install"), (w.find(L["cancel"], "Button"), "cancel")):
        l, t, r_, b = rect(h)
        u.SetCursorPos((l + r_) // 2, (t + b) // 2)
        time.sleep(0.6)
        w.grab(f"{n}-24-{what}-hover")
        u.mouse_event(2, 0, 0, 0, 0)
        time.sleep(0.4)
        w.grab(f"{n}-25-{what}-pressed")
        u.SetCursorPos(l - 200, t - 200)  # let go outside: no click
        time.sleep(0.2)
        u.mouse_event(4, 0, 0, 0, 0)
        time.sleep(0.4)
    check(p.code() is None and w.has(L["me"]), "a press that is let go outside does nothing")
    send(w.h, 0x28, w.find(L["me"], "Button"), 1)  # WM_NEXTDLGCTL
    press(DOWN)
    check(w.checked(L["all"]), "arrow key moves to 'all users'")
    time.sleep(0.4)
    w.shot(f"{n}-03-options-all-users")
    check(text(w.edit()) == PF, f"folder follows the choice: {text(w.edit())}")
    w.click(L["install"])
    time.sleep(4)
    w = window(L["all"])
    check(p.code() is None and w and w.checked(L["all"]), "refused administrator prompt returns to the same page")
    w.click(L["me"])
    check(text(w.edit()) == me_dir(who), "folder follows back")
    w.set_text(w.edit(), PF)
    check(w.has(L["bad"]) and not u.IsWindowEnabled(w.button(1)), "folder without write access is refused")
    w.shot(f"{n}-04-folder-error")
    w.set_text(w.edit(), r"apps\x")
    check(w.has(L["path"]), "incomplete path is refused")
    w.set_text(w.edit(), r"C:\sjcustom\Shioaji Pro")
    check(u.IsWindowEnabled(w.button(1)), "own folder is accepted")
    check(not Path(r"C:\sjcustom").exists(), "checking does not create the folder")
    w.set_text(w.edit(), PF)
    w.click(L["default"])
    check(text(w.edit()) == me_dir(who), "'use default' restores the folder")
    w.click(L["login"])
    w.click(L["open"])
    w.front()
    press(ENTER)
    say("Enter pressed with the focus on a check box")
    if check(wait_for("progress page", lambda: next((x for x in setups() if x.has(L["working"]) and not x.has(L["me"])), None), 20, 0.05), "progress page"):
        for i in range(3):
            try:
                setups()[0].grab(f"{n}-05-progress-{i}")
            except Exception as e:
                say(f"  progress screenshot: {e}")
            if i == 0:
                buttons = [text(h) for w in setups() if w.has(L["working"]) for h in w.controls() if cls(h) == "Button"]
                check(not buttons, f"no button on the progress page, none could be pressed there (found {buttons})")
            time.sleep(0.6)
    w = window(L["finished"], 120)
    w.shot(f"{n}-06-finish")
    press(ESC)
    check(p.wait(20) == 0, f"exit code 0 after closing the finish page (found {p.code()})")
    s = snapshot(who)
    expect_one(s, NEW_VERSION, "me", me_dir(who))
    check(len(desktop(s)) == 1, "desktop shortcut")
    check(len(s["links"]) == 2, "start menu shortcut")
    check(s["run_user"] == f'"{me_dir(who)}\\{APP}"' and not s["run_all"], "start at sign-in for this user")

    say("-- same version again")
    p = who.start(setup)
    w = window(L["now"])
    w.shot(f"{n}-07-reinstall")
    press(ESC)
    check(p.wait(20) is not None, "Esc closes the installer")
    run(who, f'"{me_dir(who)}\\uninstall.exe" /S')
    gone(who, "per user")

    say("-- update over an older version while the App is open")
    run(who, f"{release_file(OLD_VERSION)} /S")
    app = who.start(f'"{me_dir(who)}\\{APP}"')
    time.sleep(8)
    say(f"  old App running: {bool(apps())}")
    p = who.start(setup)
    w = window(L["now"])
    check(w.has(OLD_VERSION) and w.has(NEW_VERSION), "old and new version are shown")
    w.shot(f"{n}-08-update")
    w.click(L["update"])
    w = window(L["running"])
    w.shot(f"{n}-09-app-running")
    w.front()
    press(ENTER)  # Retry is the default button
    time.sleep(0.5)
    check(w.has(L["still"]) and bool(apps()), "Retry with the App open stays and explains")
    w.shot(f"{n}-10-app-still-running")
    w.click(L["close_app"])
    check(p.wait(120) == 0, "update finished")
    app_opened(who)
    check(not setups(), "no finish page when the App was opened")
    time.sleep(3)
    stop_apps()
    expect_one(snapshot(who), NEW_VERSION, "me", me_dir(who))
    uninstall_pages(who, lang, percent)


# ---- the in-app updater ----------------------------------------------------
def update_me(version=None):
    version = version or OLD_VERSION
    who = User("sjtest", admin=False)
    marker(who)
    run(who, f"{release_file(version)} /S")
    before = snapshot(who)
    folder = before["apps"][0]["location"].strip('"')
    for x in desktop(before):
        Path(x["link"]).unlink()
    who.ps("New-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue", "mkrun")
    who.ps(f"Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name '{PRODUCT}' -Value 'keep-me'", "setrun")
    check(run(who, f"{NEW} {UPDATE}") == 0, "updater exit code 0")
    app_opened(who)
    stop_apps()
    s = snapshot(who)
    expect_one(s, NEW_VERSION, "me", folder)
    kept(s)
    check(not desktop(s), "deleted desktop shortcut stays deleted")
    check(s["run_user"] == "keep-me", "start at sign-in is unchanged")
    run(who, f'"{folder}\\uninstall.exe" /S')
    gone(who, "after update")
    if version == OLD_VERSION:
        say("-- updater arguments while the App is still running")
        run(who, f"{release_file(version)} /S")
        who.start(f'"{folder}\\{APP}"')
        old = {p["pid"] for p in wait_for("old App", apps, 30) or []}
        time.sleep(8)
        check(bool(old), "the old App runs")
        check(run(who, f"{NEW} {UPDATE}") == 0, "updater exit code 0")
        found = app_opened(who)
        check(found and not old & {p["pid"] for p in found}, "it is a new process")
        stop_apps()
        expect_one(snapshot(who), NEW_VERSION, "me", folder)
        run(who, f'"{folder}\\uninstall.exe" /S')
        gone(who, "after update of a running App")
        say("-- the way back: an update with the stock installer over ours")
        stock = next(T.glob("stock_*_setup.exe"))
        run(who, f"{NEW} /S")
        check(run(who, f'"{stock}" {UPDATE}') == 0, "stock installer exit code 0")
        app_opened(who)
        stop_apps()
        s = snapshot(who)
        expect_one(s, stock.name.split("_")[1], "me", folder)
        kept(s)
        run(who, f'"{folder}\\uninstall.exe" /S')
        gone(who, "after the stock installer")


def update_all_admin():
    """Installed for all users in an own folder; the user has an administrator account."""
    who = User("sjadmin", admin=True)
    marker(who)
    folder = r"C:\sjapps\Shioaji Pro"
    write_policy("ConsentPromptBehaviorAdmin", 0)  # Windows agrees instead of asking
    run(Me(), f"{release_file(OLD_VERSION)} /S /AllUsers")
    # v0.1.65 ignores /D= (fixed later upstream): move it like an own folder choice.
    stop_apps()
    shutil.move(PF, folder)
    ps(f"Remove-Item 'C:\\Users\\Public\\Desktop\\{PRODUCT}.lnk','C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\{PRODUCT}.lnk'")
    ps(f"$k='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{PRODUCT}';"
       f"Set-ItemProperty $k InstallLocation '\"{folder}\"'; Set-ItemProperty $k UninstallString '\"{folder}\\uninstall.exe\"';"
       f"Set-Item 'HKLM:\\SOFTWARE\\sinotrade\\{PRODUCT}' '{folder}'")
    filtered = who.ps("whoami /groups", "groups")
    check("Medium Mandatory Level" in filtered, "test account runs without administrator rights until Windows agrees")
    check(run(who, f"{NEW} {UPDATE}") == 0, "updater exit code 0")
    app_opened(who)
    stop_apps()
    s = snapshot(who)
    expect_one(s, NEW_VERSION, "all", folder)
    check(Path(folder, APP).exists() and not Path(PF).exists() and not Path(me_dir(who)).exists(), "only the own folder is used")
    kept(s)
    say("-- uninstall asks for administrator rights by itself")
    run(who, f'"{folder}\\uninstall.exe" /S')
    time.sleep(10)
    check(not Path(folder, APP).exists(), "own folder was cleaned")
    gone(who, "all users")


def update_all_refused():
    """Installed for all users; an employee without administrator rights updates."""
    who = User("sjtest", admin=False)
    marker(who)
    write_policy("ConsentPromptBehaviorUser", 0)
    run(Me(), f"{release_file(OLD_VERSION)} /S /AllUsers")
    code = run(who, f"{NEW} {UPDATE}")
    check(code not in (0, None), f"updater reports that nothing was installed (exit {code})")
    app_opened(who)
    stop_apps()
    s = snapshot(who)
    expect_one(s, OLD_VERSION, "all", PF)
    kept(s)


# ---- all users from the wizard --------------------------------------------
def wizard_all():
    L = ZH
    who = User("sjadmin", admin=True)
    marker(who)
    write_policy("ConsentPromptBehaviorAdmin", 0)
    p = who.start(f"{NEW} /SJLANG=1028")
    w = window(L["me"])
    w.click(L["all"])
    w.click(L["login"])
    w.click(L["open"])
    w.click(L["install"])
    x = wait_for("administrator copy", lambda: next((x for x in setups() if x.has("正在")), None), 30, 0.05)
    if check(x, "progress in the administrator copy"):
        check(x.pid != p.pid and elevated(x.pid) and not elevated(p.pid), "only the second copy has administrator rights")
        check(len(setups()) == 1, "only one window is visible")
        x.grab("zh-100-11-all-users-progress")
    w = window(L["finished"], 120)
    check(w.pid == p.pid, "finish page is back in the first copy")
    w.shot("zh-100-12-all-users-finish")
    w.click("開啟 Shioaji Pro")
    check(p.wait(20) == 0, f"exit code 0 (found {p.code()})")
    app_opened(who)
    stop_apps()
    s = snapshot(who)
    expect_one(s, NEW_VERSION, "all", PF)
    check(s["run_all"] == f'"{PF}\\{APP}"' and not s["run_user"], "start at sign-in for all users")
    check(len(desktop(s)) == 1 and "Public" in desktop(s)[0]["link"], "public desktop shortcut")
    say("-- App open while an all-users install is updated")
    who.start(f'"{PF}\\{APP}"')
    time.sleep(6)
    p = who.start(f"{NEW} /SJLANG=1028")
    w = window("這台電腦已經安裝過")
    w.shot("zh-100-13-reinstall-all-users")
    w.click(L["install"])
    w = window(L["running"])
    w.click(L["close_app"])
    check(p.wait(120) == 0, "finished")
    app_opened(who)
    stop_apps()
    expect_one(snapshot(who), NEW_VERSION, "all", PF)
    run(who, f'"{PF}\\uninstall.exe" /S')
    time.sleep(8)
    gone(who, "all users")


# ---- silent ----------------------------------------------------------------
def silent():
    who = User("sjtest", admin=False)
    marker(who)
    check(run(who, f"{NEW} /S") == 0, "normal user /S")
    s = snapshot(who)
    expect_one(s, NEW_VERSION, "me", me_dir(who))
    check(len(s["links"]) == 2, "both shortcuts")
    check(not apps(), "the App is not opened")
    for x in desktop(s):
        Path(x["link"]).unlink()
    check(run(who, f"{NEW} /S") == 0, "/S again")
    check(not desktop(snapshot(who)), "deleted desktop shortcut stays deleted")
    run(who, f'"{me_dir(who)}\\uninstall.exe" /S')
    gone(who, "normal user")
    check(run(who, f"{NEW} /S /NS /CurrentUser /D=C:\\sjapps\\My App") == 0, "/NS /D=")
    s = snapshot(who)
    check(Path(r"C:\sjapps\My App", APP).exists() and not s["links"], "/D= folder used, /NS makes no shortcuts")
    run(who, r'"C:\sjapps\My App\uninstall.exe" /S')
    time.sleep(6)
    check(not Path(r"C:\sjapps\My App").exists(), "/D= folder removed")
    say("-- administrator")
    check(run(Me(), f"{NEW} /S") == 0, "administrator /S")
    expect_one(snapshot(who), NEW_VERSION, "all", PF)
    run(Me(), f'"{PF}\\uninstall.exe" /S')
    gone(who, "administrator")
    same_folder_again(who, r"C:\sjapps\My App")


def same_folder_again(who, folder):
    """/S after an uninstall uses the folder chosen before: the published installer does, and so does ours."""
    for name, file, version in (("published", release_file(OLD_VERSION), OLD_VERSION), ("new", NEW, NEW_VERSION)):
        say(f"-- {name} installer: /S without a folder after an uninstall from {folder}")
        check(run(who, f"{file} /S") == 0, "exit code 0")
        expect_one(snapshot(who), version, "me", folder)
        found = sorted(x.name for x in Path(folder).iterdir()) if Path(folder).exists() else []
        check({APP, "shioaji.exe", "mkcert.exe", "uninstall.exe"} <= set(found), f"every program is there: {found}")
        check(not Path(me_dir(who)).exists(), "nothing in the usual folder")
        run(who, f'"{folder}\\uninstall.exe" /S')
        time.sleep(6)
        check(not Path(folder).exists(), "folder removed")


def uninstall_pages(who, lang, percent):
    """The pages of the uninstaller, and what its check box really deletes."""
    L, n, tick = ZH if lang == "zh" else EN, f"{lang}-{percent}", percent != 100
    folder, home = me_dir(who), rf"C:\Users\{who.name}"
    # These computers have an English Windows: without the switch it is English.
    remove = f'"{folder}\\uninstall.exe"' + (" /SJLANG=1028" if lang == "zh" else "")
    data = [Path(rf"{home}\AppData\{x}\com.sinotrade.shioaji-pro\installer-test-marker.txt") for x in ("Roaming", "Local")]
    agent = Path(rf"{home}\.shioaji-pro\keep.txt")
    who.ps(f"New-Item -ItemType Directory -Force '{agent.parent}' | Out-Null; Set-Content '{agent}' keep", "agent")

    say("-- uninstall: cancel")
    who.start(remove)
    w = window(L["data"])
    check(not w.checked(L["data"]), "the box is off at first")
    check(w.has(folder) and w.has(L["me"]), "folder and account are shown")
    w.shot(f"{n}-40-uninstall")
    inside(w, L["remove"])
    order = []
    w.front()
    press(TAB, 2)
    for _ in range(3):
        order.append(w.focus())
        press(TAB)
    check(order == [L["data"], L["remove"], L["cancel"]], f"Tab order {order}")
    w.grab(f"{n}-41-uninstall-focus")
    press(ESC)
    time.sleep(2)
    check(not setups() and Path(folder, APP).exists(), "Esc closes it, nothing was removed")

    if percent == 100:
        say("-- uninstall: the App is open and stays open")
        who.start(f'"{folder}\\{APP}"')
        app_opened(who)
        time.sleep(5)
        who.start(remove)
        window(L["data"]).click(L["remove"])
        ask = wait_for("question about the App", lambda: next(((w, h) for w in setups() for h in w.controls()
                       if cls(h) == "Button" and text(h).replace("&", "") == "Cancel" and not w.has(L["data"])), None), 30)
        if check(bool(ask), "asks before it closes the App"):
            ask[0].press_button(ask[1])
            w = window(L["not_removed"])
            if check(bool(w), "the window says that it did not finish"):
                w.shot(f"{n}-42-uninstall-failed")
                w.click(L["close"])
                time.sleep(2)
            check(not setups() and Path(folder, APP).exists() and bool(apps()), "Close ends it, the App is untouched")
        stop_apps()

    say(f"-- uninstall: {'with' if tick else 'without'} the data")
    who.start(remove)
    w = window(L["data"])
    if tick:
        w.click(L["data"])
        check(w.checked(L["data"]), "the box can be ticked")
        w.shot(f"{n}-43-uninstall-ticked")
    w.front()
    u.PostMessageW(w.find(L["remove"], "Button"), 0xF5, 0, 0)  # BM_CLICK: the next page is only there for a moment
    end, seen = time.time() + 5, False
    while time.time() < end and not seen:
        seen = any(x.has(L["removing"]) for x in setups())
        if seen:
            w.grab(f"{n}-44-uninstall-progress")
    say(f"  progress page seen: {seen}")
    w = window(L["removed"], 60)
    if not check(bool(w), "last page"):
        return
    check(w.has(folder) and not w.has("還有檔案") and not w.has("Some files"), f"says where it was removed {w.texts()}")
    w.shot(f"{n}-45-uninstalled")
    inside(w, L["close"])
    if tick:
        press(ESC)
    else:
        w.click(L["close"])
    time.sleep(3)
    check(not setups(), f"{'Esc' if tick else 'Close'} ends the uninstaller")
    s = snapshot(who)
    check(not s["apps"] and not s["exes"] and not s["links"] and not Path(folder).exists(), "entry, files and shortcuts are gone")
    check([x.exists() for x in data] == [not tick] * 2, f"data folders are {'deleted' if tick else 'kept'} {[str(x) for x in data if x.exists()]}")
    check(agent.exists(), ".shioaji-pro is kept")


def inactive(w, name):
    """For the record: the colour of the title bar while another window is in use."""
    w.front()
    u.keybd_event(0x87, 0, 0, 0)
    u.keybd_event(0x87, 0, 2, 0)
    u.SetForegroundWindow(u.GetShellWindow())
    time.sleep(1)
    w.grab(name)
    with Image.open(OUT / f"{name}.png") as picture:
        say(f"  in front: {u.GetForegroundWindow() == w.h}, title bar {picture.getpixel((picture.width // 2, 12))}")


# ---- an .msi install is replaced ------------------------------------------
def from_msi():
    who = User("sjadmin", admin=True)
    marker(who)
    write_policy("ConsentPromptBehaviorAdmin", 0)
    msi = f'msiexec.exe /i {release_file(OLD_VERSION, "msi")} /qn /norestart'
    run(Me(), msi)
    snapshot(who)
    p = who.start(f"{NEW} /SJLANG=1028")
    w = window("目前版本")
    w.shot("zh-100-14-from-msi")
    w.click(ZH["update"])
    check(p.wait(180) == 0, "finished")
    app_opened(who)
    stop_apps()
    s = snapshot(who)
    expect_one(s, NEW_VERSION, "all", PF)
    check(len(s["links"]) == 2, "both shortcuts")
    kept(s)
    run(who, f'"{PF}\\uninstall.exe" /S')
    gone(who, "after msi")
    say("-- silent, but Windows refuses to remove the .msi copy")
    run(Me(), msi)
    policy = "'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Installer'"
    ps(f"New-Item -Force {policy} | Out-Null; Set-ItemProperty {policy} DisableMSI 2")
    code = run(Me(), f"{NEW} /S")
    ps(f"Remove-ItemProperty {policy} DisableMSI")
    check(code not in (0, None), f"stops with an error (exit {code})")
    expect_one(snapshot(who), OLD_VERSION, "all", PF)
    say("-- silent, but the disk is full")
    # Windows may free space of its own when the disk gets full: fill that as well, until it stays full.
    free, fillers, calm = lambda: shutil.disk_usage("C:\\").free // 2**20, [], 0
    while calm < 5 and len(fillers) < 20:
        if free() > 40:
            fillers.append(Path(rf"C:\sjfiller{len(fillers)}"))
            subprocess.run(["fsutil", "file", "createnew", str(fillers[-1]), str((free() - 30) * 2**20)], stdout=subprocess.DEVNULL, check=True)
            calm = 0
        time.sleep(2)
        calm += 1
    before = free()
    code = run(Me(), f"{NEW} /S")
    say(f"  free before: {before} MB, after: {free()} MB, files to fill the disk: {len(fillers)}")
    for filler in fillers:
        filler.unlink()
    check(code not in (0, None), f"stops before the .msi copy is removed (exit {code})")
    expect_one(snapshot(who), OLD_VERSION, "all", PF)
    say("-- silent, as administrator")
    check(run(Me(), f"{NEW} /S") == 0, "administrator /S over .msi")
    expect_one(snapshot(who), NEW_VERSION, "all", PF)


# ---- two copies from the old update problem --------------------------------
def two_copies():
    who = User("sjtest", admin=False)
    marker(who)
    write_policy("ConsentPromptBehaviorUser", 0)
    run(Me(), f"{release_file('0.1.64')} /S /AllUsers")
    run(who, f"{release_file(OLD_VERSION)} {UPDATE}")
    time.sleep(5)
    stop_apps()
    s = snapshot(who)
    say(f"old updater left {len(s['apps'])} entries")
    code = run(who, f"{NEW} {UPDATE}")
    time.sleep(8)
    stop_apps()
    after = snapshot(who)
    check(len(after["apps"]) == len(s["apps"]) and len(after["exes"]) == len(s["exes"]), f"no further copy (exit {code})")


# ---- looks: high contrast, other display scales ----------------------------
def inside(w, label):
    """The button `label` can be seen completely."""
    h = next(h for h in w.controls() if cls(h) == "Button" and text(h) == label)
    r, area = rect(h), W.RECT()
    u.GetClientRect(w.h, C.byref(area))
    corner = W.POINT(0, 0)
    u.ClientToScreen(w.h, C.byref(corner))
    check(r[0] >= corner.x and r[1] >= corner.y and r[2] <= corner.x + area.right and r[3] <= corner.y + area.bottom, f"button {label} is inside the window")


def looks():
    who = User("sjtest", admin=False)
    marker(who)
    p = who.start(f"{NEW} /SJLANG=2052")
    check(window(ZH["me"]), "Simplified Chinese Windows gets Chinese")
    press(ESC)
    p.wait(10)
    p = who.start(NEW)
    check(window(EN["me"]), "without /SJLANG the Windows language decides (English here)")
    setups()[0].front()
    press(ESC)
    p.wait(10)
    say("-- the other display scales")
    run(who, f"{release_file(OLD_VERSION)} /S")
    for percent, size in ((125, (1920, 1080)), (175, (1920, 1080)), (200, screen_for_200())):
        if not size:
            say(f"NOT TESTED {percent}%: this computer offers no screen that is large enough")
            continue
        set_resolution(*size)
        if not check(set_scale(percent), f"display scale is {percent}%"):
            continue
        check(not setups(), "no window is left from before")
        p = who.start(f"{NEW} /SJLANG=1028")
        w = window(ZH["now"])
        w.shot(f"zh-{percent}-08-update")
        inside(w, ZH["update"])
        w.click(ZH["cancel"])
        check(p.wait(10) is not None and not setups(), "closed")
        p = Me().start(f"{NEW} /CurrentUser /SJLANG=1028")
        w = window(ZH["me"])
        w.shot(f"zh-{percent}-01-options")
        inside(w, ZH["install"])
        w.set_text(w.edit(), "x")
        w.shot(f"zh-{percent}-04-error")
        w.click(ZH["cancel"])
        check(p.wait(10) is not None and not setups(), "closed")
    say("-- the display scale changes while the window is open")
    set_resolution(1920, 1080)
    for first, then in ((100, 175), (175, 100)):
        check(set_scale(first), f"display scale is {first}%")
        p = Me().start(f"{NEW} /CurrentUser /SJLANG=1028")
        w = window(ZH["me"])
        before = [(h, rect(h)[2] - rect(h)[0], rect(h)[3] - rect(h)[1]) for h in w.controls()]
        check(set_scale(then), f"display scale is {then}%")
        w.shot(f"zh-{first}-to-{then}-31-options")
        inside(w, ZH["install"])
        check(before == [(h, rect(h)[2] - rect(h)[0], rect(h)[3] - rect(h)[1]) for h in w.controls()], "every control keeps its size")
        w.click(ZH["cancel"])
        check(p.wait(10) is not None and not setups(), "closed")
    set_scale(100)
    set_resolution(1024, 768)
    high_contrast(True)
    me = Me()
    for lang, L in (("zh", ZH), ("en", EN)):
        p = me.start(f"{NEW} /CurrentUser /SJLANG={1028 if lang == 'zh' else 1033}")
        w = window(L["me"])
        w.shot(f"{lang}-100-16-high-contrast")
        w.front()
        press(TAB, 2)
        w.grab(f"{lang}-100-17-high-contrast-focus")
        w.set_text(w.edit(), "x")
        w.shot(f"{lang}-100-18-high-contrast-error")
        press(ESC)
        p.wait(10)
    run(me, f"{release_file(OLD_VERSION)} /S /CurrentUser")
    p = me.start(f"{NEW} /SJLANG=1028")
    w = window(ZH["now"])
    w.shot("zh-100-29-high-contrast-update")
    w.click(ZH["open_up"])
    w.click(ZH["update"])
    if check(window("更新完成", 60), "updates in high contrast"):
        setups()[-1].shot("zh-100-30-high-contrast-finish")
    press(ESC)
    p.wait(10)
    folder = rf"{os.environ['LOCALAPPDATA']}\Programs\{PRODUCT}"
    me.start(f'"{folder}\\uninstall.exe" /SJLANG=1028')
    w = window(ZH["data"])
    w.shot("zh-100-46-high-contrast-uninstall")
    w.click(ZH["remove"])
    if check(window(ZH["removed"], 60), "uninstalls in high contrast"):
        setups()[-1].shot("zh-100-47-high-contrast-uninstalled")
    press(ESC)
    time.sleep(2)
    high_contrast(False)
    say("-- the uninstaller at the other display scales")
    run(me, f"{NEW} /S /CurrentUser")
    set_resolution(1920, 1080)
    for percent in (100, 125, 175):
        check(set_scale(percent), f"display scale is {percent}%")
        for lang, L, lcid in (("zh", ZH, 1028), ("en", EN, 1033)):
            me.start(f'"{folder}\\uninstall.exe" /SJLANG={lcid}')
            w = window(L["data"])
            inside(w, L["remove"])
            if percent == 100:
                inactive(w, f"{lang}-100-48-another-window-in-use")
            else:
                w.shot(f"{lang}-{percent}-40-uninstall")
            w.click(L["cancel"])
            time.sleep(2)
            check(not setups(), "closed")
    set_scale(100)
    run(me, f'"{folder}\\uninstall.exe" /S')


# ---- all users in an own folder: nobody else may change the App -------------
def try_to_change(who, folder, parent=None):
    """What a program of an ordinary account could try. Returns what worked."""
    out = who.ps(f"""
$d = '{folder}'; $ErrorActionPreference = 'Stop'
try {{ Set-Content "$d\\planted.dll" x; 'new file' }} catch {{}}
try {{ [IO.File]::Open("$d\\{APP}", 'Open', 'Write').Close(); 'write App' }} catch {{}}
try {{ Rename-Item "$d\\uninstall.exe" gone.exe; 'rename uninstaller' }} catch {{}}
try {{ Rename-Item $d moved; 'move folder' }} catch {{}}
{f"try {{ Rename-Item '{parent}' sjmoved; 'move parent' }} catch {{}}" if parent else ''}
if (Test-Path "$d\\{APP}") {{ 'can read' }}
""", "attack")
    say(f"  ordinary account could: {out.split()}")
    return [x.strip() for x in out.splitlines() if x.strip() != "can read"], "can read" in out


def folders():
    who = User("sjtest", admin=False)
    marker(who)
    write_policy("ConsentPromptBehaviorUser", 0)
    who.ps(r"New-Item -ItemType Directory C:\sjopen, 'C:\sjempty\Shioaji Pro', 'C:\sjfull' | Out-Null; Set-Content C:\sjfull\version.dll x; cmd /c mklink /J C:\sjlink C:\sjopen", "mkdirs")
    say("-- the options page")
    for lang, L, lcid in (("zh", ZH, 1028), ("en", EN, 1033)):
        p = who.start(f"{NEW} /SJLANG={lcid}")
        w = window(L["me"])
        w.click(L["all"])
        text_ = "其他帳號可以更改" if lang == "zh" else "Other accounts can change"
        for folder, ok in ((r"C:\sjopen\Shioaji Pro", False), (r"C:\sjfull", False), (r"C:\sjlink\Shioaji Pro", False),
                           (r"C:\sjnew\..\sjopen\Shioaji Pro", False),
                           (r"C:\sjnew\apps\Shioaji Pro", True), (r"C:\Shioaji Pro", True), (PF, True)):
            w.set_text(w.edit(), folder)
            check(w.has(text_) != ok and bool(u.IsWindowEnabled(w.button(1))) == ok, f"{folder} is {'accepted' if ok else 'refused'}")
            if folder == r"C:\sjopen\Shioaji Pro":
                w.shot(f"{lang}-100-20-shared-folder-error")
        press(ESC)
        p.wait(10)
    check(not Path(r"C:\sjnew").exists(), "checking does not create the folder")

    for folder in (r"C:\sjopen\Shioaji Pro", r"C:\sjfull", r"C:\sjlink\Shioaji Pro"):
        check(run(Me(), f"{NEW} /S /AllUsers /D={folder}") not in (0, None), "silent: open folder stops with an error")
        check(not Path(folder, APP).exists(), "nothing was installed there")
    check(not snapshot(who)["apps"], "no entry was left")

    say("-- new folders get their own permissions")
    folder = r"C:\sjnew\apps\Shioaji Pro"
    check(run(Me(), f"{NEW} /S /AllUsers /D={folder}") == 0, "installed in a new folder")
    say(ps(f"icacls 'C:\\sjnew'; icacls '{folder}'; icacls '{folder}\\{APP}'; (Get-Acl '{folder}').Owner"))
    worked, readable = try_to_change(who, folder, r"C:\sjnew")
    check(not worked and readable, "an ordinary account can run but not change it")
    check(run(Me(), f"{NEW} /S") == 0, "update in place")
    check(try_to_change(who, folder, r"C:\sjnew") == ([], True), "still protected after an update")
    who.start(f'"{folder}\\{APP}"')
    app_opened(who)
    stop_apps()
    run(Me(), f'"{folder}\\uninstall.exe" /S')
    time.sleep(6)
    check(not Path(folder).exists(), "own folder was removed")

    say("-- a parent where everybody may add files but nobody can move the App away")
    folder = r"C:\Users\Public\Shioaji Pro"
    check(run(Me(), f"{NEW} /S /AllUsers /D={folder}") == 0, "installed below the public folder")
    check(try_to_change(who, folder, r"C:\Users\Public") == ([], True), "protected there as well")
    run(Me(), f'"{folder}\\uninstall.exe" /S')
    time.sleep(6)

    say("-- an empty folder that an ordinary account made")
    folder = r"C:\sjempty"
    who.ps(r"Remove-Item 'C:\sjempty\Shioaji Pro'", "rm")
    check(run(Me(), f"{NEW} /S /AllUsers /D={folder}") == 0, "installed")
    check(try_to_change(who, folder) == ([], True), "protected")
    run(Me(), f'"{folder}\\uninstall.exe" /S')
    time.sleep(6)
    ps(r"Remove-Item -Recurse -Force C:\sjnew, C:\sjopen, C:\sjfull, C:\sjempty -ErrorAction SilentlyContinue; cmd /c rmdir C:\sjlink; exit 0")


def close_refused():
    """All users, App open, 'close it for me', but nobody approves."""
    L = ZH
    who = User("sjtest", admin=False)
    marker(who)
    write_policy("ConsentPromptBehaviorUser", 0)
    run(Me(), f"{release_file(OLD_VERSION)} /S /AllUsers")
    stop_apps()
    say("-- App started through another path")
    ps(f"cmd /c mklink /J C:\\sjlink '{PF}'")
    who.start(rf'"C:\sjlink\{APP}"')
    before = wait_for("App", apps, 30)
    time.sleep(5)
    say(f"  running as {before[0]['path']}")
    p = who.start(f"{NEW} /SJLANG=1028")
    w = window(L["now"])
    w.click(L["update"])
    w = window(L["running"])
    w.click(L["close_app"])
    time.sleep(4)
    w = window(L["running"])
    check(p.code() is None and w and w.has(L["running"]), "refused: the page stays")
    check([x["pid"] for x in apps()] == [x["pid"] for x in before], "refused: the App was never closed")
    w.shot("zh-100-21-close-refused")
    press(ESC)
    p.wait(10)
    stop_apps()
    ps("cmd /c rmdir C:\\sjlink")
    expect_one(snapshot(who), OLD_VERSION, "all", PF)


def silent_all_users():
    """/S /AllUsers by an administrator who has a copy of his own."""
    me = Me()
    check(run(me, f"{NEW} /S /CurrentUser") == 0, "own copy")
    check(run(me, f"{NEW} /S /AllUsers") == 0, "/S /AllUsers")
    check(Path(PF, APP).exists(), "installed for all users")
    check(read_hklm(rf"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{PRODUCT}", "DisplayVersion") == NEW_VERSION, "entry for all users")
    run(me, f'"{os.environ["LOCALAPPDATA"]}\\Programs\\{PRODUCT}\\uninstall.exe" /S')
    time.sleep(5)
    check(Path(PF, APP).exists(), "removing the own copy leaves the other")


def msi_restart():
    """Windows Installer wants a restart because a program holds an old file."""
    trace = Path(os.environ["TEMP"], "sj-trace.txt")
    # Otherwise Windows Installer ends the program that holds the file.
    policy = "'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Installer'"
    ps(f"New-Item -Force {policy} | Out-Null; Set-ItemProperty {policy} DisableAutomaticApplicationShutdown 1")
    for running, name in ((True, "a program that still runs"), (False, "a file that another program has locked")):
        say(f"-- {name}")
        run(Me(), f'msiexec.exe /i {release_file(OLD_VERSION, "msi")} /qn /norestart')
        if running:  # started but not going on: Windows can move the file, not delete it
            holder = subprocess.Popen([f"{PF}\\mkcert.exe"], creationflags=4)
        else:
            holder = lock(f"{PF}\\mkcert.exe")
        trace.unlink(missing_ok=True)
        result = run(Me(), f'"{T}\\trace-setup.exe" /S')
        lines = trace.read_text(errors="replace").splitlines() if trace.exists() else []
        removal = next((x for x in lines if x.startswith("msiexec")), "msiexec not run")
        say(f"  {removal}, holder still running: {holder.poll() is None}")
        pending = read_hklm(r"SYSTEM\CurrentControlSet\Control\Session Manager", "PendingFileRenameOperations") or []
        doomed = [x for x in pending if PF.lower() in x.lower()]
        say(f"  to be deleted at the restart: {[x for x in pending if x and '~nsu' not in x]}")
        # 3010 only when the old file has to stay; one that can be moved gives 0.
        if running:
            check(result == 0 and Path(PF, APP).exists(), "installs although a program from the folder still runs")
            check(not [x for x in doomed if x.lower().endswith(".exe")], "the restart deletes none of the new programs")
        else:
            check("3010" in removal, "Windows Installer asked for a restart")
            check(result not in (0, None), "stops when the restart would delete the new file")
        holder.terminate()
        holder.wait()
        if running:
            run(Me(), f'"{PF}\\uninstall.exe" /S')
            time.sleep(6)

    say("-- again without a restart")
    check(run(Me(), f"{NEW} /S") not in (0, None), "still stops")
    check(not Path(PF, APP).exists(), "nothing was installed")

    say("-- a list of our own: what stops the setup and what does not")
    before = pending_list()
    shutil.rmtree(PF, ignore_errors=True)
    Path(PF, "plugins").mkdir(parents=True)
    prefix = "\\??\\"
    for entries, ok, name in (
            ([prefix + rf"{PF}\plugins\old.dll", ""], False, "a file in a subfolder to delete"),
            ([prefix + r"C:\x.tmp", "", prefix + r"C:\y.tmp", "!" + prefix + rf"{PF}\mkcert.exe"], False, "a file to replace, last on the list"),
            ([prefix + rf"{PF}\plugins", "", prefix + rf"{PF} 2\a.dll", "", prefix + r"C:\Config.Msi\a.rbf", ""], True, "a folder, a similar name and other programs"),
            ([], True, "no list")):
        pending_list(entries)
        code = run(Me(), f"{NEW} /S")
        check((code == 0) == ok and Path(PF, APP).exists() == ok, f"{name}: {'installs' if ok else 'stops'} (exit {code})")
        if ok:
            run(Me(), f'"{PF}\\uninstall.exe" /S')
            time.sleep(6)
            shutil.rmtree(PF, ignore_errors=True)
    pending_list([x for i in range(0, len(before) - 1, 2) for x in before[i:i + 2] if PF.lower() not in "".join(before[i:i + 2]).lower()])

    say("-- any file that is left counts, not only programs")
    # A shortcut is removed in another way; whatever Windows Installer does with
    # it, setup may only go on when nothing in the folder is on the list.
    for kind in (".json", ".lnk"):
        pending_list([])
        run(Me(), f'msiexec.exe /i {release_file(OLD_VERSION, "msi")} /qn /norestart')
        file = next((x for x in Path(PF).rglob(f"*{kind}")), None)
        if not check(file is not None, f"the .msi has a {kind} file"):
            continue
        holder = lock(file)
        trace.unlink(missing_ok=True)
        code = run(Me(), f'"{T}\\trace-setup.exe" /S')
        lines = trace.read_text(errors="replace").splitlines() if trace.exists() else []
        removal = next((x for x in lines if x.startswith("msiexec")), "msiexec not run")
        doomed = [x for x in pending_list() if PF.lower() in x.lower()]
        say(f"  {file.name}: {removal}, exit {code}, still there: {file.exists()}, holder still running: {holder.poll() is None}, on the list: {doomed}")
        if kind == ".json":
            check("3010" in removal and code not in (0, None) and not Path(PF, APP).exists(), "stops, nothing was installed")
        else:
            check(code not in (0, None) or not doomed, "goes on only when the restart deletes nothing here")
        holder.terminate()
        holder.wait()
        clean_up()
    update_pending()
    locked_file()
    pending_list([])
    clean_up()
    msi_folder()


def lock(file):
    """Another program that has the file open and lets nobody delete or move it."""
    code = ("import ctypes,time;k=ctypes.windll.kernel32;k.CreateFileW.restype=ctypes.c_void_p;"
            f"print(k.CreateFileW(r'{file}',0x80000000,1,None,3,0,None),flush=True);time.sleep(120)")
    holder = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True,
                              creationflags=subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW)
    say(f"  handle {holder.stdout.readline().strip()}")
    return holder


def pending_list(new=None):
    """Files that Windows deletes or renames at the next restart; new = replace the list."""
    import winreg
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Control\Session Manager", 0, winreg.KEY_ALL_ACCESS) as key:
        if new is None:
            try:
                return winreg.QueryValueEx(key, "PendingFileRenameOperations")[0]
            except FileNotFoundError:
                return []
        try:
            winreg.DeleteValue(key, "PendingFileRenameOperations")
        except FileNotFoundError:
            pass
        if new:  # winreg cannot write the empty strings of a deletion
            import ctypes
            data = ("\0".join(new) + "\0\0").encode("utf-16-le")
            check(ctypes.windll.advapi32.RegSetValueExW(ctypes.c_void_p(int(key)), "PendingFileRenameOperations", 0, 7, data, len(data)) == 0, "list written")


def update_pending():
    """In-app update while Windows still has files to delete at the next restart."""
    say("-- in-app update: a file of the App is on the list")
    me = Me()
    folder = rf"{os.environ['LOCALAPPDATA']}\Programs\{PRODUCT}"
    prefix = "\\??\\"
    check(run(me, f"{release_file(OLD_VERSION)} /S /CurrentUser") == 0, "old version")
    size = Path(folder, APP).stat().st_size
    for lang, said in ((1028, "請重新開機後再安裝一次"), (1033, "Restart the PC, then install again")):
        pending_list([prefix + rf"{folder}\mkcert.exe", ""])
        p = me.start(f"{NEW} /SJLANG={lang} {UPDATE}")
        w = window(said, 40)
        check(bool(w), f"the window tells the user what to do ({lang})")
        for x in [w] if w else setups():
            x.shot(f"{'zh' if lang == 1028 else 'en'}-100-22-update-restart-first")
            check(x.has(said), "and stays open")
        check(Path(folder, APP).stat().st_size == size, "the old version is untouched")
        press(ESC)
        check(p.wait(15) not in (0, None), "can be closed, ends with an error")
    say("-- in-app update: only other programs are on the list")
    pending_list([prefix + r"C:\Program Files\Other\a.dll", "", prefix + rf"{folder}2\mkcert.exe", "", "*1" + prefix + r"C:\Config.Msi\a.rbf", ""])
    check(run(me, f"{NEW} {UPDATE}") == 0, "updates")
    check(ps(rf"(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{PRODUCT}').DisplayVersion") == NEW_VERSION, "new version is registered")
    wait_for("App opened", apps, 20)
    stop_apps()
    pending_list([])
    run(me, f'"{folder}\\uninstall.exe" /S')
    time.sleep(6)


def locked_file():
    """A file of the App that another program has open: stop, or free it and go on."""
    say("-- in-app update: a file is locked")
    me = Me()
    folder = rf"{os.environ['LOCALAPPDATA']}\Programs\{PRODUCT}"
    check(run(me, f"{release_file(OLD_VERSION)} /S /CurrentUser") == 0, "old version")

    def question():
        for w in setups():
            for h in w.controls():
                if cls(h) == "Button" and text(h).replace("&", "") == "Retry":
                    return w
    for give_up in (True, False):
        holder = lock(rf"{folder}\mkcert.exe")
        p = me.start(f"{NEW} /SJLANG=1028 {UPDATE}")
        w = wait_for("question", question, 40)
        if not check(bool(w), "Windows' question about the file"):
            dump()
            holder.terminate()
            return
        w.shot(f"zh-100-{'26-file-locked' if give_up else '28-file-locked-again'}")
        if give_up:
            w.press_button(next(h for h in w.controls() if text(h).replace("&", "") == "Abort"))
            time.sleep(1)
            x = window("安裝沒有完成", 10)
            if check(bool(x), "the window says that it did not finish"):
                x.shot("zh-100-27-failed")
                check(x.has("無法寫入 mkcert.exe"), f"and names the file {x.texts()}")
                x.click("關閉")
            check(p.wait(15) not in (0, None), "can be closed, ends with an error")
            holder.terminate()
            holder.wait()
        else:
            holder.terminate()
            holder.wait()
            w.press_button(next(h for h in w.controls() if text(h).replace("&", "") == "Retry"))
            check(p.wait(60) == 0, "goes on after 'retry'")
    wait_for("App opened", apps, 20)
    stop_apps()
    check(ps(rf"(Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{PRODUCT}').DisplayVersion") == NEW_VERSION, "new version is registered")
    say("-- uninstall: a file is locked")
    holder = lock(rf"{folder}\mkcert.exe")
    me.start(f'"{folder}\\uninstall.exe" /SJLANG=1028')
    window(ZH["data"]).click(ZH["remove"])
    w = window(ZH["removed"], 60)
    if check(bool(w), "last page"):
        check(Path(folder, "mkcert.exe").exists() and w.has(f"還有檔案留在 {folder}"), f"says that files are left {w.texts()}")
        w.shot("zh-100-49-uninstall-files-left")
        w.click(ZH["close"])
    holder.terminate()
    holder.wait()
    shutil.rmtree(folder, ignore_errors=True)


def msi_folder():
    """The folder that the .msi noted is only used when the App is there."""
    msi = f'msiexec.exe /i {release_file(OLD_VERSION, "msi")} /qn /norestart'
    own = r"C:\sjmsi\Shioaji Pro"
    say("-- a wrong note")
    run(Me(), msi)
    Path(r"C:\sjwrong").mkdir(exist_ok=True)
    note = rf"'HKCU:\SOFTWARE\sinotrade\{PRODUCT}'"
    check(ps(f"(Get-ItemProperty {note}).InstallDir").rstrip("\\") == PF, "the .msi noted its folder")
    ps(rf"Set-ItemProperty {note} InstallDir 'C:\sjwrong'")
    check(run(Me(), f"{NEW} /S") == 0, "installed")
    check(Path(PF, APP).exists() and not os.listdir(r"C:\sjwrong"), "in Program Files, not in the noted folder")
    run(Me(), f'"{PF}\\uninstall.exe" /S')
    time.sleep(6)
    say("-- an .msi copy in an own folder stays there")
    run(Me(), f'{msi} INSTALLDIR="{own}"')
    check(Path(own, APP).exists(), "the .msi uses the own folder")
    check(run(Me(), f"{NEW} /S") == 0, "installed")
    check(Path(own, APP).exists() and not Path(PF, APP).exists(), "same folder as before")
    run(Me(), f'"{own}\\uninstall.exe" /S')
    time.sleep(6)


SCENARIOS = {
    "folders": folders, "close-refused": close_refused, "silent-all-users": silent_all_users, "msi-restart": msi_restart,
    "pages-zh-100": lambda: pages("zh", 100), "pages-en-100": lambda: pages("en", 100),
    "pages-zh-150": lambda: pages("zh", 150), "pages-en-150": lambda: pages("en", 150),
    "update-me": update_me, "update-0.1.40": lambda: update_me("0.1.40"),
    "update-all-admin": update_all_admin, "update-all-refused": update_all_refused,
    "wizard-all": wizard_all, "silent": silent, "from-msi": from_msi, "two-copies": two_copies, "looks": looks,
}



def clean_up():
    """Back to a computer without the App, for the next scenario."""
    for w in setups():
        u.PostMessageW(w.h, 0x10, 0, 0)
    time.sleep(1)
    stop_apps()
    set_scale(100)
    write_policy("ConsentPromptBehaviorAdmin", 5)
    write_policy("ConsentPromptBehaviorUser", 3)
    ps("Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{*' -ErrorAction SilentlyContinue |"
       f" Where-Object DisplayName -eq '{PRODUCT}' | ForEach-Object {{ Start-Process msiexec -ArgumentList '/x',$_.PSChildName,'/qn' -Wait }};"
       f"Remove-Item -Recurse -Force -ErrorAction SilentlyContinue 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{PRODUCT}',"
       f" 'HKLM:\\SOFTWARE\\sinotrade', 'HKCU:\\SOFTWARE\\sinotrade', '{PF}', 'C:\\sjapps',"
       f" 'C:\\Users\\Public\\Desktop\\{PRODUCT}.lnk', 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\{PRODUCT}.lnk'; exit 0")
    for user in User.made:
        ps(f"Get-Process -IncludeUserName | Where-Object UserName -like '*\\{user.name}' | Stop-Process -Force;"
           f"Disable-LocalUser {user.name}; Remove-Item -Recurse -Force -ErrorAction SilentlyContinue 'C:\\Users\\{user.name}\\AppData\\Local\\Programs\\{PRODUCT}'; exit 0")


def one(name):
    LOG.clear(), BAD.clear()
    say(f"{name}: {OLD_VERSION} -> {NEW_VERSION}, EnableLUA={read_hklm(r'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System', 'EnableLUA')}, "
        f"desktop shell={bool(u.GetShellWindow())}, screen={u.GetSystemMetrics(0)}x{u.GetSystemMetrics(1)}")
    try:
        SCENARIOS[name]()
    except Exception:
        say(traceback.format_exc())
        BAD.append("scenario stopped: " + traceback.format_exc().strip().splitlines()[-1])
        try:
            ImageGrab.grab().save(OUT / f"{name}-screen-at-failure.png")  # noqa: F405
        except Exception as e:
            say(f"no screenshot: {e}")
    verdict = "PASS" if not BAD else "FAIL: " + "; ".join(BAD)
    say(f"VERDICT {name} {verdict}")
    (OUT / f"{name}.log").write_text("\n".join(LOG), encoding="utf-8")
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
        f.write(f"### {name}\n\n**{verdict}**\n\n")
    return not BAD


if __name__ == "__main__":
    subprocess.run(["icacls", str(T), "/grant", "*S-1-5-32-545:(OI)(CI)M"], stdout=subprocess.DEVNULL, check=True)
    results = []
    for number, scenario in enumerate(sys.argv[1:]):
        if number:
            clean_up()
        results.append(one(scenario))
    sys.exit(not all(results))
