"""Win32 helpers for the installer tests (throw-away GitHub runners only)."""

import ctypes as C
import ctypes.wintypes as W
import json
import os
import secrets
import subprocess
import time
import winreg
from pathlib import Path

from PIL import Image, ImageGrab

u, k, a = C.WinDLL("user32", use_last_error=True), C.WinDLL("kernel32", use_last_error=True), C.WinDLL("advapi32", use_last_error=True)
os.environ.pop("PSModulePath", None)  # that of PowerShell 7 breaks Windows PowerShell
u.SetProcessDpiAwarenessContext(C.c_void_p(-4))
T = Path(r"C:\t")
OUT = T / "out"
OUT.mkdir(parents=True, exist_ok=True)
PRODUCT, APP = "Shioaji Pro", "shioaji-pro-app.exe"
LOG: list[str] = []
BAD: list[str] = []


def say(text):
    line = f"{time.strftime('%H:%M:%S')} {text}"
    print(line, flush=True)
    LOG.append(line)


def check(ok, what):
    say(f"{'ok  ' if ok else 'FAIL'} {what}")
    if not ok:
        BAD.append(what)
    return ok


def ps(script):
    r = subprocess.run(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], capture_output=True, text=True)
    if r.returncode or r.stderr.strip():
        say(f"powershell: {r.stderr.strip()[:400]}")
    return r.stdout.strip()


# ---- processes ------------------------------------------------------------
class STARTUPINFO(C.Structure):
    _fields_ = [("cb", W.DWORD), ("r", W.LPWSTR), ("desk", W.LPWSTR), ("title", W.LPWSTR)] + [
        (f"n{i}", W.DWORD) for i in range(8)] + [("show", W.WORD), ("cb2", W.WORD), ("r2", C.c_void_p),
        ("i", W.HANDLE), ("o", W.HANDLE), ("e", W.HANDLE)]


class PROCESS_INFORMATION(C.Structure):
    _fields_ = [("process", W.HANDLE), ("thread", W.HANDLE), ("pid", W.DWORD), ("tid", W.DWORD)]


class Proc:
    def __init__(self, handle, pid):
        self.handle, self.pid = handle, pid

    def wait(self, seconds):
        k.WaitForSingleObject(self.handle, int(seconds * 1000))
        return self.code()

    def code(self):
        code = W.DWORD()
        k.GetExitCodeProcess(self.handle, C.byref(code))
        return None if code.value == 259 else code.value


class User:
    """A local account made for this run. The password never leaves this process."""

    made: list["User"] = []

    def __init__(self, name, admin):
        User.made.append(self)
        name += str(len(User.made))
        self.name, self._pw = name, "Aa1!" + secrets.token_urlsafe(18)
        env = dict(os.environ, SJ_PW=self._pw)
        group = "S-1-5-32-544" if admin else "S-1-5-32-545"
        subprocess.run(["powershell", "-NoProfile", "-Command",
            f"$p = ConvertTo-SecureString $env:SJ_PW -AsPlainText -Force; New-LocalUser {name} -Password $p | Out-Null;"
            f"Add-LocalGroupMember -SID {group} -Member {name}"], env=env, check=True)
        self.start("cmd.exe /c exit").wait(90)  # first sign-in: Windows makes the profile now

    def start(self, command):
        info, si = PROCESS_INFORMATION(), STARTUPINFO()
        si.cb = C.sizeof(si)
        ok = a.CreateProcessWithLogonW(self.name, ".", self._pw, 1, None, C.create_unicode_buffer(command), 0, None, str(T), C.byref(si), C.byref(info))
        if not ok:
            raise C.WinError(C.get_last_error())
        return Proc(info.process, info.pid)

    def ps(self, script, name="user"):
        """Runs PowerShell as this user, returns what it wrote."""
        f, s = T / f"{name}-out.txt", T / f"{name}.ps1"
        f.unlink(missing_ok=True)
        s.write_text(f"$ErrorActionPreference='Continue'\n$r = & {{\n{script}\n}}\n$r | Out-String -Width 4000 | Set-Content -Encoding utf8 '{f}'\n", encoding="utf-8-sig")
        self.start(f'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "{s}"').wait(120)
        return f.read_text(encoding="utf-8-sig").strip() if f.exists() else ""


class Me:
    """The runner's own account: always a full administrator."""
    name = "runner"
    kept: list[subprocess.Popen] = []  # Popen closes the handle when it goes away

    def start(self, command):
        p = subprocess.Popen(command, cwd=T)
        Me.kept.append(p)
        return Proc(W.HANDLE(int(p._handle)), p.pid)

    def ps(self, script, name=""):
        return ps(script)


class PROCESSENTRY32W(C.Structure):
    _fields_ = [("size", W.DWORD), ("usage", W.DWORD), ("pid", W.DWORD), ("heap", C.c_void_p), ("module", W.DWORD),
        ("threads", W.DWORD), ("parent", W.DWORD), ("pri", W.LONG), ("flags", W.DWORD), ("exe", C.c_wchar * 260)]


k.CreateToolhelp32Snapshot.restype = k.OpenProcess.restype = W.HANDLE
k.OpenProcess.argtypes = [W.DWORD, W.BOOL, W.DWORD]


def owner(handle):
    token, need = W.HANDLE(), W.DWORD()
    if not a.OpenProcessToken(W.HANDLE(handle), 8, C.byref(token)):
        return "?"
    buffer = C.create_string_buffer(256)
    a.GetTokenInformation(token, 1, buffer, 256, C.byref(need))
    sid = C.c_void_p.from_buffer(buffer)
    name, domain, n, d, use = C.create_unicode_buffer(256), C.create_unicode_buffer(256), W.DWORD(256), W.DWORD(256), W.DWORD()
    a.LookupAccountSidW(None, sid, name, C.byref(n), domain, C.byref(d), C.byref(use))
    return name.value


def processes():
    """Everything that runs from a Shioaji Pro folder."""
    found, snap, e = [], W.HANDLE(k.CreateToolhelp32Snapshot(2, 0)), PROCESSENTRY32W()
    e.size = C.sizeof(e)
    more = k.Process32FirstW(snap, C.byref(e))
    while more:
        h = k.OpenProcess(0x1000, False, e.pid)
        if h:
            path, n = C.create_unicode_buffer(1024), W.DWORD(1024)
            k.QueryFullProcessImageNameW(W.HANDLE(h), 0, path, C.byref(n))
            if f"\\{PRODUCT}\\".lower() in path.value.lower():
                found.append({"pid": e.pid, "path": path.value, "owner": owner(h)})
            k.CloseHandle(W.HANDLE(h))
        more = k.Process32NextW(snap, C.byref(e))
    k.CloseHandle(snap)
    return found


def apps():
    return [p for p in processes() if p["path"].lower().endswith(APP)]


def elevated(pid):
    h = k.OpenProcess(0x1000, False, pid)
    t, v, n = W.HANDLE(), W.DWORD(), W.DWORD()
    a.OpenProcessToken(W.HANDLE(h), 8, C.byref(t))
    a.GetTokenInformation(t, 20, C.byref(v), 4, C.byref(n))
    return bool(v.value)


def wait_for(what, fn, seconds=30, step=0.3):
    end = time.time() + seconds
    while time.time() < end:
        r = fn()
        if r:
            return r
        time.sleep(step)
    say(f"timeout: {what}")
    return None


def stop_apps():
    """Ends the App and its helpers by process id, only those in an install folder."""
    for p in processes():
        h = k.OpenProcess(1, False, p["pid"])
        k.TerminateProcess(W.HANDLE(h), 0)
    time.sleep(1.5)


# ---- windows --------------------------------------------------------------
ENUM = C.WINFUNCTYPE(C.c_bool, W.HWND, W.LPARAM)
u.SendMessageTimeoutW.argtypes = [W.HWND, W.UINT, C.c_void_p, C.c_void_p, W.UINT, W.UINT, C.c_void_p]
u.PostMessageW.argtypes = [W.HWND, W.UINT, C.c_void_p, C.c_void_p]


def send(h, msg, w=0, l=0):
    r = C.c_size_t()
    u.SendMessageTimeoutW(h, msg, w, l, 2, 5000, C.byref(r))
    return r.value


def text(h):
    b = C.create_unicode_buffer(1024)
    send(h, 13, 1024, C.addressof(b))
    return b.value


def cls(h):
    b = C.create_unicode_buffer(64)
    u.GetClassNameW(h, b, 64)
    return b.value


def rect(h):
    r = W.RECT()
    u.GetWindowRect(h, C.byref(r))
    return r.left, r.top, r.right, r.bottom


class Window:
    def __init__(self, h):
        self.h = h
        pid = W.DWORD()
        u.GetWindowThreadProcessId(h, C.byref(pid))
        self.pid = pid.value

    def controls(self):
        found = []
        u.EnumChildWindows(self.h, ENUM(lambda h, _: found.append(h) or True), 0)
        return [h for h in found if u.IsWindowVisible(h)]

    def texts(self):
        return [t for h in self.controls() if cls(h) != "SysListView32" and (t := text(h))]

    def has(self, part):
        return any(part in t for t in self.texts())

    def find(self, label, kind=None):
        for h in self.controls():
            if text(h) == label and (not kind or cls(h) == kind):
                return h
        raise AssertionError(f"no control {label!r} in {self.texts()}")

    def button(self, id_):
        return u.GetDlgItem(self.h, id_)

    def focus(self):
        """Text (or class) of the control that has the keyboard focus."""
        class Info(C.Structure):
            _fields_ = [("size", W.DWORD), ("flags", W.DWORD), ("active", W.HWND), ("focus", W.HWND), ("rest", W.HWND * 4), ("caret", W.RECT)]
        i = Info(size=C.sizeof(Info))
        u.GetGUIThreadInfo(u.GetWindowThreadProcessId(self.h, None), C.byref(i))
        return "folder" if cls(i.focus) == "Edit" else text(i.focus)

    def press_button(self, h):
        """A real mouse click: also proves that nothing covers the control."""
        self.front()
        l, t, r, b = rect(h)
        u.SetCursorPos((l + r) // 2, (t + b) // 2)
        time.sleep(0.2)
        u.mouse_event(2, 0, 0, 0, 0)
        time.sleep(0.05)
        u.mouse_event(4, 0, 0, 0, 0)
        time.sleep(0.5)

    def click(self, label):
        say(f"  click {label}")
        self.press_button(self.find(label, "Button"))

    def checked(self, label):
        return send(self.find(label, "Button"), 0xF0) == 1

    def edit(self):
        return next(h for h in self.controls() if cls(h) == "Edit")

    def set_text(self, h, value):
        b = C.create_unicode_buffer(value)
        send(h, 12, 0, C.addressof(b))
        time.sleep(0.4)

    def front(self):
        # A key tap lets this process change the foreground window.
        # F24: Alt would open the window menu and swallow the next key.
        if u.GetForegroundWindow() != self.h:
            u.keybd_event(0x87, 0, 0, 0)
            u.keybd_event(0x87, 0, 2, 0)
            u.SetForegroundWindow(self.h)
        u.SetWindowPos(self.h, W.HWND(-1), 0, 0, 0, 0, 3)
        time.sleep(0.4)

    def shot(self, name):
        self.front()
        u.SetCursorPos(5, 5)
        time.sleep(0.5)
        self.grab(name)

    def grab(self, name):
        r = W.RECT()
        C.windll.dwmapi.DwmGetWindowAttribute(self.h, 9, C.byref(r), 16)
        ImageGrab.grab((r.left, r.top, r.right, r.bottom), all_screens=True).save(OUT / f"{name}.png")
        say(f"  screenshot {name}.png {r.right - r.left}x{r.bottom - r.top}")


def dump():
    """Everything there is to know about the installer windows, for the log."""
    for w in setups():
        say(f"  window {w.h:#x} pid={w.pid} enabled={u.IsWindowEnabled(w.h)} hung={u.IsHungAppWindow(w.h)} {text(w.h)!r}")
        found = []
        u.EnumChildWindows(w.h, ENUM(lambda h, _: found.append(h) or True), 0)
        for h in found:
            say(f"    {h:#x} id={u.GetDlgCtrlID(h)} parent={u.GetParent(h):#x} {cls(h)} visible={u.IsWindowVisible(h)} enabled={u.IsWindowEnabled(h)} {rect(h)} {text(h)[:80]!r}")


def setups():
    """Visible installer windows, message boxes last."""
    found = []

    def one(h, _):
        if u.IsWindowVisible(h) and cls(h) == "#32770" and PRODUCT in text(h):
            found.append(Window(h))
        return True

    u.EnumWindows(ENUM(one), 0)
    return found


def window(part, seconds=40):
    found = wait_for(f"window with {part!r}; now: {[w.texts() for w in setups()]}", lambda: next((w for w in setups() if w.has(part)), None), seconds)
    if not found:
        dump()
    return found


def press(vk, times=1):
    for _ in range(times):
        u.keybd_event(vk, 0, 0, 0)
        u.keybd_event(vk, 0, 2, 0)
        time.sleep(0.15)


TAB, ENTER, ESC, SPACE, DOWN = 9, 13, 27, 32, 40


class DEVMODE(C.Structure):
    _fields_ = [("name", C.c_wchar * 32), ("v", W.WORD * 2), ("size", W.WORD), ("extra", W.WORD), ("fields", W.DWORD),
        ("u", C.c_byte * 16), ("c", C.c_short * 5), ("form", C.c_wchar * 32), ("logpixels", W.WORD), ("bits", W.DWORD),
        ("width", W.DWORD), ("height", W.DWORD), ("flags", W.DWORD), ("hz", W.DWORD), ("rest", W.DWORD * 8)]


def set_resolution(width, height):
    d = DEVMODE()
    d.size, d.fields, d.width, d.height = C.sizeof(DEVMODE), 0x180000, width, height
    say(f"resolution {width}x{height}: {u.ChangeDisplaySettingsW(C.byref(d), 0)}")
    time.sleep(3)


def screen_for_200():
    """Smallest offered screen on which Windows can offer 200% (at least 600 lines are left), or None."""
    modes, d, i = set(), DEVMODE(), 0
    d.size = C.sizeof(DEVMODE)
    while u.EnumDisplaySettingsW(None, i, C.byref(d)):
        modes.add((d.width, d.height))
        i += 1
    say(f"screens offered: {sorted(modes)}")
    return min((m for m in modes if m[0] >= 1600 and m[1] >= 1200), default=None)


def set_scale(percent):
    """Display scale without signing out: undocumented SPI_SETLOGICALDPIOVERRIDE."""
    steps = [100, 125, 150, 175, 200].index(percent)
    u.SystemParametersInfoW(0x9F, steps, None, 1)
    time.sleep(3)
    u.MonitorFromPoint.restype = C.c_void_p
    x, y = W.UINT(), W.UINT()
    C.windll.shcore.GetDpiForMonitor(C.c_void_p(u.MonitorFromPoint(W.POINT(1, 1), 1)), 0, C.byref(x), C.byref(y))
    say(f"display scale asked {percent}%, dpi now {x.value}")
    return x.value == percent * 96 // 100


class HIGHCONTRAST(C.Structure):
    _fields_ = [("cb", W.UINT), ("flags", W.DWORD), ("scheme", W.LPWSTR)]


def high_contrast(on):
    hc = HIGHCONTRAST(C.sizeof(HIGHCONTRAST), 1 if on else 0, "High Contrast Black" if on else "")
    u.SystemParametersInfoW(0x43, C.sizeof(hc), C.byref(hc), 3)
    time.sleep(6)
    now = HIGHCONTRAST(C.sizeof(HIGHCONTRAST), 0, None)
    u.SystemParametersInfoW(0x42, C.sizeof(now), C.byref(now), 0)
    say(f"high contrast asked {on}, flags now {now.flags:#x}")


# ---- state ----------------------------------------------------------------
def snapshot(who):
    """Uses snapshot.ps1 of the update tests; merges what `who` and an administrator see."""
    script = T / "snapshot.ps1"
    ps(f"& '{script}' -Out '{T}\\snap-admin.json'")
    who.ps(f"& '{script}' -Out '{T}\\snap-user.json'", "snapuser")
    s = [json.loads((T / f"snap-{n}.json").read_text(encoding="utf-8-sig")) for n in ("admin", "user")]

    def uniq(key, field):
        seen = {}
        for r in s:
            for e in r[key] or []:
                seen.setdefault(json.dumps([e.get(f) for f in field] + ([r["user"]] if e.get("hive") == "HKCU:\\SOFTWARE" else [])), e)
        return list(seen.values())

    result = {
        "apps": uniq("apps", ("hive", "key", "location")),
        "exes": uniq("exes", ("path",)),
        "links": s[1]["links"] or [],
        "settings": s[1]["settings"] or [],
        "run_user": who.ps(f"(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').'{PRODUCT}'", "runkey"),
        "run_all": ps(f"(Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run').'{PRODUCT}'"),
    }
    for e in result["apps"]:
        say(f"  entry {e['version']} {e['hive']} {e['key']} {e['location']}")
    for e in result["exes"]:
        say(f"  copy  {e['version']} {e['path']}")
    for e in result["links"]:
        say(f"  link  {e['link']} -> {e['target']}")
    for e in result["settings"]:
        say(f"  settings {e['file']} {e['ok']}")
    say(f"  start at sign-in: user={result['run_user']!r} all={result['run_all']!r}")
    return result


def read_hklm(path, name):
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, path, 0, winreg.KEY_READ | winreg.KEY_WOW64_64KEY) as key:
            return winreg.QueryValueEx(key, name)[0]
    except OSError:
        return None


def write_policy(name, value):
    with winreg.CreateKeyEx(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System", 0, winreg.KEY_WRITE | winreg.KEY_WOW64_64KEY) as key:
        winreg.SetValueEx(key, name, 0, winreg.REG_DWORD, value)
