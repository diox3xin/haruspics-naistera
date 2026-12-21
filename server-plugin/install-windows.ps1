$ErrorActionPreference = 'Stop'
$RepoBase = 'https://raw.githubusercontent.com/diox3xin/haruspics-naistera/fusion-2.0-combined/server-plugin/harupics-mixmedia'
Write-Host ''
Write-Host '=== Harupics MixMedia Bridge: установка для Windows ===' -ForegroundColor Cyan
Write-Host 'Укажите папку SillyTavern — ту, внутри которой лежат config.yaml и папка plugins.'
$STDir = (Read-Host 'Путь к папке SillyTavern').Trim().Trim('"')
if (-not (Test-Path -LiteralPath (Join-Path $STDir 'config.yaml') -PathType Leaf)) { throw "Не найден config.yaml в '$STDir'. Проверьте путь." }
$Config = Join-Path $STDir 'config.yaml'
$PluginDir = Join-Path $STDir 'plugins\harupics-mixmedia'
$Stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$Backup = "$Config.harupics-backup-$Stamp"
Copy-Item -LiteralPath $Config -Destination $Backup
Write-Host "Резервная копия настроек: $Backup" -ForegroundColor DarkGray
New-Item -ItemType Directory -Force -Path $PluginDir | Out-Null
$TempIndex = Join-Path $PluginDir 'index.tmp.js'
$TempPackage = Join-Path $PluginDir 'package.tmp.json'
try {
    Invoke-WebRequest -Uri "$RepoBase/index.js" -OutFile $TempIndex
    Invoke-WebRequest -Uri "$RepoBase/package.json" -OutFile $TempPackage
    if (Get-Command node -ErrorAction SilentlyContinue) {
        & node --check $TempIndex
        if ($LASTEXITCODE -ne 0) { throw 'Проверка JavaScript завершилась ошибкой. Старый файл не заменён.' }
    } else { Write-Warning 'Node.js не найден в PATH. Проверка синтаксиса пропущена.' }
    Move-Item -LiteralPath $TempIndex -Destination (Join-Path $PluginDir 'index.js') -Force
    Move-Item -LiteralPath $TempPackage -Destination (Join-Path $PluginDir 'package.json') -Force
    $Text = [System.IO.File]::ReadAllText($Config)
    if ($Text -match '(?m)^enableServerPlugins\s*:') {
        $Text = [regex]::Replace($Text, '(?m)^enableServerPlugins\s*:.*$', 'enableServerPlugins: true', 1)
    } else {
        $Text = $Text.TrimEnd() + [Environment]::NewLine + 'enableServerPlugins: true' + [Environment]::NewLine
    }
    [System.IO.File]::WriteAllText($Config, $Text, [System.Text.UTF8Encoding]::new($false))
} catch {
    Remove-Item -LiteralPath $TempIndex,$TempPackage -Force -ErrorAction SilentlyContinue
    throw
}
Write-Host ''
Write-Host 'ГОТОВО! MixMedia Bridge установлен.' -ForegroundColor Green
Write-Host 'Теперь полностью закройте SillyTavern и запустите его снова.'
Write-Host 'В журнале сервера ищите: [Harupics MixMedia] server bridge loaded'
Write-Host 'Установщик не запрашивает и не сохраняет API-ключ MixMedia.'
