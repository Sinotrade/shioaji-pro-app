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
    "default": "用預設位置", "close_app": "幫我關閉 App", "finished": "安裝完成", "running": "還在執行",
    "still": "還沒關閉", "working": "正在", "now": "目前版本", "close": "關閉", "bad": "無法寫入", "path": "完整的資料夾",
}
EN = {
    "me": "Only me", "all": "All users", "install": "Install", "update": "Update", "cancel": "Cancel", "retry": "Retry",
    "desktop": "Desktop shortcut", "login": "Start when I sign in", "open": "Open when finished", "open_up": "Open when finished",
    "default": "Use default", "close_app": "Close it for me", "finished": "Installed", "running": "still running",
    "still": "still open", "working": "ing", "now": "New version", "close": "Close", "bad": "Can't write", "path": "full folder path",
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
    said = who.ps(f"& '{T}\\marker.ps1' *>&1", "marker")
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
    u.SetFocus(w.button(1))
    u.PostMessageW(w.h, 0x28, w.button(1), 1)  # WM_NEXTDLGCTL
    time.sleep(0.3)
    press(ENTER)
    say("Enter pressed on Install")
    if check(wait_for("progress page", lambda: next((x for x in setups() if x.has(L["working"]) and not x.has(L["me"])), None), 20, 0.05), "progress page"):
        for i in range(3):
            try:
                setups()[0].grab(f"{n}-05-progress-{i}")
            except Exception as e:
                say(f"  progress screenshot: {e}")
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
    u.PostMessageW(w.h, 0x28, w.button(1), 1)
    press(ENTER)  # Retry is the default button
    check(w.has(L["still"]) and bool(apps()), "Retry with the App open stays and explains")
    w.shot(f"{n}-10-app-still-running")
    w.click(L["close_app"])
    check(p.wait(120) == 0, "update finished")
    app_opened(who)
    check(not setups(), "no finish page when the App was opened")
    time.sleep(3)
    stop_apps()
    expect_one(snapshot(who), NEW_VERSION, "me", me_dir(who))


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
    w.press_button(w.button(1))
    check(p.wait(20) == 0, "exit code 0")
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
    say("-- silent, but Windows Installer is busy and cannot remove the .msi copy")
    run(Me(), msi)
    k.CreateMutexW.restype = W.HANDLE  # noqa: F405
    busy = k.CreateMutexW(None, True, "Global\\_MSIExecute")
    code = run(Me(), f"{NEW} /S")
    k.ReleaseMutex(W.HANDLE(busy))  # noqa: F405
    k.CloseHandle(W.HANDLE(busy))  # noqa: F405
    check(code not in (0, None), f"stops with an error (exit {code})")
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


# ---- looks: high contrast, no dark button theme ----------------------------
def looks():
    who = User("sjtest", admin=False)
    marker(who)
    nodark = f'"{T}\\no-dark-theme-setup.exe"'
    p = who.start(f"{nodark} /SJLANG=1028")
    w = window(ZH["me"])
    w.shot("zh-100-15-no-dark-theme")
    w.click(ZH["open"])
    w.click(ZH["install"])
    if check(window(ZH["finished"], 60), "installs without the dark button theme"):
        setups()[-1].shot("zh-100-19-no-dark-theme-finish")
    press(ESC)
    p.wait(10)
    trace = Path(rf"C:\Users\{who.name}\AppData\Local\Temp\sj-trace.txt")
    say(trace.read_text(errors="replace") if trace.exists() else "no trace")
    run(who, f'"{me_dir(who)}\\uninstall.exe" /S')
    time.sleep(5)
    p = who.start(f"{NEW} /SJLANG=2052")
    check(window(ZH["me"]), "Simplified Chinese Windows gets Chinese")
    press(ESC)
    p.wait(10)
    p = who.start(NEW)
    check(window(EN["me"]), "without /SJLANG the Windows language decides (English here)")
    setups()[0].front()
    press(ESC)
    p.wait(10)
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
    high_contrast(False)


SCENARIOS = {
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
