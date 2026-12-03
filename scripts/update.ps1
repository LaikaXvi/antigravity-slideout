<#
.SYNOPSIS
  Pulls the latest continuous GitHub Actions build of Antigravity Slide-Out
  straight into this unpacked extension folder while preserving framework/local-config.js.
#>
param(
    [string]$TargetDir = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = "Stop"
$zipUrl = "https://github.com/LaikaXvi/antigravity-slideout/releases/download/latest/antigravity-slideout.zip"
$tmpZip = Join-Path $env:TEMP "antigravity-slideout-latest.zip"
$localCfg = Join-Path $TargetDir "framework\local-config.js"
$savedLocalCfg = if (Test-Path $localCfg) { Get-Content $localCfg -Raw } else { $null }

Write-Host "Downloading latest CI build..."
Invoke-WebRequest -Uri $zipUrl -OutFile $tmpZip

Write-Host "Extracting into $TargetDir..."
Expand-Archive -Path $tmpZip -DestinationPath $TargetDir -Force
Remove-Item $tmpZip -Force

if ($savedLocalCfg) {
    Set-Content -Path $localCfg -Value $savedLocalCfg -NoNewline
}

$manifest = Get-Content (Join-Path $TargetDir "manifest.json") -Raw | ConvertFrom-Json
Write-Host "Updated to v$($manifest.version). Click Reload in chrome://extensions or edge://extensions."
