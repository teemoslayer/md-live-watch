param(
  [string]$NodeExe = '',
  [string]$OutZip = ''
)
# 打包 Windows x64 便携版（自带独立 node.exe，解压即用，零依赖）
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not $NodeExe) {
  $cand = @(
    (Join-Path $dir 'runtime\node.exe'),
    (Get-Command node -ErrorAction SilentlyContinue).Source
  ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
  $NodeExe = $cand
}
if (-not $NodeExe -or -not (Test-Path -LiteralPath $NodeExe)) {
  throw '找不到 node.exe，请通过 -NodeExe 指定路径'
}

$distDir = Join-Path $dir 'dist'
New-Item -ItemType Directory -Path $distDir -Force | Out-Null
if (-not $OutZip) {
  $OutZip = Join-Path $distDir 'md-live-watch-portable-win64.zip'
}

$stageRoot = Join-Path $env:TEMP ('md-live-watch-pack-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$stage = Join-Path $stageRoot 'md-live-watch'
New-Item -ItemType Directory -Path $stage -Force | Out-Null

try {
  $items = @(
    'server.js',
    'public',
    'demo',
    'mdwatch.vbs',
    'install.ps1',
    'install.bat',
    'uninstall.bat',
    '启动监视器.bat',
    'README.md',
    'AGENTS.md',
    'PLAN.md'
  )
  foreach ($it in $items) {
    $src = Join-Path $dir $it
    if (Test-Path -LiteralPath $src) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $stage $it) -Recurse -Force
    }
  }
  # 清理 demo 生成的示例产物，保持便携包干净
  $demoGen = Join-Path $stage 'demo\需求示例-改动方案.md'
  if (Test-Path -LiteralPath $demoGen) { Remove-Item -LiteralPath $demoGen -Force }

  $rt = Join-Path $stage 'runtime'
  New-Item -ItemType Directory -Path $rt -Force | Out-Null
  Copy-Item -LiteralPath $NodeExe -Destination (Join-Path $rt 'node.exe') -Force

  if (Test-Path -LiteralPath $OutZip) { Remove-Item -LiteralPath $OutZip -Force }
  Compress-Archive -Path $stage -DestinationPath $OutZip -CompressionLevel Optimal
  $fi = Get-Item -LiteralPath $OutZip
  Write-Host ("打包完成: {0} ({1:N2} MB)" -f $fi.FullName, ($fi.Length / 1MB))
} finally {
  if (Test-Path -LiteralPath $stageRoot) { Remove-Item -LiteralPath $stageRoot -Recurse -Force -ErrorAction SilentlyContinue }
}
