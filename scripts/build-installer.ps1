# Puts the portable build inside the installer, builds it, and installs and removes it once as a test.
$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
Compress-Archive 'dist/portable/*' 'apps/installer/src-tauri/payload.zip' -Force
pnpm --filter '@beehive/installer' tauri build --no-bundle
if ($LASTEXITCODE -ne 0) { throw 'The installer did not build' }
$setup = "dist/Beehive-Setup-v$version.exe"
Copy-Item 'apps/installer/src-tauri/target/release/Beehive-Setup.exe' $setup

$dir = Join-Path $env:RUNNER_TEMP 'beehive-installed'
if (-not $env:RUNNER_TEMP) { return } # the install test only runs on a build machine
$run = Start-Process $setup -ArgumentList '--silent', "--dir=$dir" -Wait -PassThru
if ($run.ExitCode -ne 0) { throw "Installation failed with $($run.ExitCode)" }
$env:BEEHIVE_DATA_DIR = Join-Path $env:RUNNER_TEMP 'beehive-installed-data'
$reply = '{"id":1,"method":"providers.list"}' | & "$dir/beehive-node.exe" "$dir/backend/main.cjs" | ConvertFrom-Json
if (($reply.result | Where-Object installed).Count -ne 13) { throw 'The installed application is incomplete' }
$run = Start-Process "$dir/uninstall.exe" -ArgumentList '--uninstall', '--silent' -Wait -PassThru
if ($run.ExitCode -ne 0) { throw "Uninstall failed with $($run.ExitCode)" }
Start-Sleep -Seconds 6
if (Test-Path "$dir/Beehive.exe") { throw 'Uninstall left the application behind' }
