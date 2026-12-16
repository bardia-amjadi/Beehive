# Installs SQL Server Express on a throwaway CI runner and tells the tests how to reach it.
$ErrorActionPreference = 'Stop'
choco install sql-server-express -y --no-progress
if ($LASTEXITCODE -ne 0) { throw 'SQL Server Express could not be installed' }
$root = (Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Microsoft SQL Server' | Where-Object PSChildName -like 'MSSQL*.SQLEXPRESS' | Select-Object -Last 1).PSPath
Set-ItemProperty "$root\MSSQLServer" LoginMode 2
Set-ItemProperty "$root\MSSQLServer\SuperSocketNetLib\Tcp" Enabled 1
Set-ItemProperty "$root\MSSQLServer\SuperSocketNetLib\Tcp\IPAll" TcpPort 1433
Set-ItemProperty "$root\MSSQLServer\SuperSocketNetLib\Tcp\IPAll" TcpDynamicPorts ''
Restart-Service 'MSSQL$SQLEXPRESS' -Force
$password = 'Ci-only-Passw0rd!' # this server is destroyed with the job
sqlcmd -b -C -S '.\SQLEXPRESS' -E -Q "ALTER LOGIN sa ENABLE; ALTER LOGIN sa WITH PASSWORD = '$password'; CREATE DATABASE bhtest"
if ($LASTEXITCODE -ne 0) { throw 'SQL Server could not be configured' }
"BEEHIVE_MSSQL_PASSWORD=$password" | Out-File $env:GITHUB_ENV -Append
