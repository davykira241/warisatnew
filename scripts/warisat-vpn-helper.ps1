param(
    [ValidateSet('check','import','connect','disconnect','status','remove')]
    [string]$Action,
    [ValidatePattern('^[a-f0-9]{16}$')]
    [string]$ServerId,
    [Parameter(Mandatory=$true)]
    [string]$VpnDirectory
)

$ErrorActionPreference = 'Stop'
$directory = [System.IO.Path]::GetFullPath($VpnDirectory)
$resultPath = Join-Path $directory '.vpn-helper-result.json'

function Write-Result {
    param([hashtable]$Value)
    $json = $Value | ConvertTo-Json -Depth 5 -Compress
    [System.IO.File]::WriteAllText($resultPath, $json, [System.Text.UTF8Encoding]::new($false))
    Write-Output $json
}

function Test-IsElevated {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-WireGuardExe {
    $candidates = @(
        (Join-Path ${env:ProgramFiles} 'WireGuard\wireguard.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'WireGuard\wireguard.exe'),
        (Join-Path $directory 'WireGuard\wireguard.exe')
    ) | Where-Object { $_ -and [System.IO.File]::Exists($_) }
    return $candidates | Select-Object -First 1
}

function Protect-Config {
    param([string]$PlaintextPath, [string]$ProtectedPath)
    Add-Type -AssemblyName System.Security
    $plain = [System.IO.File]::ReadAllBytes($PlaintextPath)
    $protected = [System.Security.Cryptography.ProtectedData]::Protect(
        $plain,
        $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    [System.IO.File]::WriteAllBytes($ProtectedPath, $protected)
}

function Unprotect-Config {
    param([string]$ProtectedPath)
    Add-Type -AssemblyName System.Security
    $protected = [System.IO.File]::ReadAllBytes($ProtectedPath)
    $plain = [System.Security.Cryptography.ProtectedData]::Unprotect(
        $protected,
        $null,
        [System.Security.Cryptography.DataProtectionScope]::CurrentUser
    )
    return [System.Text.Encoding]::UTF8.GetString($plain)
}

function Stop-WarisatTunnel {
    param([string]$TunnelName, [string]$Executable)
    $serviceName = 'WireGuardTunnel$' + $TunnelName
    $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
    if (-not $service) { return }

    & $Executable /uninstalltunnelservice $TunnelName
    if ($LASTEXITCODE -ne 0) {
        throw "Impossible d’arrêter le tunnel WireGuard $TunnelName."
    }
}

if ($Action -in @('connect','disconnect','remove') -and -not (Test-IsElevated)) {
    $arguments = @(
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-File', ('"{0}"' -f $PSCommandPath),
        '-Action', $Action,
        '-VpnDirectory', ('"{0}"' -f $directory)
    )
    if ($ServerId) { $arguments += @('-ServerId', $ServerId) }
    $process = Start-Process -FilePath 'powershell.exe' `
        -ArgumentList $arguments `
        -Verb RunAs -Wait -PassThru
    if ($process.ExitCode -ne 0) {
        throw 'L’opération VPN a été refusée ou a échoué.'
    }
    if (Test-Path $resultPath) {
        Get-Content $resultPath -Raw
    }
    exit 0
}

try {
    [void][System.IO.Directory]::CreateDirectory($directory)

    switch ($Action) {
        'check' {
            $exe = Get-WireGuardExe
            Write-Result @{ accepted = [bool]$exe; executable = [bool]$exe }
        }
        'import' {
            if (-not $ServerId) { throw 'Identifiant VPN requis.' }
            $incoming = Join-Path $directory '.incoming.conf'
            if (-not (Test-Path $incoming)) { throw 'Configuration VPN temporaire absente.' }
            $protected = Join-Path $directory "$ServerId.conf.enc"
            Protect-Config -PlaintextPath $incoming -ProtectedPath $protected
            Remove-Item -LiteralPath $incoming -Force
            Write-Result @{ accepted = $true }
        }
        'status' {
            $services = @()
            if (Get-Command Get-Service -ErrorAction SilentlyContinue) {
                Get-Service -Name 'WireGuardTunnel$Warisat-*' -ErrorAction SilentlyContinue | ForEach-Object {
                    $id = $_.Name -replace '^WireGuardTunnel\$Warisat-', ''
                    $services += @{ id = $id; state = $_.Status.ToString().ToLowerInvariant() }
                }
            }
            $exe = Get-WireGuardExe
            Write-Result @{
                state = $(if ($services.Count -gt 0) { 'connected' } else { 'disconnected' })
                services = $services
                executableAvailable = [bool]$exe
                error = $(if (-not $exe) { 'Le logiciel officiel WireGuard for Windows est requis.' } else { $null })
            }
        }
        'connect' {
            if (-not $ServerId) { throw 'Identifiant VPN requis.' }
            $exe = Get-WireGuardExe
            if (-not $exe) { throw 'WireGuard for Windows n’est pas installé.' }
            $protected = Join-Path $directory "$ServerId.conf.enc"
            if (-not (Test-Path $protected)) { throw 'Configuration VPN absente.' }

            $plain = Join-Path $directory "Warisat-$ServerId.conf"
            [System.IO.File]::WriteAllText(
                $plain,
                (Unprotect-Config -ProtectedPath $protected),
                [System.Text.UTF8Encoding]::new($false)
            )
            & $exe /installtunnelservice $plain
            if ($LASTEXITCODE -ne 0) {
                Remove-Item -LiteralPath $plain -Force -ErrorAction SilentlyContinue
                throw 'Impossible d’installer le service WireGuard.'
            }
            Remove-Item -LiteralPath $plain -Force
            Write-Result @{ success = $true; state = 'connected' }
        }
        'disconnect' {
            $exe = Get-WireGuardExe
            if (-not $exe) { throw 'WireGuard for Windows n’est pas installé.' }
            if ($ServerId) {
                Stop-WarisatTunnel -TunnelName "Warisat-$ServerId" -Executable $exe
                $plain = Join-Path $directory "Warisat-$ServerId.conf"
                Remove-Item -LiteralPath $plain -Force -ErrorAction SilentlyContinue
            } else {
                Get-Service -Name 'WireGuardTunnel$Warisat-*' -ErrorAction SilentlyContinue | ForEach-Object {
                    $name = $_.Name -replace '^WireGuardTunnel\$', ''
                    Stop-WarisatTunnel -TunnelName $name -Executable $exe
                    $plain = Join-Path $directory "$name.conf"
                    Remove-Item -LiteralPath $plain -Force -ErrorAction SilentlyContinue
                }
            }
            Write-Result @{ success = $true; state = 'disconnected' }
        }
        'remove' {
            if (-not $ServerId) { throw 'Identifiant VPN requis.' }
            $exe = Get-WireGuardExe
            $serviceName = 'WireGuardTunnel$Warisat-' + $ServerId
            if (-not $exe -and (Get-Service -Name $serviceName -ErrorAction SilentlyContinue)) {
                throw 'WireGuard for Windows est requis pour arrêter ce tunnel.'
            }
            if ($exe) { Stop-WarisatTunnel -TunnelName "Warisat-$ServerId" -Executable $exe }
            Remove-Item -LiteralPath (Join-Path $directory "$ServerId.conf.enc") -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath (Join-Path $directory "Warisat-$ServerId.conf") -Force -ErrorAction SilentlyContinue
            Write-Result @{ success = $true }
        }
    }
} catch {
    Write-Result @{ success = $false; state = 'error'; error = $_.Exception.Message }
    exit 1
}
