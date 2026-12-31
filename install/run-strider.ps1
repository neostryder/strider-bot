#Requires -Version 7
<#
.SYNOPSIS
Keeps Strider running from its install folder.

.DESCRIPTION
Reads launch.json in the data folder:
  config          path of config.json
  tokenCommand    command that prints the bot token on standard output
  refreshCommand  optional command that brings the documents up to date. It runs while the bot is running,
                  once after the launcher starts and then every refreshHours, and the bot then reloads the
                  documents on its own. Only the first run, before any refresh has succeeded, makes the bot
                  wait for it.
  refreshHours    hours between refreshes (default 24)
The token is held in memory and passed only to the bot process.
#>
param(
    [string]$DataDir = (Split-Path $PSScriptRoot -Parent)
)

$ErrorActionPreference = 'Stop'
$created = $false
$name = 'Local\Strider-' + ($DataDir -replace '[^A-Za-z0-9]', '_')
$mutex = [System.Threading.Mutex]::new($true, $name, [ref]$created)
if (-not $created) { exit 0 }

$logs = Join-Path $DataDir 'logs'
New-Item -ItemType Directory -Force $logs | Out-Null
$log = Join-Path $logs 'launcher.log'

function Write-LaunchLog([string]$Text) {
    Add-Content -Path $log -Value ('{0:o} {1}' -f (Get-Date), $Text)
}

function Invoke-LaunchCommand([object[]]$Command) {
    $rest = @($Command | Select-Object -Skip 1)
    $out = & $Command[0] @rest
    if ($LASTEXITCODE -ne 0) { throw "$(Split-Path $Command[-1] -Leaf) exited $LASTEXITCODE" }
    return $out
}

# This file is touched after each successful refresh, and the bot watches it to know when to reload the documents.
$stamp = Join-Path $DataDir 'library.stamp'

# Runs a refresh and returns when the next one is due; a failed refresh is tried again after an hour.
function Update-Library($Launch) {
    $hours = if ($Launch.refreshHours) { [double]$Launch.refreshHours } else { 24 }
    try {
        if ($Launch.refreshCommand) { Invoke-LaunchCommand $Launch.refreshCommand | ForEach-Object { Write-LaunchLog "refresh: $_" } }
        Set-Content -Path $stamp -Value (Get-Date -Format o)
        return (Get-Date).AddHours($hours)
    }
    catch {
        Write-LaunchLog "refresh failed, keeping the last documents: $($_.Exception.Message)"
        return (Get-Date).AddHours([Math]::Min(1, $hours))
    }
}

$delay = 60
$due = [datetime]::MinValue
while ($true) {
    $started = Get-Date
    try {
        $launch = Get-Content (Join-Path $DataDir 'launch.json') -Raw | ConvertFrom-Json
        if ($launch.refreshCommand -and -not (Test-Path $stamp)) { $due = Update-Library $launch }
        $node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
        $env:STRIDER_CONFIG = $launch.config
        $env:DISCORD_TOKEN = "$(Invoke-LaunchCommand $launch.tokenCommand)".Trim()
        $env:STRIDER_RELOAD_FILE = $stamp
        try {
            $process = Start-Process -FilePath $node -ArgumentList "`"$(Join-Path $PSScriptRoot 'src\index.js')`"" -WorkingDirectory $PSScriptRoot `
                -NoNewWindow -PassThru -RedirectStandardOutput (Join-Path $logs 'bot.out.log') `
                -RedirectStandardError (Join-Path $logs 'bot.err.log')
        }
        finally { Remove-Item Env:DISCORD_TOKEN -ErrorAction SilentlyContinue }
        Write-LaunchLog "started, process $($process.Id)"
        while (-not $process.HasExited) {
            if ((Get-Date) -ge $due) { $due = Update-Library $launch; continue }
            $wait = [Math]::Min(($due - (Get-Date)).TotalMilliseconds, 3600000)
            $null = $process.WaitForExit([int][Math]::Max($wait, 1000))
        }
        Write-LaunchLog "bot exited with code $($process.ExitCode)"
    }
    catch { Write-LaunchLog "start failed: $($_.Exception.Message)" }
    $delay = if (((Get-Date) - $started).TotalMinutes -gt 30) { 60 } else { [Math]::Min($delay * 2, 1800) }
    Start-Sleep -Seconds $delay
}
