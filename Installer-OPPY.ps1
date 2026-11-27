# Installation d'OPPY en un double-clic sur Installer-OPPY.cmd : tout est fait d'office, sans question.
# Etapes : 1) Node.js  2) verification  3) une IA locale (Ollama + petit modele)  4) raccourci  5) lancement.
# Node va dans data\node, a l'interieur de ce dossier (pas de droits administrateur).
#
#   .\Installer-OPPY.ps1             # tout installer et lancer, sans question
#   .\Installer-OPPY.ps1 -Questions  # demande avant chaque installation
#   .\Installer-OPPY.ps1 -Verifier   # dit seulement ce qui manque, ne change rien, ne lance rien
param([switch]$Verifier, [switch]$Questions)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }

$ici = $PSScriptRoot
$donnees = Join-Path $ici 'data'
$NODE_VERSION = 'v22.23.2'
$NODE_MIN = [version]'22.13.0'
$MODELE_DEPART = 'qwen3:4b'   # petit (environ 2,5 Go), sait appeler des outils, tourne sans carte graphique

function Titre($texte) { Write-Host ''; Write-Host "== $texte" -ForegroundColor Cyan }
function Ok($texte) { Write-Host "   [ok] $texte" -ForegroundColor Green }
function Info($texte) { Write-Host "   $texte" }
function Attention($texte) { Write-Host "   [!] $texte" -ForegroundColor Yellow }
function Demander($question, $defaut = 'O') {
    if (-not $Questions) { return $defaut -eq 'O' }
    $suffixe = if ($defaut -eq 'O') { '[O/n]' } else { '[o/N]' }
    $reponse = (Read-Host "   $question $suffixe").Trim().ToLower()
    if (-not $reponse) { return $defaut -eq 'O' }
    return $reponse -in @('o', 'oui', 'y', 'yes')
}

function Get-VersionNode($exe) {
    try {
        $v = (& $exe -p 'process.versions.node' 2>$null)
        if ($LASTEXITCODE -eq 0 -and $v) { return [version]("$v".Trim()) }
    } catch { }
    return $null
}

# Meme ordre que le lanceur : Node de cette installation, Node de la suite, Node du systeme.
function Find-Node {
    $candidats = @(
        (Join-Path $donnees 'node\node.exe'),
        (Join-Path (Split-Path $ici -Parent) 'runtime\node-v22.23.2-win-x64\node.exe')
    )
    $systeme = Get-Command node -ErrorAction SilentlyContinue
    if ($systeme) { $candidats += $systeme.Source }
    foreach ($c in $candidats) {
        if (-not (Test-Path -LiteralPath $c)) { continue }
        $v = Get-VersionNode $c
        if ($v -and $v -ge $NODE_MIN) { return [pscustomobject]@{ Chemin = $c; Version = $v } }
    }
    return $null
}

function Install-NodePortable {
    $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
    $nom = "node-$NODE_VERSION-win-$arch"
    $base = "https://nodejs.org/dist/$NODE_VERSION"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("oppy-node-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
        $zip = Join-Path $tmp "$nom.zip"
        Info "Telechargement de Node.js $NODE_VERSION depuis nodejs.org (environ 30 Mo)..."
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$nom.zip" -OutFile $zip
        Info 'Verification de l''empreinte officielle...'
        $sommes = (Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt").Content
        $attendu = ($sommes -split "`n" | Where-Object { $_ -match [regex]::Escape("$nom.zip") } | Select-Object -First 1)
        if (-not $attendu) { throw "Empreinte introuvable pour $nom.zip." }
        $attendu = ($attendu.Trim() -split '\s+')[0].ToLower()
        $reel = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
        if ($reel -ne $attendu) { throw 'L''empreinte du fichier telecharge ne correspond pas : installation annulee, rien n''a ete garde.' }
        Info 'Extraction...'
        Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
        $cible = Join-Path $donnees 'node'
        New-Item -ItemType Directory -Force -Path $donnees | Out-Null
        if (Test-Path -LiteralPath $cible) { Remove-Item -LiteralPath $cible -Recurse -Force }
        Move-Item -LiteralPath (Join-Path $tmp $nom) -Destination $cible
    } finally {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function Test-Port([int]$port) {
    $client = New-Object Net.Sockets.TcpClient
    try {
        $tache = $client.ConnectAsync('127.0.0.1', $port)
        return ($tache.Wait(400) -and $client.Connected)
    } catch { return $false } finally { $client.Close() }
}

# Serveurs de modeles usuels, memes ports que l'assistant d'OPPY (src\setup.mjs).
$SERVEURS = @(
    @{ Nom = 'Ollama'; Port = 11434 }, @{ Nom = 'LM Studio'; Port = 1234 }, @{ Nom = 'llama.cpp'; Port = 8080 },
    @{ Nom = 'Jan'; Port = 1337 }, @{ Nom = 'vLLM'; Port = 8000 }, @{ Nom = 'KoboldCpp'; Port = 5001 }
)
function Find-Serveurs { @($SERVEURS | Where-Object { Test-Port $_.Port }) }

function Find-Ollama {
    $c = Get-Command ollama -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    foreach ($p in @("$env:LOCALAPPDATA\Programs\Ollama\ollama.exe", "$env:ProgramFiles\Ollama\ollama.exe")) {
        if (Test-Path -LiteralPath $p) { return $p }
    }
    return $null
}

try {
    Clear-Host
    Write-Host ''
    Write-Host '  OPPY : installation guidee' -ForegroundColor White
    Write-Host '  Je m''occupe de tout : Node.js, une IA locale, le raccourci, puis le lancement. Ca peut durer quelques minutes.'
    if ($Verifier) { Write-Host '  (mode verification : rien ne sera installe ni lance)' -ForegroundColor DarkGray }

    if ($ici -match '\\Temp\\|\.zip\\') {
        Attention 'Ce dossier ressemble a un dossier temporaire ou a l''interieur d''un ZIP.'
        Info 'Extrais d''abord tout le ZIP dans un dossier personnel (Documents, par exemple), puis relance.'
        if (-not $Verifier) { Read-Host '   Appuie sur Entree pour fermer' | Out-Null }
        exit 1
    }

    # 1) Node.js
    Titre '1/5  Node.js (le moteur qui fait tourner OPPY)'
    $node = Find-Node
    if ($node) {
        Ok "Node.js $($node.Version) trouve ($($node.Chemin))."
    } elseif ($Verifier) {
        Attention "Node.js $NODE_MIN ou plus recent est absent : l'installation guidee proposerait de le telecharger."
    } else {
        Info "Node.js $NODE_MIN ou plus recent est absent de ce PC."
        Info 'J''en mets une copie dans le dossier d''OPPY (data\node) : sans droits administrateur, sans toucher au reste de Windows.'
        if (-not (Demander 'Telecharger Node.js depuis nodejs.org ?')) {
            Info 'Sans Node.js, OPPY ne peut pas demarrer. Installe-le depuis https://nodejs.org puis relance ce fichier.'
            Read-Host '   Appuie sur Entree pour fermer' | Out-Null
            exit 1
        }
        Install-NodePortable
        $node = Find-Node
        if (-not $node) { throw 'Node.js a ete extrait mais ne repond pas. Voir https://nodejs.org pour une installation classique.' }
        Ok "Node.js $($node.Version) installe dans data\node."
    }

    # 2) Verification
    Titre '2/5  Verification de l''installation'
    if ($node) {
        Push-Location $ici
        try { $sortie = (& $node.Chemin 'scripts/preflight.mjs' 2>&1 | Out-String).Trim(); $code = $LASTEXITCODE } finally { Pop-Location }
        if ($code -ne 0) { throw $sortie }
        Ok $sortie
    } else {
        Info '(ignore : Node.js manque)'
    }

    # 3) Un modele pour repondre
    Titre '3/5  Une IA pour repondre'
    $serveurs = Find-Serveurs
    if ($serveurs.Count -gt 0) {
        Ok ('Serveur(s) de modeles deja actif(s) sur ce PC : ' + (($serveurs | ForEach-Object { $_.Nom }) -join ', ') + '.')
        Info 'OPPY te proposera de le choisir au premier lancement.'
    } elseif ($Verifier) {
        Attention 'Aucun serveur de modeles ne repond. L''installation guidee proposerait Ollama, ou une cle d''API en ligne.'
    } else {
        $ollama = Find-Ollama
        if ($ollama) {
            Ok 'Ollama est installe mais ne tourne pas : je le demarre.'
            Start-Process -FilePath $ollama -ArgumentList 'serve' -WindowStyle Hidden
        } else {
            Info 'Aucun serveur de modeles ne tourne sur ce PC.'
            if ($Questions) {
                Info '  1. Installer Ollama (gratuit, tourne sur ton PC, rien ne sort) et un petit modele de depart'
                Info '  2. Utiliser une IA en ligne (OpenRouter, OpenAI, Mistral...) : OPPY te guidera, il faudra une cle ou un compte'
                Info '  3. Plus tard (tu pourras tout faire depuis les Reglages d''OPPY)'
            } else {
                Info 'J''installe Ollama (gratuit, tourne sur ton PC, rien ne sort) et un petit modele de depart.'
            }
            $choix = if ($Questions) { (Read-Host '   Ton choix [1/2/3]').Trim() } else { '1' }
            if ($choix -eq '1') {
                $winget = Get-Command winget -ErrorAction SilentlyContinue
                if ($winget) {
                    Info 'Installation d''Ollama avec winget (Windows peut demander une confirmation)...'
                    & winget install -e --id Ollama.Ollama --accept-package-agreements --accept-source-agreements
                    $ollama = Find-Ollama
                }
                if (-not $ollama) {
                    # Sans winget : l'installeur officiel d'ollama.com, lance seulement si sa signature est valide.
                    try {
                        Info 'Telechargement de l''installeur officiel d''Ollama (ollama.com, plus d''un Go : patience)...'
                        $setup = Join-Path ([IO.Path]::GetTempPath()) 'OllamaSetup.exe'
                        Invoke-WebRequest -UseBasicParsing -Uri 'https://ollama.com/download/OllamaSetup.exe' -OutFile $setup
                        $sig = Get-AuthenticodeSignature -LiteralPath $setup
                        if ($sig.Status -ne 'Valid') { throw 'signature de l''installeur invalide' }
                        Start-Process -FilePath $setup -ArgumentList '/SILENT' -Wait
                        Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue
                        $ollama = Find-Ollama
                    } catch { Attention "Installation d'Ollama impossible ($($_.Exception.Message))." }
                }
                if (-not $ollama) {
                    Attention 'Ollama n''est pas installe. Pas grave : on continue, et OPPY te proposera une IA en ligne a son ouverture.'
                    Info 'Pour l''installer toi-meme plus tard : https://ollama.com/download'
                } else {
                    Ok 'Ollama est installe.'
                    if (-not (Test-Port 11434)) { Start-Process -FilePath $ollama -ArgumentList 'serve' -WindowStyle Hidden }
                }
            } elseif ($choix -eq '2') {
                Info 'Parfait : l''assistant d''OPPY s''ouvrira au premier lancement et te demandera quel service utiliser.'
            } else {
                Info 'D''accord, on verra dans les Reglages d''OPPY.'
            }
        }
        if ($ollama) {
            $limite = (Get-Date).AddSeconds(30)
            while (-not (Test-Port 11434) -and (Get-Date) -lt $limite) { Start-Sleep -Milliseconds 500 }
            if (Test-Port 11434) {
                $modeles = (& $ollama list 2>$null | Out-String)
                if ($modeles -notmatch '\S+\s+\S+\s+\S+\s+\S+') {
                    Info "Ollama n'a encore aucun modele. Je peux en telecharger un petit pour commencer ($MODELE_DEPART, environ 2,5 Go)."
                    if (Demander 'Le telecharger maintenant ?') { & $ollama pull $MODELE_DEPART; if ($LASTEXITCODE -ne 0) { Attention 'Le telechargement a echoue : tu pourras le refaire plus tard.' } else { Ok "$MODELE_DEPART est pret." } }
                } else {
                    Ok 'Ollama a deja au moins un modele.'
                }
            } else {
                Attention 'Ollama ne repond pas encore ; OPPY le retrouvera au premier lancement.'
            }
        }
    }

    # 4) Raccourci
    Titre '4/5  Raccourci sur le Bureau'
    if ($Verifier) {
        Info '(ignore en mode verification)'
    } elseif (Demander 'Creer un raccourci « OPPY » sur le Bureau ?') {
        & (Join-Path $ici 'Lancer-OPPY.ps1') -Raccourci
    } else {
        Info 'Pas de raccourci. Tu pourras toujours double-cliquer sur Lancer-OPPY.cmd.'
    }

    # 5) Lancement
    Titre '5/5  Lancement'
    if ($Verifier) {
        Info '(ignore en mode verification)'
        Write-Host ''
        Write-Host '  Verification terminee.' -ForegroundColor Green
        exit 0
    }
    Info 'J''ouvre OPPY. Au premier demarrage, son assistant t''aide a brancher une IA si ce n''est pas deja fait.'
    & (Join-Path $ici 'Lancer-OPPY.ps1')
    Write-Host ''
    Write-Host '  C''est pret. Pour rouvrir OPPY plus tard : le raccourci du Bureau, ou Lancer-OPPY.cmd.' -ForegroundColor Green
    Start-Sleep -Seconds 4
} catch {
    Write-Host ''
    Write-Host "  L'installation s'est arretee : $($_.Exception.Message)" -ForegroundColor Red
    Write-Host '  Rien de grave : relance Installer-OPPY.cmd, ou regarde docs\depannage.md.'
    Read-Host '   Appuie sur Entree pour fermer' | Out-Null
    exit 1
}
