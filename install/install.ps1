#Requires -Version 7
<#
.SYNOPSIS
Installs or updates Strider outside the source folder. Safe to run again.

.PARAMETER DataDir
Folder that holds config.json, launch.json, state, and logs. The app itself goes in its app folder.

.PARAMETER RegisterTask
Starts Strider at sign-in through a scheduled task with no window.
#>
param(
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'Strider'),
    [switch]$RegisterTask
)

$ErrorActionPreference = 'Stop'
$source = Split-Path $PSScriptRoot -Parent
$app = Join-Path $DataDir 'app'
New-Item -ItemType Directory -Force $app | Out-Null

# Stopping the scheduled task leaves its child processes running, so stop them by the folder they run from.
$task = Get-ScheduledTask -TaskName 'Strider' -ErrorAction SilentlyContinue
$wasRunning = $task -and $task.State -eq 'Running'
if ($wasRunning) { Stop-ScheduledTask -TaskName 'Strider' }
Get-CimInstance Win32_Process -Filter "Name='pwsh.exe' OR Name='node.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine.Contains("$app\") } |
    Sort-Object Name -Descending |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

foreach ($item in 'src', 'package.json', 'pnpm-lock.yaml') {
    $target = Join-Path $app $item
    if (Test-Path $target) { Remove-Item $target -Recurse -Force }
    Copy-Item (Join-Path $source $item) $target -Recurse
}
Copy-Item (Join-Path $PSScriptRoot 'run-strider.ps1') (Join-Path $app 'run-strider.ps1') -Force

Push-Location $app
try {
    pnpm install --prod --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw 'pnpm install failed' }
}
finally { Pop-Location }

$commit = git -C $source rev-parse HEAD
if (git -C $source status --porcelain) { $commit = "$commit-modified" }
Set-Content -Path (Join-Path $app 'VERSION') -Value $commit
Write-Output "installed $commit to $app"

if ($RegisterTask) {
    $pwsh = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pwsh.exe'
    if (-not (Test-Path $pwsh)) { $pwsh = (Get-Command pwsh).Source }
    $launcher = Join-Path $app 'run-strider.ps1'
    $arguments = "--headless `"$pwsh`" -NoProfile -ExecutionPolicy Bypass -File `"$launcher`" -DataDir `"$DataDir`""
    $user = "$env:USERDOMAIN\$env:USERNAME"
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
    Register-ScheduledTask -TaskName 'Strider' -Force -Settings $settings `
        -Action (New-ScheduledTaskAction -Execute 'conhost.exe' -Argument $arguments) `
        -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $user) `
        -Principal (New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited) | Out-Null
    Write-Output 'registered the scheduled task Strider; start it with: Start-ScheduledTask -TaskName Strider'
}
if ($wasRunning) {
    Start-ScheduledTask -TaskName 'Strider'
    Write-Output 'restarted the Strider task'
}
