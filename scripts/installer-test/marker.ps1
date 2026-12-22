# Leaves a file in both settings folders so a later snapshot can tell whether they were kept.
foreach ($d in $env:APPDATA, $env:LOCALAPPDATA) {
  $p = "$d\com.sinotrade.shioaji-pro"
  New-Item -ItemType Directory -Force $p | Out-Null
  Set-Content "$p\installer-test-marker.txt" 'keep'
}
