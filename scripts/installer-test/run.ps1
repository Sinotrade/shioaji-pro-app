# Runs one installer scenario on a throw-away Windows runner. Exit 1 = the update left a wrong state.
param([Parameter(Mandatory)][string]$Scenario)
$ErrorActionPreference = 'Stop'
$repo = 'Sinotrade/shioaji-pro-app'
$T = 'C:\t'; $O = "$T\out"
New-Item -ItemType Directory -Force $O | Out-Null
Copy-Item "$PSScriptRoot\*.ps1" $T
icacls $T /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null
$ps = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"
$log = [Collections.Generic.List[string]]::new()
trap { $log.Add("SCRIPT ERROR $_ $($_.InvocationInfo.PositionMessage)"); $log | Set-Content "$O\log.txt" -Encoding utf8; Write-Host $log[-1]; exit 2 }
function Say($s) { $line = "$(Get-Date -Format HH:mm:ss) $s"; Write-Host $line; $log.Add($line) }

# ---- versions: the newest published release and the one before it ----
# the parentheses matter: Invoke-RestMethod emits a JSON array as one object
$rel = @((Invoke-RestMethod "https://api.github.com/repos/$repo/releases?per_page=20" -MaximumRetryCount 6 -RetryIntervalSec 20) |
  Where-Object { -not $_.draft -and -not $_.prerelease } | Sort-Object { [version]$_.tag_name.TrimStart('v') } -Descending)
$to = $rel[0].tag_name.TrimStart('v'); $from = $rel[1].tag_name.TrimStart('v')
if ($env:NEW_VERSION -and $env:NEW_VERSION -ne $to) { $from = $to; $to = $env:NEW_VERSION } # a test build newer than the last release
if ($Scenario -like '3*') { $from = '0.1.40' }
function Get-Asset($v, $kind) {
  $n = if ($kind -eq 'msi') { "Shioaji.Pro_${v}_x64_en-US.msi" } else { "Shioaji.Pro_${v}_x64-setup.exe" }
  if (-not (Test-Path "$T\$n")) { Invoke-WebRequest "https://github.com/$repo/releases/download/v$v/$n" -OutFile "$T\$n" }
  "$T\$n"
}

# ---- a real standard user (not in Administrators), password made here and never printed ----
$std = $Scenario -like '*standard-user*'
if ($std) {
  $chars = [char[]](48..57 + 65..90 + 97..122)
  $pw = ConvertTo-SecureString (('Aa1!' + -join (1..24 | ForEach-Object { $chars[[Security.Cryptography.RandomNumberGenerator]::GetInt32($chars.Length)] }))) -AsPlainText -Force
  New-LocalUser sjtest -Password $pw | Out-Null
  Add-LocalGroupMember -SID 'S-1-5-32-545' -Member sjtest -ErrorAction SilentlyContinue
  # -UseNewEnvironment below: otherwise this user inherits the admin's USERPROFILE and has no LocalAppData
  $cred = [pscredential]::new("$env:COMPUTERNAME\sjtest", $pw)
}

# ---- dialogs: log everything a person would see, press the button they would press ----
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class Dlg {
  delegate bool CB(IntPtr h, IntPtr l);
  [DllImport("user32")] static extern bool EnumWindows(CB c, IntPtr l);
  [DllImport("user32")] static extern bool EnumChildWindows(IntPtr p, CB c, IntPtr l);
  [DllImport("user32")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32")] static extern bool IsWindowEnabled(IntPtr h);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32", CharSet=CharSet.Unicode)] static extern IntPtr SendMessageTimeout(IntPtr h, uint m, IntPtr w, StringBuilder l, uint f, uint t, out IntPtr r);
  [DllImport("user32")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  static string Text(IntPtr h) { var s = new StringBuilder(512); IntPtr r; SendMessageTimeout(h, 13, (IntPtr)512, s, 2, 500, out r); return s.ToString(); }
  static string Class(IntPtr h) { var s = new StringBuilder(128); GetClassName(h, s, 128); return s.ToString(); }
  public class W { public string Title, Body; public List<string> Names = new List<string>(); public List<IntPtr> Hs = new List<IntPtr>(); }
  public static List<W> All() {
    var o = new List<W>();
    EnumWindows((h, l) => { var c = Class(h);
      if (IsWindowVisible(h) && (c == "#32770" || c.StartsWith("MsiDialog"))) {
        var w = new W { Title = Text(h) }; var b = new StringBuilder();
        EnumChildWindows(h, (k, m) => { if (!IsWindowVisible(k)) return true; var t = Text(k);
          if (Class(k) == "Button" && IsWindowEnabled(k)) { w.Names.Add(t.Replace("&", "")); w.Hs.Add(k); }
          else if (t.Length > 0) b.Append(t.Replace("\r", " ").Replace("\n", " ")).Append(" | "); return true; }, IntPtr.Zero);
        w.Body = b.ToString(); o.Add(w); } return true; }, IntPtr.Zero);
    return o; }
  [DllImport("user32")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32")] static extern int GetDlgCtrlID(IntPtr h);
  public static void Click(IntPtr h) { PostMessage(h, 0xF5, IntPtr.Zero, IntPtr.Zero); }
  // same notification the button itself sends; BM_CLICK can be ignored while the dialog is not active
  public static void Command(IntPtr h) { PostMessage(GetParent(h), 0x111, (IntPtr)GetDlgCtrlID(h), h); }
}
'@
# 'Update': our own wizard on a computer that has the App
$press = 'Next >', 'Update', 'Install', 'Yes', 'Finish', 'OK'
function Shot($n) {
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $r = [Windows.Forms.SystemInformation]::VirtualScreen
    $b = [Drawing.Bitmap]::new($r.Width, $r.Height); $g = [Drawing.Graphics]::FromImage($b)
    $g.CopyFromScreen($r.Location, [Drawing.Point]::Empty, $r.Size); $b.Save("$O\$n.png"); $g.Dispose(); $b.Dispose()
  } catch { Say "screenshot failed: $_" }
}
function Invoke-Step($name, $file, $argline, [switch]$AsStd, $limit = 300) {
  Say "[$name] $(if ($AsStd) {'standard user'} else {'admin'}): $(Split-Path $file -Leaf) $argline"
  $a = @{ FilePath = $file; PassThru = $true; WorkingDirectory = $T }
  if ($argline) { $a.ArgumentList = $argline }
  if ($AsStd) { $a.Credential = $cred; $a.LoadUserProfile = $true; $a.UseNewEnvironment = $true }
  $p = Start-Process @a; $null = $p.Handle
  $seen = ''; $n = 0; $last = Get-Date; $end = (Get-Date).AddSeconds($limit)
  while (-not $p.HasExited -and (Get-Date) -lt $end) {
    Start-Sleep -Milliseconds 700
    foreach ($w in [Dlg]::All()) {
      if ($w.Title -notlike 'Shioaji Pro*' -and $w.Title -ne 'Windows Installer') { continue }
      $sig = "$($w.Title) :: $($w.Body) :: [$($w.Names -join '] [')]"
      if ($sig -eq $seen -and ((Get-Date) - $last).TotalSeconds -lt 8) { continue }
      $again = $sig -eq $seen
      if (-not $again) { $n++ }
      $seen = $sig; $last = Get-Date
      if (-not $again) { Say "  window: $sig"; if ($n -le 12) { Shot "$name-$n" } }
      $hit = $press | Where-Object { $w.Names -contains $_ } | Select-Object -First 1
      if ($hit) {
        $h = $w.Hs[$w.Names.IndexOf($hit)]
        if ($again) { Say "  press again (WM_COMMAND): $hit"; [Dlg]::Command($h) } else { Say "  press: $hit"; [Dlg]::Click($h) }
      }
    }
  }
  if ($p.HasExited) { Say "[$name] exit code $($p.ExitCode)"; return $p.ExitCode }
  Shot "$name-timeout"; Say "[$name] TIMEOUT after $limit s, stopping process $($p.Id)"; Stop-Process -Id $p.Id -Force; return 'timeout'
}
function Get-Snap($name) {
  & $ps -NoProfile -ExecutionPolicy Bypass -File "$T\snapshot.ps1" -Out "$O\$name-admin.json"
  $r = @(Get-Content "$O\$name-admin.json" -Raw | ConvertFrom-Json)
  if ($std) {
    Start-Process $ps "-NoProfile -ExecutionPolicy Bypass -File $T\snapshot.ps1 -Out $O\$name-std.json" -Credential $cred -LoadUserProfile -UseNewEnvironment -WorkingDirectory $T -Wait
    $r += Get-Content "$O\$name-std.json" -Raw | ConvertFrom-Json
  }
  $u = $r[-1]  # the person who uses the App
  $m = [pscustomobject]@{
    apps = @($r.apps | Group-Object { "$($_.hive -replace 'HKCU:', "HKCU")$($_.key)$($_.location)" } | ForEach-Object { $_.Group[0] })
    exes = @($r.exes | Group-Object path | ForEach-Object { $_.Group[0] })
    links = @($u.links | Group-Object link | ForEach-Object { $_.Group[0] })
    settings = @($u.settings); user = $u.user; admin = $u.admin }
  Say "== $name (user $($m.user), admin $($m.admin)): $($m.apps.Count) entries, $($m.exes.Count) copies"
  $m.apps | ForEach-Object { Say "  entry $($_.version) $($_.hive)\$($_.key) location=$($_.location) AllUsers=$($_.allUsers) CurrentUser=$($_.currentUser) uninstall=$($_.uninstall)" }
  $m.exes | ForEach-Object { Say "  copy  $($_.version) $($_.path) bundle=$($_.bundle) sha=$($_.sha)" }
  $m.links | ForEach-Object { Say "  link  $($_.link) -> $($_.target) ($($_.version))" }
  $m
}
function Stop-App($when) {
  $found = @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*\Shioaji Pro\*' })
  foreach ($p in $found) {
    $v = (Get-Item $p.ExecutablePath).VersionInfo.ProductVersion
    $who = (Invoke-CimMethod -InputObject $p -MethodName GetOwner -ErrorAction SilentlyContinue).User
    Say "  running $when`: $($p.ExecutablePath) $v owner=$who"
  }
  foreach ($p in $found) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep 3
}
function Add-Marker {
  if ($std) { Start-Process $ps "-NoProfile -ExecutionPolicy Bypass -File $T\marker.ps1" -Credential $cred -LoadUserProfile -UseNewEnvironment -WorkingDirectory $T -Wait }
  else { & $ps -NoProfile -ExecutionPolicy Bypass -File "$T\marker.ps1" }
}

$lua = (Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System).EnableLUA
Say "scenario $Scenario, from $from to $to, $((Get-CimInstance Win32_OperatingSystem).Caption), EnableLUA=$lua"
$UPD = '/P /R /UPDATE /ARGS'   # tauri-plugin-updater 2.10.1, passive mode
$msi = "$env:SystemRoot\System32\msiexec.exe"
$bad = [Collections.Generic.List[string]]::new()
$rc = $null

# ---- first install ----
switch -Wildcard ($Scenario) {
  '1a*' { Invoke-Step first (Get-Asset $from exe) '/S /CurrentUser' | Out-Null }
  '1b*' { Invoke-Step first (Get-Asset $from exe) '/S' -AsStd | Out-Null }
  '2*'  { Invoke-Step first (Get-Asset $from exe) '/S /AllUsers' | Out-Null }
  '3a*' { Invoke-Step first (Get-Asset $from exe) '/S' | Out-Null }
  '3b*' { Invoke-Step first (Get-Asset $from exe) '/S' -AsStd | Out-Null }
  '[45]*' { Invoke-Step first $msi "/i `"$(Get-Asset $from msi)`" /passive /norestart /l*v `"$O\first-msi.log`"" | Out-Null }
}
Add-Marker
$before = Get-Snap before
if ($before.exes.Count -lt 1) { throw 'first install left no App: scenario is not valid' }

# ---- the update, or the switch from .msi to .exe ----
switch -Wildcard ($Scenario) {
  '1a*' { $rc = Invoke-Step update (Get-Asset $to exe) $UPD }
  '1b*' { $rc = Invoke-Step update (Get-Asset $to exe) $UPD -AsStd }
  '2a*' { $rc = Invoke-Step update (Get-Asset $to exe) $UPD }
  '2b*' { $rc = Invoke-Step update (Get-Asset $to exe) $UPD -AsStd }
  '3a*' { $rc = Invoke-Step update (Get-Asset $to exe) $UPD }
  '3b*' { $rc = Invoke-Step update (Get-Asset $to exe) $UPD -AsStd }
  '4*'  { $rc = Invoke-Step update $msi "/i `"$(Get-Asset $to msi)`" /passive /promptrestart AUTOLAUNCHAPP=True LAUNCHAPPARGS=`"`" /l*v `"$O\update-msi.log`"" -AsStd:$std -limit 180 }
  '5a*' { $rc = Invoke-Step update (Get-Asset $to exe) '' }
  '5b*' { $rc = Invoke-Step update (Get-Asset $to exe) '/S' }
  '5c*' { $rc = Invoke-Step update (Get-Asset $to exe) $UPD }
  '5g*' { $rc = Invoke-Step update (Get-Asset $to exe) $UPD -AsStd -limit 180 }
  '5d*' { $rc = Invoke-Step update (Get-Asset $to exe) '' -AsStd -limit 180 }
  '5[ef]*' {
    $code = ($before.apps | Where-Object key -like '{*}').key
    Invoke-Step remove $msi "/x $code /qn /norestart /l*v `"$O\remove-msi.log`"" | Out-Null
    $null = Get-Snap removed
    $rc = Invoke-Step update (Get-Asset $to exe) $(if ($Scenario -like '5e*') { '/S /AllUsers' } else { '/S /CurrentUser' })
  }
}
Start-Sleep 20
Shot after
Stop-App 'after update'
$after = Get-Snap after

# ---- verdict ----
if ($rc -ne 0) { $bad.Add("installer result: $rc") }
if ($after.apps.Count -ne 1) { $bad.Add("$($after.apps.Count) entries in the Apps list") }
if ($after.exes.Count -ne 1) { $bad.Add("$($after.exes.Count) copies on disk") }
if (@($after.exes | Where-Object version -ne $to).Count) { $bad.Add("an old copy is still on disk") }
if ($after.links.Count -eq 0) { $bad.Add('no shortcut') }
foreach ($l in $after.links | Where-Object version -ne $to) { $bad.Add("shortcut $(Split-Path $l.link) opens $($l.version)") }
if ($after.settings | Where-Object { -not $_.ok }) { $bad.Add('settings folder was not kept') }

# ---- .msi and .exe share C:\Program Files\Shioaji Pro: what does removing the leftover .msi do? ----
$left = $after.apps | Where-Object key -like '{*}'
if ($Scenario -like '5*' -and $left -and $after.apps.Count -gt 1) {
  Invoke-Step leftover $msi "/x $($left.key) /qn /norestart /l*v `"$O\leftover-msi.log`"" | Out-Null
  $end = Get-Snap 'leftover-removed'
  $ok = @($end.exes | Where-Object version -eq $to).Count -ge 1
  Say "after removing the leftover .msi entry the App $(if ($ok) {'still exists'} else {'IS GONE'})"
  if (-not $ok) { $bad.Add('removing the leftover .msi entry deletes the new App') }
}

$verdict = if ($bad.Count) { "FAIL: $($bad -join '; ')" } else { 'PASS' }
Say "VERDICT $verdict"
$log | Set-Content "$O\log.txt" -Encoding utf8
@("### $Scenario ($from -> $to)", '', "**$verdict**", '', '```text') + $log + '```' | Add-Content $env:GITHUB_STEP_SUMMARY -Encoding utf8
if ($bad.Count) { exit 1 }
