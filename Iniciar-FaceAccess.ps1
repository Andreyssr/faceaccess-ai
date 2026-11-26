$ErrorActionPreference = 'Stop'
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCommand) {
  $candidates = @(
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )
  $nodePath = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $nodePath) { throw 'Instale Node.js 24 ou superior e tente novamente. O FaceAccess precisa do Node para a API administrativa local.' }
} else { $nodePath = $nodeCommand.Source }
$version = & $nodePath --version
if ($version -notmatch '^v(\d+)\.' -or [int]$Matches[1] -lt 24) { throw "Node.js 24 ou superior é necessário. Versão encontrada: $version" }
& $nodePath (Join-Path $PSScriptRoot 'server.mjs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
