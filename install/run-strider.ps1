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
  refreshAt       local time of day, such as 05:00, to refresh the documents once a day. A launcher start refreshes
                  at once only if that time has passed since the last successful refresh.
  refreshHours    hours between refreshes when refreshAt is not set (default 24)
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

function Get-NextRefresh($Launch) {
    if ($Launch.refreshAt) {
        $next = (Get-Date).Date + [TimeSpan]::Parse($Launch.refreshAt)
        return $(if ($next -gt (Get-Date)) { $next } else { $next.AddDays(1) })
    }
    $hours = if ($Launch.refreshHours) { [double]$Launch.refreshHours } else { 24 }
    return (Get-Date).AddHours($hours)
}

# Runs a refresh and returns when the next one is due; a failed refresh is tried again after an hour.
function Update-Library($Launch) {
    try {
        if ($Launch.refreshCommand) { Invoke-LaunchCommand $Launch.refreshCommand | ForEach-Object { Write-LaunchLog "refresh: $_" } }
        Set-Content -Path $stamp -Value (Get-Date -Format o)
        return Get-NextRefresh $Launch
    }
    catch {
        Write-LaunchLog "refresh failed, keeping the last documents: $($_.Exception.Message)"
        $retry = (Get-Date).AddHours(1)
        $next = Get-NextRefresh $Launch
        return $(if ($next -lt $retry) { $next } else { $retry })
    }
}

$delay = 60
$due = $null
while ($true) {
    $started = Get-Date
    try {
        $launch = Get-Content (Join-Path $DataDir 'launch.json') -Raw | ConvertFrom-Json
        if ($null -eq $due) {
            # With a set time, a start refreshes at once only if that time passed since the last refresh.
            $due = [datetime]::MinValue
            if ($launch.refreshAt -and (Test-Path $stamp)) {
                $next = Get-NextRefresh $launch
                if ((Get-Item $stamp).LastWriteTime -ge $next.AddDays(-1)) { $due = $next }
            }
        }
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
