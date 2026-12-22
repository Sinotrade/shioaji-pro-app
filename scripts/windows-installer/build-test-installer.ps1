# Builds the .exe installer around the files of a published release, so the
# installer can be tested without the closed-source desktop layer, secrets or
# signing keys. Runs on a throw-away GitHub runner only.
#   -Version  version of the test build; default: the next one, so that the
#             tests update from what people have now
#   -Out      where the installer goes
# With a tag in release-under-test.txt next to this script, the .exe of that
# release is tried instead of a test build: the signed file that people get.
param([Parameter(Mandatory)][string]$Out, [string]$Version = '')
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$tag = (gh release view -R Sinotrade/shioaji-pro-app --json tagName --jq .tagName)
$published = $tag.TrimStart('v')
$underTest = "$PSScriptRoot/release-under-test.txt"
if (Test-Path $underTest) {
  $old = $published
  $tag = (Get-Content $underTest -Raw).Trim()
  $published = $Version = $tag.TrimStart('v')
}
if (-not $Version) { $v = [version]$published; $Version = "$($v.Major).$($v.Minor).$($v.Build + 1)" }

# ---- payload: unpack the published installer (7-Zip reads NSIS archives) ----
$work = Join-Path $env:RUNNER_TEMP 'installer-payload'
if (-not (Test-Path "$work/files")) {
  New-Item -ItemType Directory -Force $work | Out-Null
  gh release download $tag -R Sinotrade/shioaji-pro-app -p '*_x64-setup.exe' -D $work --clobber
  7z x -y "-o$work/files" (Get-ChildItem "$work/*-setup.exe")[0].FullName | Out-Null
}
Get-ChildItem "$work/files" -Recurse -File | Where-Object FullName -notlike '*PLUGINSDIR*' |
  Select-Object -First 20 | ForEach-Object { Write-Host $_.FullName.Substring($work.Length) $_.Length }

# ---- a project just big enough for `tauri bundle` (no compiling) ----
$t = "$root/src-tauri"
New-Item -ItemType Directory -Force "$t/src", "$t/binaries", "$t/icons", "$t/windows", "$t/target/release" | Out-Null
@'
[package]
name = "shioaji-pro-app"
version = "0.1.0"
edition = "2021"
[dependencies]
tauri = "2"
'@ | Set-Content "$t/Cargo.toml"
'fn main() {}' | Set-Content "$t/src/main.rs"
Copy-Item "$root/public/favicon.ico" "$t/icons/icon.ico"
# The real hooks.nsh is private; its own test is in desktop-agent-build.yml.
# This one has the same shape: both hooks, LogicLib, saved registers, nsExec.
@'
!macro SJTEST_HOOK
  Push $R8
  Push $R9
  StrCpy $R8 "$SYSDIR\cmd.exe"
  ${If} ${FileExists} "$WINDIR\Sysnative\cmd.exe"
    StrCpy $R8 "$WINDIR\Sysnative\cmd.exe"
  ${EndIf}
  nsExec::Exec `"$R8" /c exit 0`
  Pop $R9
  Pop $R9
  Pop $R8
!macroend
!macro NSIS_HOOK_PREINSTALL
  !insertmacro SJTEST_HOOK
!macroend
!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro SJTEST_HOOK
!macroend
'@ | Set-Content "$t/windows/hooks.nsh"
$plugins = Test-Path "$work/files/plugins"
if ($plugins) { Copy-Item "$work/files/plugins" $t -Recurse -Force }
@{
  productName = 'Shioaji Pro'; version = $Version; identifier = 'com.sinotrade.shioaji-pro'
  build = @{ frontendDist = '../dist' }
  bundle = @{
    active = $true; targets = @('nsis'); icon = @('icons/icon.ico')
    externalBin = @('binaries/shioaji', 'binaries/mkcert')
    resources = $(if ($plugins) { @{ 'plugins/' = 'plugins/' } } else { @{} })
    windows = @{ nsis = @{ installMode = 'both'; installerHooks = './windows/hooks.nsh' } }
  }
} | ConvertTo-Json -Depth 8 | Set-Content "$t/tauri.conf.json"
Copy-Item "$work/files/shioaji-pro-app.exe" "$t/target/release/shioaji-pro-app.exe" -Force
# The version Windows shows for the App. Same length, so nothing else moves.
if ($Version.Length -ne $published.Length) { throw "cannot write $Version over $published" }
$exe = "$t/target/release/shioaji-pro-app.exe"
$text = [Text.Encoding]::Latin1.GetString([IO.File]::ReadAllBytes($exe))
$from = [Text.Encoding]::Latin1.GetString([Text.Encoding]::Unicode.GetBytes($published))
$to = [Text.Encoding]::Latin1.GetString([Text.Encoding]::Unicode.GetBytes($Version))
[IO.File]::WriteAllBytes($exe, [Text.Encoding]::Latin1.GetBytes($text.Replace($from, $to)))
$shown = (Get-Item $exe).VersionInfo.ProductVersion
if ($shown -ne $Version) { throw "the App shows version $shown instead of $Version" }
foreach ($n in 'shioaji', 'mkcert') {
  Copy-Item "$work/files/$n.exe" "$t/binaries/$n-x86_64-pc-windows-msvc.exe" -Force
  Copy-Item "$work/files/$n.exe" "$t/target/release/$n.exe" -Force
}

Push-Location $root
try {
  node_modules/.bin/tauri bundle --bundles nsis --no-sign --verbose --config installer/windows/tauri.conf.json
  if ($LASTEXITCODE) { throw "tauri bundle failed: $LASTEXITCODE" }
} finally { Pop-Location }
New-Item -ItemType Directory -Force $Out | Out-Null
$built = "$t/target/release/bundle/nsis/Shioaji Pro_${Version}_x64-setup.exe"
Copy-Item $built "$Out/Shioaji.Pro_${Version}_x64-setup.exe" -Force
if (Test-Path $underTest) {
  Copy-Item (Get-ChildItem "$work/*-setup.exe")[0].FullName "$Out/Shioaji.Pro_${Version}_x64-setup.exe" -Force
  Write-Host "trying the published file of $tag"
}
Get-FileHash "$Out/Shioaji.Pro_${Version}_x64-setup.exe" | Format-List | Out-Host
Copy-Item "$t/target/release/nsis/x64/installer.nsi" $Out -Force
"published=$Version" | Add-Content $env:GITHUB_OUTPUT

# ---- same installer without the undocumented dark button theme (fallback look) ----
$nsis = "$env:LOCALAPPDATA/tauri/NSIS/makensis.exe"
Push-Location "$t/target/release/nsis/x64"
try {
  & $nsis -INPUTCHARSET UTF8 -OUTPUTCHARSET UTF8 -V2 -DSJPRO_TEST_NO_DARK_THEME -DSJPRO_TEST_TRACE installer.nsi
  if ($LASTEXITCODE) { throw "makensis failed: $LASTEXITCODE" }
  Move-Item nsis-output.exe "$Out/no-dark-theme-setup.exe" -Force
} finally { Pop-Location }
if (-not $old) { $old = $published }
"old=$old" | Add-Content $env:GITHUB_OUTPUT

# ---- the way back: the next version with the stock Tauri installer ----
$conf = Get-Content "$t/tauri.conf.json" -Raw | ConvertFrom-Json
$v = [version]($Version -split '-')[0]
$conf.version = "$($v.Major).$($v.Minor).$($v.Build + 1)"
$conf | ConvertTo-Json -Depth 8 | Set-Content "$t/tauri.conf.json"
Push-Location $root
try {
  node_modules/.bin/tauri bundle --bundles nsis --no-sign
  if ($LASTEXITCODE) { throw "tauri bundle failed: $LASTEXITCODE" }
} finally { Pop-Location }
Copy-Item "$t/target/release/bundle/nsis/Shioaji Pro_$($conf.version)_x64-setup.exe" "$Out/stock_$($conf.version)_setup.exe" -Force
