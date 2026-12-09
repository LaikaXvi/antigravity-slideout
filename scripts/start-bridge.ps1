<#
.SYNOPSIS
  Starts the bare-machine Antigravity CLI bridge and a Cloudflare HTTPS tunnel
  (remote-accessible by default, bearer-token protected) from a standalone
  Windows PowerShell session outside Antigravity IDE.

.EXAMPLE
  .\scripts\start-bridge.ps1
  .\scripts\start-bridge.ps1 -SkipPermissions
  .\scripts\start-bridge.ps1 -LocalOnly
#>
param(
    [string]$Workspace = "C:\Users\Layla Branom\Documents\remote",
    [int]$Port = 8766,
    [string]$Mode = "accept-edits",
    [switch]$SkipPermissions,
    [switch]$LocalOnly
)

$ErrorActionPreference = "Stop"

# Persistent local bearer token (stored outside git in user profile)
$tokenFile = Join-Path $env:USERPROFILE ".antigravity-slideout-token"
if (Test-Path $tokenFile) {
    $token = (Get-Content $tokenFile -Raw).Trim()
} else {
    $bytes = New-Object byte[] 24
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $token = [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')
    Set-Content -Path $tokenFile -Value $token -NoNewline
}

# Free port if an older bridge is still listening
$conn = Get-NetTCPConnection -LocalPort $Port -ErrorAction SilentlyContinue
if ($conn) {
    $conn.OwningProcess | Select-Object -Unique | ForEach-Object {
        Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue
    }
    Start-Sleep -Milliseconds 400
}

$bridgeScript = Join-Path (Split-Path -Parent $PSScriptRoot) "server\antigravity_bridge.py"
$argsList = @(
    "-u", $bridgeScript,
    "--workspace", $Workspace,
    "--port", $Port,
    "--mode", $Mode,
    "--token", $token
)
if ($SkipPermissions) {
    $argsList += "--skip-permissions"
}

if (-not $LocalOnly) {
    $cfExe = Join-Path $env:LOCALAPPDATA "Programs\dev-tools\cloudflared.exe"
    if (Test-Path $cfExe) {
        Write-Host "Starting Cloudflare HTTPS Tunnel in a new window (use <tunnel-url>/chat on remote devices)..." -ForegroundColor Cyan
        Start-Process powershell -ArgumentList "-NoExit", "-Command", "& '$cfExe' tunnel --url http://127.0.0.1:$Port --no-autoupdate"
    } else {
        Write-Warning "cloudflared.exe not found at $cfExe; starting local bridge only."
    }
}

Write-Host ""
Write-Host "Local Endpoint: http://127.0.0.1:$Port/chat" -ForegroundColor Green
Write-Host "Bearer Token:   $token" -ForegroundColor Yellow
Write-Host "(Saved in $tokenFile — same token across restarts)" -ForegroundColor DarkGray
Write-Host ""

$ablKeyFile = Join-Path $env:USERPROFILE ".antigravity-abl-key"
if (-not $env:ABL_API_KEY -and (Test-Path $ablKeyFile)) {
    $env:ABL_API_KEY = (Get-Content $ablKeyFile -Raw).Trim()
}

& python @argsList
