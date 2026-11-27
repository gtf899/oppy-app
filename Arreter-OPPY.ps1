# Stop only the Node server whose lock and command line identify this installation.
$ErrorActionPreference = 'Stop'
$lockPath = Join-Path $PSScriptRoot 'data\server.lock'
if (-not (Test-Path -LiteralPath $lockPath)) { Write-Host 'OPPY est deja arrete.'; return }
$lock = Get-Content -LiteralPath $lockPath -Raw | ConvertFrom-Json
$serverProcessId = [int]$lock.pid
$entry = Get-CimInstance Win32_Process -Filter "ProcessId = $serverProcessId"
if (-not $entry) { Write-Host 'OPPY est deja arrete. Son verrou sera repris au prochain demarrage.'; return }
$script = Join-Path $PSScriptRoot 'server.mjs'
if ($entry.Name -ne 'node.exe' -or -not $entry.CommandLine -or -not $entry.CommandLine.Contains($script)) {
    throw 'Le verrou ne designe pas ce serveur OPPY. Aucun processus arrete.'
}
Stop-Process -Id $serverProcessId -ErrorAction Stop
Wait-Process -Id $serverProcessId -Timeout 15 -ErrorAction SilentlyContinue
Write-Host 'OPPY arrete. Les donnees sont conservees.'
