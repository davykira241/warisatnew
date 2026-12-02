$ErrorActionPreference = 'Stop'

$releaseTag = '20261111'
$assetName = 'mpv-x86_64-20261111-git-bcde6b93cc.7z'
$expectedSha256 = 'f259b5fd4b5c395617c948a4fadcdf55bba1c5282fb7c13e88626b3f71072baf'
$mpvSourceRevision = 'bcde6b93cc'
$projectRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$destination = Join-Path $projectRoot 'build/mpv/win-x64'
$tempParent = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [System.IO.Path]::GetTempPath() }
$tempRoot = Join-Path $tempParent 'warisat-mpv'
$archive = Join-Path $tempRoot $assetName
$extractPath = Join-Path $tempRoot 'extracted'

New-Item -ItemType Directory -Force -Path $tempRoot, $extractPath, $destination | Out-Null
$downloadUrl = "https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/$releaseTag/$assetName"
Invoke-WebRequest -Uri $downloadUrl -OutFile $archive -UseBasicParsing
$sha256 = [System.Security.Cryptography.SHA256]::Create()
try {
    $stream = [System.IO.File]::OpenRead($archive)
    try {
        $actualSha256 = [System.BitConverter]::ToString($sha256.ComputeHash($stream)).Replace('-', '').ToLowerInvariant()
    } finally {
        $stream.Dispose()
    }
} finally {
    $sha256.Dispose()
}
if ($actualSha256 -ne $expectedSha256) {
    throw "Le hash SHA-256 du paquet MPV ne correspond pas à la version épinglée."
}

$sevenZip = (Get-Command '7z.exe' -ErrorAction SilentlyContinue).Source
if (-not $sevenZip) {
    if (-not (Get-Command 'choco.exe' -ErrorAction SilentlyContinue)) {
        throw '7-Zip est requis pour extraire le paquet MPV .7z.'
    }
    choco install 7zip.install --yes --no-progress
    $sevenZip = (Get-Command '7z.exe' -ErrorAction Stop).Source
}
& $sevenZip x $archive "-o$extractPath" -y | Out-Null
if ($LASTEXITCODE -ne 0) {
    throw 'L’extraction du paquet MPV a échoué.'
}

$mpvExecutable = Join-Path $extractPath 'mpv.exe'
if (-not (Test-Path $mpvExecutable)) {
    throw 'Le paquet amont vérifié ne contient pas mpv.exe à la racine attendue.'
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
$machine = Get-PeMachine $mpvExecutable
if ($machine -ne 0x8664) {
    throw ('MPV n’est pas un exécutable x64 (machine PE: 0x{0:X4}).' -f $machine)
}

Copy-Item $mpvExecutable (Join-Path $destination 'mpv.exe') -Force
foreach ($fileName in @('mpv.com', 'd3dcompiler_43.dll')) {
    $source = Join-Path $extractPath $fileName
    if (-not (Test-Path $source)) {
        throw "Le paquet MPV ne contient pas la dépendance $fileName."
    }
    if ((Get-PeMachine $source) -ne 0x8664) {
        throw "La dépendance $fileName n’est pas un binaire x64."
    }
    Copy-Item $source (Join-Path $destination $fileName) -Force
}
Copy-Item (Join-Path $extractPath 'mpv/fonts.conf') (Join-Path $destination 'fonts.conf') -Force

foreach ($licenseName in @('LICENSE.GPL', 'LICENSE.LGPL', 'Copyright')) {
    $licenseUrl = "https://raw.githubusercontent.com/mpv-player/mpv/$mpvSourceRevision/$licenseName"
    Invoke-WebRequest -Uri $licenseUrl -OutFile (Join-Path $destination $licenseName) -UseBasicParsing
}
Copy-Item (Join-Path $projectRoot 'desktop/mpv/THIRD-PARTY-NOTICES.txt') `
    (Join-Path $destination 'THIRD-PARTY-NOTICES.txt') -Force

Write-Host "MPV x64 $releaseTag préparé et vérifié dans $destination"
