#Requires -Version 7
<#
.SYNOPSIS
Keeps Strider running from its install folder.

.DESCRIPTION
Reads launch.json in the data folder:
  config          path of config.json
  tokenCommand    command that prints the bot token on standard output
  refreshCommand  optional command run before each start, for example to rebuild the corpus
  restartHours    hours one run lasts before a restart reloads the documents (default 24)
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

$delay = 60
while ($true) {
    $started = Get-Date
    try {
        $launch = Get-Content (Join-Path $DataDir 'launch.json') -Raw | ConvertFrom-Json
        if ($launch.refreshCommand) {
            try { Invoke-LaunchCommand $launch.refreshCommand | ForEach-Object { Write-LaunchLog "refresh: $_" } }
            catch { Write-LaunchLog "refresh failed, keeping the last documents: $($_.Exception.Message)" }
        }
        $node = (Get-Command node -CommandType Application | Select-Object -First 1).Source
        $env:STRIDER_CONFIG = $launch.config
        $env:DISCORD_TOKEN = "$(Invoke-LaunchCommand $launch.tokenCommand)".Trim()
        try {
            $process = Start-Process -FilePath $node -ArgumentList "`"$(Join-Path $PSScriptRoot 'src\index.js')`"" -WorkingDirectory $PSScriptRoot `
                -NoNewWindow -PassThru -RedirectStandardOutput (Join-Path $logs 'bot.out.log') `
                -RedirectStandardError (Join-Path $logs 'bot.err.log')
        }
        finally { Remove-Item Env:DISCORD_TOKEN -ErrorAction SilentlyContinue }
        Write-LaunchLog "started, process $($process.Id)"
        $hours = if ($launch.restartHours) { [double]$launch.restartHours } else { 24 }
        if (-not $process.WaitForExit([int]($hours * 3600000))) {
            Stop-Process -Id $process.Id -Force
            Write-LaunchLog 'restarting to reload documents'
            $delay = 60
            continue
        }
        Write-LaunchLog "bot exited with code $($process.ExitCode)"
    }
    catch { Write-LaunchLog "start failed: $($_.Exception.Message)" }
    $delay = if (((Get-Date) - $started).TotalMinutes -gt 30) { 60 } else { [Math]::Min($delay * 2, 1800) }
    Start-Sleep -Seconds $delay
}
