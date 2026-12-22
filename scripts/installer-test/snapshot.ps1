# Records every Shioaji Pro install visible to the account running this script.
param([string]$Out)
$ErrorActionPreference = 'Continue'
$apps = foreach ($root in 'HKLM:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node', 'HKCU:\SOFTWARE') {
  Get-ChildItem "$root\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue | ForEach-Object {
    $p = Get-ItemProperty $_.PSPath
    if ($p.DisplayName -like 'Shioaji Pro*') {
      [ordered]@{ hive = $root; key = $_.PSChildName; version = $p.DisplayVersion; publisher = $p.Publisher
        location = $p.InstallLocation; uninstall = $p.UninstallString; allUsers = $p.AllUsers; currentUser = $p.CurrentUser }
    }
  }
}
$skip = 'uninstall.exe', 'shioaji.exe', 'mkcert.exe'
$exes = foreach ($d in $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA, "$env:LOCALAPPDATA\Programs") {
  $files = Get-ChildItem "$d\Shioaji Pro\*.exe" -ErrorAction SilentlyContinue
  foreach ($f in $files | Where-Object { $_.Name -notin $skip }) {
    $text = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($f.FullName))
    # every marker, in file order: the compiled-in names plus the one the bundler patched
    $m = [regex]::Matches($text, '__TAURI_BUNDLE_TYPE_VAR_(\w{3})') | ForEach-Object { $_.Groups[1].Value }
    [ordered]@{ path = $f.FullName; version = $f.VersionInfo.ProductVersion; bundle = ($m -join ','); sha = (Get-FileHash $f.FullName).Hash.Substring(0, 12) }
  }
}
$sh = New-Object -ComObject WScript.Shell
$links = foreach ($d in "$env:PUBLIC\Desktop", "$env:ProgramData\Microsoft\Windows\Start Menu\Programs",
  [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) {
  if (-not $d) { continue }
  Get-ChildItem $d -Recurse -Filter 'Shioaji Pro*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
    $t = $sh.CreateShortcut($_.FullName).TargetPath
    # MSI shortcuts are advertised: TargetPath is an icon stub or empty, so ask Windows Installer
    if ($t -notlike '*Shioaji Pro\*' -and (Get-Command -Name 'New-Object')) {
      try {
        Add-Type -Namespace M -Name I -ErrorAction SilentlyContinue -MemberDefinition @'
[DllImport("msi.dll", CharSet=CharSet.Unicode)] public static extern uint MsiGetShortcutTarget(string s, System.Text.StringBuilder p, System.Text.StringBuilder f, System.Text.StringBuilder c);
[DllImport("msi.dll", CharSet=CharSet.Unicode)] public static extern int MsiGetComponentPath(string p, string c, System.Text.StringBuilder b, ref int n);
'@
        $p = [Text.StringBuilder]::new(39); $q = [Text.StringBuilder]::new(39); $c = [Text.StringBuilder]::new(39)
        if ([M.I]::MsiGetShortcutTarget($_.FullName, $p, $q, $c) -eq 0) {
          $b = [Text.StringBuilder]::new(1024); $n = 1024
          [void][M.I]::MsiGetComponentPath("$p", "$c", $b, [ref]$n); $t = "$b"
        }
      } catch { }
    }
    $v = if ($t -and (Test-Path $t)) { (Get-Item $t).VersionInfo.ProductVersion } else { 'MISSING' }
    [ordered]@{ link = $_.FullName; target = $t; version = $v }
  }
}
$marks = foreach ($d in $env:APPDATA, $env:LOCALAPPDATA) {
  $f = "$d\com.sinotrade.shioaji-pro\installer-test-marker.txt"
  [ordered]@{ file = $f; ok = (Test-Path $f) }
}
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
[ordered]@{
  user = $id.Name
  admin = ([Security.Principal.WindowsPrincipal]$id).IsInRole('Administrators')
  apps = @($apps); exes = @($exes); links = @($links); settings = @($marks)
  hklmDir = (Get-ItemProperty 'HKLM:\SOFTWARE\sinotrade\Shioaji Pro' -ErrorAction SilentlyContinue).'(default)'
  hkcuDir = (Get-ItemProperty 'HKCU:\SOFTWARE\sinotrade\Shioaji Pro' -ErrorAction SilentlyContinue).'(default)'
} | ConvertTo-Json -Depth 5 | Set-Content $Out -Encoding utf8
