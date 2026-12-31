<#
.SYNOPSIS
  Резервная копия архива шлюза: база и аудио. Копия всегда одна — новая заменяет прежнюю.

.DESCRIPTION
  .\scripts\backup.ps1            сделать копию, если прежней больше недели (так запускает планировщик)
  .\scripts\backup.ps1 -Force     сделать копию сейчас
  .\scripts\backup.ps1 -Install   включить еженедельную копию (задача планировщика Windows)
  .\scripts\backup.ps1 -Uninstall выключить её

  Прежняя копия удаляется, только когда новая готова и проверена. Ключи (каталог secrets) в копию не входят.
#>
param(
    # каталог для копии; лучше на другом диске, чем данные Docker
    [string]$Destination = (Join-Path (Split-Path (Split-Path $PSScriptRoot)) 'backups'),
    [switch]$Force,
    [switch]$Install,
    [switch]$Uninstall
)

$ErrorActionPreference = 'Stop'
$Repo = Split-Path $PSScriptRoot
$TaskName = 'ai_gateway backup'
$MaxAgeDays = 7
$WarnAgeDays = 14

$Current = Join-Path $Destination 'aigw-backup'
$New = "$Current.new"
$Old = "$Current.old"
$Log = Join-Path $Destination 'aigw-backup.log'
$Warned = Join-Path $Destination 'aigw-backup.warned'

function Invoke-Docker {
    # stderr docker не должен сам по себе прерывать скрипт: решает код возврата
    $ErrorActionPreference = 'Continue'
    $output = & docker @args 2>&1 | ForEach-Object { "$_" }
    if ($LASTEXITCODE -ne 0) { throw "docker $($args[0..1] -join ' '): $($output -join ' ')" }
    $output
}

function Get-CopyAge {
    $dump = Join-Path $Current 'aigw.dump'
    if (Test-Path $dump) { ((Get-Date) - (Get-Item $dump).LastWriteTime).TotalDays } else { $null }
}

function New-Copy {
    $config = (Invoke-Docker compose config --format json) -join "`n" | ConvertFrom-Json
    $image = $config.services.postgres.image
    $volume = $config.volumes.'gateway-data'.name

    if (Test-Path $New) { Remove-Item $New -Recurse -Force }
    New-Item $New -ItemType Directory -Force | Out-Null

    # сначала база, потом файлы: у каждой записи из базы аудио к этому времени уже лежит в томе
    Invoke-Docker compose exec -T postgres sh -c 'pg_dump -Fc -U $POSTGRES_USER -f /tmp/aigw.dump $POSTGRES_DB' | Out-Null
    Invoke-Docker compose cp postgres:/tmp/aigw.dump (Join-Path $New 'aigw.dump') | Out-Null
    Invoke-Docker compose exec -T postgres rm /tmp/aigw.dump | Out-Null
    Invoke-Docker run --rm -v "${volume}:/d:ro" -v "${New}:/b" $image tar czf /b/gateway-data.tgz --exclude=secrets -C /d . | Out-Null

    # проверка: оба файла читаются до конца, таблицы на месте, ключей нет
    $check = 'set -e; pg_restore -f /dev/null /b/aigw.dump; gzip -t /b/gateway-data.tgz; ' +
        'pg_restore -l /b/aigw.dump | grep -c TABLE.DATA; tar tzf /b/gateway-data.tgz > /tmp/l; ' +
        'grep -c secrets /tmp/l || true; grep -vc /$ /tmp/l || true'
    $tables, $secrets, $files = Invoke-Docker run --rm -v "${New}:/b:ro" $image sh -c $check | ForEach-Object { [int]$_ }
    if ($tables -lt 1) { throw 'в копии базы нет таблиц' }
    if ($secrets -ne 0) { throw 'в копию попали ключи' }

    $commit = & git -C $Repo rev-parse --short HEAD
    @(
        "Копия архива ai_gateway от $(Get-Date -Format 'yyyy-MM-dd HH:mm')",
        "Версия шлюза: $commit",
        "Таблиц: $tables, файлов: $files. Ключей в копии нет.",
        'Как восстановить — README шлюза, раздел «Резервная копия».'
    ) | Set-Content (Join-Path $New 'info.txt') -Encoding UTF8

    if (Test-Path $Current) { Rename-Item $Current $Old }
    Rename-Item $New $Current
    if (Test-Path $Old) { Remove-Item $Old -Recurse -Force }
    "готово: таблиц $tables, файлов $files"
}

if ($Install) {
    $script = Join-Path $PSScriptRoot 'backup.ps1'
    # conhost --headless: без мелькающего окна
    $action = New-ScheduledTaskAction -Execute 'conhost.exe' -WorkingDirectory $Repo `
        -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`" -Destination `"$Destination`""
    # раз в час — только проверка возраста: компьютер и Docker включены не всегда
    $trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).Date -RepetitionInterval (New-TimeSpan -Hours 1)
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
        -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew
    $user = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Principal $user -Force | Out-Null
    "Еженедельная копия включена: $Current"
    return
}
if ($Uninstall) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    'Еженедельная копия выключена, сделанная копия осталась.'
    return
}

New-Item $Destination -ItemType Directory -Force | Out-Null
# прервали между переименованиями — вернуть прежнюю копию
if (-not (Test-Path $Current) -and (Test-Path $Old)) { Rename-Item $Old $Current }

$age = Get-CopyAge
if (-not $Force -and $null -ne $age -and $age -lt $MaxAgeDays) {
    "Копии меньше недели ($([math]::Round($age, 1)) дн.), новая не нужна."
    return
}

Push-Location $Repo
try {
    $result = New-Copy
    if (Test-Path $Warned) { Remove-Item $Warned }
    "$(Get-Date -Format 'yyyy-MM-dd HH:mm') $result" | Tee-Object $Log
}
catch {
    "$(Get-Date -Format 'yyyy-MM-dd HH:mm') ОШИБКА, прежняя копия не тронута: $_" | Tee-Object $Log
    if (Test-Path $New) { Remove-Item $New -Recurse -Force }
    # не мешать, пока копия не слишком старая; напоминать не чаще раза в день
    $today = Get-Date -Format 'yyyy-MM-dd'
    $silent = $Force -or ($null -ne $age -and $age -lt $WarnAgeDays) -or
        ((Test-Path $Warned) -and (Get-Content $Warned) -eq $today)
    if (-not $silent) {
        Set-Content $Warned $today
        $text = "Копия архива шлюза давно не обновлялась. Запустите Docker и шлюз: копия сделается сама в течение часа.`n`nПодробности: $Log"
        (New-Object -ComObject WScript.Shell).Popup($text, 0, 'ai_gateway: резервная копия', 48) | Out-Null
    }
    exit 1
}
finally { Pop-Location }
