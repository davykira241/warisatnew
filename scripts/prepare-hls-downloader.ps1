$ErrorActionPreference = 'Stop'

$projectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$destination = Join-Path $projectRoot 'build/hls-downloader/win-x64'
$tempParent = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$tempRoot = Join-Path $tempParent 'warisat-hls-downloader'
$nreArchive = Join-Path $tempRoot 'nre.zip'
$nreExtract = Join-Path $tempRoot 'nre'
$ffmpegArchive = Join-Path $tempRoot 'ffmpeg.zip'
$ffmpegExtract = Join-Path $tempRoot 'ffmpeg'
$checksumFile = Join-Path $tempRoot 'ffmpeg-checksums.sha256'

$nreAsset = 'N_m3u8DL-RE_v0.6.0-beta_win-x64_20260629.zip'
$nreSha256 = '3825fd42ee502f98a9378f6fdddb2f7822709f521806214f466db6935c950f1a'
$nreUrl = 'https://github.com/nilaoda/N_m3u8DL-RE/releases/download/v0.6.0-beta/' + $nreAsset

$ffmpegRelease = 'autobuild-2026-12-31-12-43'
$ffmpegAsset = 'ffmpeg-N-131233-gbb18a56c46-win64-lgpl-shared.zip'
$ffmpegBaseUrl = 'https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/' + $ffmpegRelease + '/'
$ffmpegUrl = $ffmpegBaseUrl + $ffmpegAsset

New-Item -ItemType Directory -Force -Path $tempRoot, $nreExtract, $ffmpegExtract, $destination | Out-Null

function Get-Sha256([string]$filePath) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::OpenRead($filePath)
        try {
            return [System.BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
        } finally {
            $stream.Dispose()
        }
    } finally {
        $sha.Dispose()
    }
}

function Get-PeMachine([string]$filePath) {
    $stream = [System.IO.File]::OpenRead($filePath)
    try {
        $reader = [System.IO.BinaryReader]::new($stream)
        $stream.Position = 0x3c
        $peOffset = $reader.ReadInt32()
        $stream.Position = $peOffset + 4
        return $reader.ReadUInt16()
    } finally {
        $stream.Dispose()
    }
}

Invoke-WebRequest -Uri $nreUrl -OutFile $nreArchive -UseBasicParsing
$actualNreSha256 = Get-Sha256 $nreArchive
if ($actualNreSha256 -ne $nreSha256) {
    throw 'Le hash SHA-256 du paquet N_m3u8DL-RE ne correspond pas à la version épinglée.'
}
Expand-Archive -Path $nreArchive -DestinationPath $nreExtract -Force
$nreSource = Join-Path $nreExtract 'N_m3u8DL-RE.exe'
if (-not (Test-Path $nreSource)) {
    throw 'Le paquet amont N_m3u8DL-RE ne contient pas son exécutable attendu.'
}
if ((Get-PeMachine $nreSource) -ne 0x8664) {
    throw 'N_m3u8DL-RE n’est pas un exécutable Windows x64.'
}
Copy-Item $nreSource (Join-Path $destination 'N_m3u8DL-RE.exe') -Force

Invoke-WebRequest -Uri ($ffmpegBaseUrl + 'checksums.sha256') -OutFile $checksumFile -UseBasicParsing
$expectedFfmpegSha256 = $null
foreach ($line in Get-Content $checksumFile) {
    if ($line -match '^\s*([0-9a-fA-F]{64})\s+\*?(.+?)\s*$' -and $matches[2].Trim() -eq $ffmpegAsset) {
        $expectedFfmpegSha256 = $matches[1].ToLowerInvariant()
        break
    }
}
if (-not $expectedFfmpegSha256) {
    throw 'Le manifeste officiel de sommes SHA-256 ne contient pas le paquet FFmpeg épinglé.'
}

Invoke-WebRequest -Uri $ffmpegUrl -OutFile $ffmpegArchive -UseBasicParsing
$actualFfmpegSha256 = Get-Sha256 $ffmpegArchive
if ($actualFfmpegSha256 -ne $expectedFfmpegSha256) {
    throw 'Le hash SHA-256 du paquet FFmpeg ne correspond pas au manifeste officiel.'
}
Expand-Archive -Path $ffmpegArchive -DestinationPath $ffmpegExtract -Force

$ffmpegBinary = Get-ChildItem -Path $ffmpegExtract -Filter 'ffmpeg.exe' -File -Recurse | Select-Object -First 1
$ffprobeBinary = Get-ChildItem -Path $ffmpegExtract -Filter 'ffprobe.exe' -File -Recurse | Select-Object -First 1
if (-not $ffmpegBinary -or -not $ffprobeBinary) {
    throw 'Le paquet FFmpeg vérifié ne contient pas ffmpeg.exe et ffprobe.exe.'
}

$ffmpegBinDirectory = $ffmpegBinary.Directory.FullName
foreach ($file in Get-ChildItem -Path $ffmpegBinDirectory -File) {
    if ($file.Extension -ieq '.dll' -or $file.Name -ieq 'ffmpeg.exe' -or $file.Name -ieq 'ffprobe.exe') {
        Copy-Item $file.FullName $destination -Force
    }
}
if ((Get-PeMachine (Join-Path $destination 'ffmpeg.exe')) -ne 0x8664 -or
    (Get-PeMachine (Join-Path $destination 'ffprobe.exe')) -ne 0x8664) {
    throw 'Les outils FFmpeg/FFprobe ne sont pas des exécutables Windows x64.'
}

$ffmpegVersion = (& (Join-Path $destination 'ffmpeg.exe') -version 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) {
    throw 'FFmpeg ne démarre pas dans son répertoire de dépendances.'
}
$ffmpegLicense = (& (Join-Path $destination 'ffmpeg.exe') -L 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0 -or $ffmpegLicense -notmatch 'Lesser General Public License') {
    throw 'Le binaire FFmpeg téléchargé ne confirme pas la licence LGPL attendue.'
}
if ($ffmpegLicense -match 'GNU General Public License version') {
    throw 'Un binaire FFmpeg GPL a été détecté ; seul le build LGPL partagé est autorisé.'
}
$ffprobeVersion = (& (Join-Path $destination 'ffprobe.exe') -version 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) {
    throw 'FFprobe ne démarre pas dans son répertoire de dépendances.'
}
$nreVersion = (& (Join-Path $destination 'N_m3u8DL-RE.exe') --version 2>&1 | Out-String)
if ($LASTEXITCODE -ne 0) {
    throw 'N_m3u8DL-RE ne démarre pas sur le runner Windows.'
}

$licenseDirectory = Join-Path $destination 'licenses'
New-Item -ItemType Directory -Force -Path $licenseDirectory | Out-Null
Copy-Item (Join-Path $projectRoot 'desktop/offline/licenses/N_m3u8DL-RE-MIT.txt') $licenseDirectory -Force
Copy-Item (Join-Path $projectRoot 'desktop/offline/licenses/COPYING.LGPLv2.1') $licenseDirectory -Force
Copy-Item (Join-Path $projectRoot 'desktop/offline/THIRD-PARTY-NOTICES.txt') $licenseDirectory -Force

$versionInfo = @(
    'N_m3u8DL-RE=0.6.0-beta'
    'N_m3u8DL-RE-SHA256=' + $nreSha256
    'FFmpeg=N-131233-gbb18a56c46'
    'FFmpeg-variant=win64-lgpl-shared'
    'FFmpeg-release=' + $ffmpegRelease
    'FFmpeg-SHA256=' + $actualFfmpegSha256
)
Set-Content -Path (Join-Path $destination 'engine-versions.txt') -Value $versionInfo -Encoding utf8

Write-Host 'N_m3u8DL-RE, FFmpeg et FFprobe x64 ont été téléchargés, vérifiés et préparés.'
Write-Host ('Moteur N_m3u8DL-RE : ' + $nreVersion.Split([Environment]::NewLine)[0])
Write-Host ('Moteur FFmpeg : ' + $ffmpegVersion.Split([Environment]::NewLine)[0])
