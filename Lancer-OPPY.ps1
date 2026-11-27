# Ouvre OPPY dans sa propre fenetre d'application (Chrome ou Edge en mode
# --app, profil a lui dans data\fenetre). Si le serveur ne repond pas encore,
# il est demarre en arriere-plan, sans console, journal dans data\oppy.log.
#
#   .\Lancer-OPPY.ps1                 # serveur au besoin + fenetre
#   .\Lancer-OPPY.ps1 -SansFenetre    # serveur seulement
#   .\Lancer-OPPY.ps1 -Raccourci      # cree le raccourci « OPPY » sur le Bureau
param([int]$Port = 0, [switch]$SansFenetre, [switch]$Raccourci)
$ErrorActionPreference = 'Stop'
$ici = $PSScriptRoot
$donnees = Join-Path $ici 'data'
New-Item -ItemType Directory -Force -Path $donnees | Out-Null

if ($Raccourci) {
    $lien = Join-Path ([Environment]::GetFolderPath('Desktop')) 'OPPY.lnk'
    $shell = New-Object -ComObject WScript.Shell
    # Pas « $raccourci » : PowerShell ignore la casse, ce serait le parametre -Raccourci.
    $lnk = $shell.CreateShortcut($lien)
    $lnk.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`""
    $lnk.WorkingDirectory = $ici
    $lnk.IconLocation = Join-Path $ici 'public\oppy.ico'
    $lnk.Description = 'OPPY : parler et travailler avec ton IA locale'
    $lnk.Save()
    Write-Host "Raccourci cree : $lien"
    # Les anciens raccourcis (« Atelier », puis « Noeud ») partent s'ils lancent cette installation.
    foreach ($nom in @('Atelier.lnk', ('N' + [char]0x0153 + 'ud.lnk'))) {
        $ancien = Join-Path ([Environment]::GetFolderPath('Desktop')) $nom
        if (-not (Test-Path -LiteralPath $ancien)) { continue }
        $vieux = $shell.CreateShortcut($ancien)
        if ($vieux.WorkingDirectory -eq $ici -or $vieux.Arguments -like "*$ici*") { Remove-Item -LiteralPath $ancien; Write-Host "Ancien raccourci retire : $ancien" }
    }
    return
}

# Node : celui installe par Installer-OPPY (data\node), celui de la suite, sinon celui du systeme (22.13 ou plus).
$node = Join-Path $donnees 'node\node.exe'
if (-not (Test-Path -LiteralPath $node)) { $node = Join-Path (Split-Path $ici -Parent) 'runtime\node-v22.23.2-win-x64\node.exe' }
if (-not (Test-Path -LiteralPath $node)) {
    $trouve = Get-Command node -ErrorAction SilentlyContinue
    if (-not $trouve) { throw 'Node.js 22.13 ou plus recent est requis : https://nodejs.org' }
    $node = $trouve.Source
}
$version = & $node -p 'process.versions.node'
if ($LASTEXITCODE -ne 0 -or [version]$version -lt [version]'22.13.0') {
    throw 'Node.js 22.13 ou plus recent est requis : https://nodejs.org'
}
if (-not $Port) {
    # Le port vient du profil de configuration (src\config.mjs), comme pour le serveur.
    $script = "import('./src/config.mjs').then(m => console.log(m.loadConfig(process.cwd()).port))"
    Push-Location $ici
    try { $Port = [int](& $node --input-type=module -e $script) } finally { Pop-Location }
}
$url = "http://127.0.0.1:$Port"

function Test-OPPY {
    try {
        $etat = Invoke-RestMethod -Uri "$url/api/bootstrap" -TimeoutSec 2
        # Une autre installation peut écouter sur le même port : ne jamais la
        # présenter comme celle que l'utilisateur vient de lancer.
        $espaceAttendu = [IO.Path]::GetFullPath((Join-Path $ici 'workspace')).TrimEnd('\')
        $espaceTrouve = if ($etat.workspace) { [IO.Path]::GetFullPath($etat.workspace).TrimEnd('\') } else { '' }
        if ($etat.token -match '^[a-f0-9]{64}$' -and $etat.version -and $etat.assistant) {
            if ($espaceTrouve -ne $espaceAttendu) { throw "Une autre installation d'OPPY utilise deja le port $Port. Ferme-la ou choisis un autre port." }
            $paquet = Get-Content -LiteralPath (Join-Path $ici 'package.json') -Raw | ConvertFrom-Json
            if ($etat.version -ne $paquet.version) { throw "Une autre version d'OPPY utilise deja le port $Port. Arrete-la avant de lancer cette version." }
            return $true
        }
        return $false
    } catch {
        if ($_.Exception.Message -like "Une autre *d'OPPY utilise deja le port*") { throw }
        return $false
    }
}

if (-not (Test-OPPY)) {
    $journal = Join-Path $donnees 'oppy.log'
    Start-Process -FilePath $node -ArgumentList ('"' + (Join-Path $ici 'server.mjs') + '"') -WorkingDirectory $ici `
        -WindowStyle Hidden -RedirectStandardOutput $journal -RedirectStandardError (Join-Path $donnees 'oppy.err.log') | Out-Null
    $limite = (Get-Date).AddSeconds(20)
    while (-not (Test-OPPY)) {
        if ((Get-Date) -gt $limite) { throw "OPPY n'a pas demarre. Voir $journal et oppy.err.log." }
        Start-Sleep -Milliseconds 300
    }
}
if ($SansFenetre) { return }

$navigateur = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $navigateur) { Start-Process $url; return }

$profil = Join-Path $donnees 'fenetre'
$options = @("--app=$url", "--user-data-dir=`"$profil`"", '--window-size=1440,900', '--no-first-run', '--no-default-browser-check')
# Sur un PC a deux cartes graphiques, un script de l'installation peut choisir celle qui rend la fenetre.
$carte = Join-Path (Split-Path $ici -Parent) 'runtime\chrome-carte.ps1'
if (Test-Path -LiteralPath $carte) {
    try { . $carte; $arg = Get-ArgChromeCarte; if ($arg) { $options += $arg } } catch { }
}
Start-Process -FilePath $navigateur -ArgumentList $options
