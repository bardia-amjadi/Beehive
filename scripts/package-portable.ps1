# Assembles the portable folder from the Tauri release build and smoke-tests its backend.
$ErrorActionPreference = 'Stop'
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
$release = 'apps/desktop/src-tauri/target/release'
$out = 'dist/portable'
Remove-Item dist -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item "$release/Beehive.exe", "$release/beehive-node.exe" $out
Copy-Item "$release/backend" $out -Recurse
Copy-Item LICENSE $out
$node = (node -p "process.versions.node")
Invoke-WebRequest "https://raw.githubusercontent.com/nodejs/node/v$node/LICENSE" -OutFile "$out/NODE-LICENSE.txt"

$env:BEEHIVE_DATA_DIR = Join-Path ([IO.Path]::GetTempPath()) 'beehive-smoke'
$reply = '{"id":1,"method":"providers.list"}' | & "$out/beehive-node.exe" "$out/backend/main.cjs" | ConvertFrom-Json
if (($reply.result | Where-Object installed).Count -ne 13) { throw "Packaged backend smoke test failed: $($reply | ConvertTo-Json -Depth 5)" }

$zip = "dist/Beehive-Portable-v$version.zip"
Compress-Archive "$out/*" $zip
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
"$hash  Beehive-Portable-v$version.zip" | Set-Content dist/SHA256SUMS.txt
