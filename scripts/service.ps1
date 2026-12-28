# 포켓LLM 서버를 윈도우에 로그인할 때 자동으로 켜고, 꺼지면 다시 켠다.
#   powershell -ExecutionPolicy Bypass -File scripts\service.ps1 install | uninstall | start | stop | restart | status
# 관리자 권한이 필요 없다. 시작프로그램 폴더에 바로 가기를 하나 만들고, 서버는 창 없이 뒤에서 돈다.
# 설정(PORT, REMOTE_PORT, DEFAULT_MODEL, OLLAMA_URL, DB_PATH, BACKUP_KEEP, BACKUP_DIR)은 install 할 때의 환경 변수를 기억해 둔다.
# 이 파일은 윈도우에 들어 있는 PowerShell 5.1에서도 돌아야 한다(UTF-8 BOM으로 저장, 5.1에 없는 문법은 쓰지 않는다).
param([Parameter(Position = 0)][string]$Command = '')
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Runner = Join-Path $PSScriptRoot 'run-service.mjs'
$Dir = Join-Path $env:LOCALAPPDATA 'PocketLLM'
$Config = Join-Path $Dir 'service.json'
$PidFile = Join-Path $Dir 'service.pid'
$Log = Join-Path $Dir 'pocketllm.log'
$Shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'PocketLLM.lnk'

function Read-Config {
  if (Test-Path -LiteralPath $Config) { return (Get-Content -LiteralPath $Config -Raw -Encoding UTF8 | ConvertFrom-Json) }
  return $null
}
function Get-Port {
  $c = Read-Config
  if ($c -and $c.env.PORT) { return [string]$c.env.PORT }
  if ($env:PORT) { return $env:PORT }
  return '8787'
}
# 이 스크립트가 띄운 프로세스만 고른다. 번호가 다른 프로그램에 다시 쓰였을 수 있으므로 실행한 명령을 확인한다.
function Get-Ours {
  $found = @()
  if (-not (Test-Path -LiteralPath $PidFile)) { return $found }
  try { $ids = Get-Content -LiteralPath $PidFile -Raw | ConvertFrom-Json } catch { return $found }
  foreach ($pair in @(@($ids.supervisor, '*run-service.mjs*'), @($ids.server, '*server.mjs*'))) {
    if (-not $pair[0]) { continue }
    $p = Get-CimInstance Win32_Process -Filter ("ProcessId = {0}" -f [int]$pair[0]) -ErrorAction SilentlyContinue
    if ($p -and $p.CommandLine -like $pair[1]) { $found += [int]$pair[0] }
  }
  return $found
}
function Test-Server {
  try { $null = Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 -Uri ("http://127.0.0.1:{0}/" -f (Get-Port)); return $true } catch { return $false }
}
function Wait-Server {
  for ($i = 0; $i -lt 30; $i++) { if (Test-Server) { return $true }; Start-Sleep -Seconds 1 }
  return $false
}
function Start-Server {
  if ((Get-Ours).Count -gt 0) { return }
  $c = Read-Config
  if (-not $c) { throw '먼저 install 을 실행하세요.' }
  Start-Process -FilePath $c.node -ArgumentList ('"{0}" "{1}"' -f $Runner, $Config) -WorkingDirectory $Root -WindowStyle Hidden
}
# 감시 프로세스를 먼저 끈다. 서버를 먼저 끄면 감시 프로세스가 다시 띄운다.
function Stop-Server {
  foreach ($id in (Get-Ours)) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  for ($i = 0; $i -lt 20 -and (Get-Ours).Count -gt 0; $i++) { Start-Sleep -Milliseconds 250 }
}
function Show-Started {
  if (Wait-Server) { Write-Output ("주소: http://localhost:{0}  로그: {1}" -f (Get-Port), $Log); return }
  Write-Output '30초가 지나도 서버가 응답하지 않습니다. 로그의 마지막 부분:'
  if (Test-Path -LiteralPath $Log) { Get-Content -LiteralPath $Log -Tail 10 -Encoding UTF8 }
  exit 1
}

switch ($Command) {
  'install' {
    $node = Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node) { throw 'node를 찾을 수 없습니다. Node.js 22.13 이상을 먼저 설치하세요: https://nodejs.org' }
    $v = (& $node.Source -p 'process.versions.node').Trim().Split('.')
    if ([int]$v[0] -lt 22 -or ([int]$v[0] -eq 22 -and [int]$v[1] -lt 13)) { throw ("Node.js 22.13 이상이 필요합니다(지금: {0})." -f ($v -join '.')) }
    if (-not (Test-Path -LiteralPath (Join-Path $Root 'node_modules'))) { throw ("먼저 이 폴더에서 npm install 을 실행하세요: {0}" -f $Root) }
    Stop-Server
    New-Item -ItemType Directory -Force -Path $Dir | Out-Null
    $port = '8787'; if ($env:PORT) { $port = $env:PORT }
    $envs = [ordered]@{ PORT = $port }
    foreach ($k in @('REMOTE_PORT', 'DEFAULT_MODEL', 'OLLAMA_URL', 'DB_PATH', 'BACKUP_KEEP', 'BACKUP_DIR')) {
      $val = [Environment]::GetEnvironmentVariable($k)
      if ($val) { $envs[$k] = $val }
    }
    $json = [ordered]@{ node = $node.Source; env = $envs; log = $Log; pid = $PidFile } | ConvertTo-Json
    [IO.File]::WriteAllText($Config, $json, (New-Object Text.UTF8Encoding $false))
    # 로그인할 때 창 없이 시작하도록 시작프로그램 폴더에 바로 가기를 만든다.
    $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($Shortcut)
    $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $lnk.Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" start' -f $PSCommandPath
    $lnk.WorkingDirectory = $Root
    $lnk.WindowStyle = 7
    $lnk.Description = 'PocketLLM'
    $lnk.Save()
    Start-Server
    Write-Output '설치했습니다. 로그인할 때마다 자동으로 켜집니다.'
    Show-Started
  }
  'uninstall' {
    Stop-Server
    if (Test-Path -LiteralPath $Shortcut) { Remove-Item -LiteralPath $Shortcut -Force }
    Write-Output ("제거했습니다. (대화 데이터는 그대로 있고, 설정과 로그는 {0} 에 남아 있습니다)" -f $Dir)
  }
  'start' { Start-Server }
  'stop' { Stop-Server; Write-Output '껐습니다. 다음에 로그인하면 다시 켜집니다(완전히 빼려면 uninstall).' }
  'restart' {
    Stop-Server
    Start-Server
    Write-Output '다시 시작했습니다.'
    Show-Started
  }
  'status' {
    if (Test-Path -LiteralPath $Shortcut) { Write-Output '자동 실행: 등록되어 있습니다.' } else { Write-Output '자동 실행: 등록되어 있지 않습니다.' }
    $ours = Get-Ours
    if ($ours.Count -gt 0) { Write-Output ("프로세스: 실행 중 (pid {0})" -f ($ours -join ', ')) } else { Write-Output '프로세스: 꺼져 있습니다.' }
    if (Test-Server) { Write-Output ("서버: 응답합니다 (http://localhost:{0})" -f (Get-Port)) } else { Write-Output '서버: 응답이 없습니다.' }
    if (Test-Path -LiteralPath $Log) { Get-Content -LiteralPath $Log -Tail 5 -Encoding UTF8 }
  }
  default {
    Write-Output '사용법: powershell -ExecutionPolicy Bypass -File scripts\service.ps1 install | uninstall | start | stop | restart | status'
    exit 2
  }
}
