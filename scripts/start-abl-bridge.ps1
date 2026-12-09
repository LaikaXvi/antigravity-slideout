<#
.SYNOPSIS
  Starts the Windows ABL Bridge Backend (scripts + file creation/management/removal)
  for Antigravity Slide-Out with optional Cloudflare HTTPS tunnel.
#>
param(
    [string]$Workspace = (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)),
    [int]$Port = 8767,
    [string]$AblBase = "https://api.abliteration.ai/v1",
    [string]$Model = "",
    [switch]$LocalOnly
)

$ErrorActionPreference = "Stop"

# Persistent local bearer token
$tokenFile = Join-Path $env:USERPROFILE ".antigravity-slideout-token"
if (Test-Path $tokenFile) {
    $token = (Get-Content $tokenFile -Raw).Trim()
} else {
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $token = [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')
    Set-Content -Path $tokenFile -Value $token -NoNewline
}

# Persistent ABL API key (stored only in user profile, never in git)
$ablKeyFile = Join-Path $env:USERPROFILE ".antigravity-abl-key"
if ($env:ABL_API_KEY) {
    $ablKey = $env:ABL_API_KEY.Trim()
} elseif (Test-Path $ablKeyFile) {
    $ablKey = (Get-Content $ablKeyFile -Raw).Trim()
} else {
    $sec = Read-Host "Enter Abliteration.ai API Key (saved only to $ablKeyFile)" -AsSecureString
    $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try { $ablKey = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr).Trim() } finally {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
    }
    if ($ablKey) {
        Set-Content -Path $ablKeyFile -Value $ablKey -NoNewline
    }
}

$conn = Get-NetTCPConnection -LocalPort $Port -ErrorAction SilentlyContinue
if ($conn) {
    $conn.OwningProcess | Select-Object -Unique | ForEach-Object {
        Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 300
}

$bridgeScript = Join-Path (Split-Path -Parent $PSScriptRoot) "server\abl_bridge.py"
$argsList = @(
    "-u", $bridgeScript,
    "--workspace", $Workspace,
    "--port", $Port,
    "--token", $token,
    "--abl-base", $AblBase
)
if ($Model) {
    $argsList += @("--model", $Model)
}

if (-not $LocalOnly) {
    $cfExe = Join-Path $env:LOCALAPPDATA "Programs\dev-tools\cloudflared.exe"
    if (Test-Path $cfExe) {
        Write-Host "Starting Cloudflare HTTPS Tunnel in a new window..." -ForegroundColor Cyan
        Start-Process powershell -ArgumentList "-NoExit", "-Command", "& '$cfExe' tunnel --url http://127.0.0.1:$Port --no-autoupdate"
    }
}

Write-Host ""
Write-Host "Windows ABL Bridge: http://127.0.0.1:$Port/chat" -ForegroundColor Green
Write-Host "Bearer Token:       $token" -ForegroundColor Yellow
Write-Host ""

$env:ABL_API_KEY = $ablKey
& python @argsList
