param([switch]$Uninstall)
# MD 实时监视器：安装/卸载快捷入口（仅写当前用户 HKCU，无需管理员）
$ErrorActionPreference = 'Stop'
$dir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$vbs  = Join-Path $dir 'mdwatch.vbs'
$name = 'MD 实时监视器'
$verb = "用 $name 打开"
$cls  = 'HKCU:\Software\Classes'
$keys = @(
  "$cls\SystemFileAssociations\.md\shell\MdLiveWatch",
  "$cls\SystemFileAssociations\.markdown\shell\MdLiveWatch",
  "$cls\Directory\shell\MdLiveWatch",
  "$cls\Directory\Background\shell\MdLiveWatch",
  "$cls\MdLiveWatch.md"
)
$lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) "$name.lnk"

function Remove-All {
  foreach ($k in $keys) { if (Test-Path -LiteralPath $k) { Remove-Item -LiteralPath $k -Recurse -Force } }
  foreach ($ext in '.md', '.markdown') {
    $k = "$cls\$ext\OpenWithProgids"
    if (Test-Path -LiteralPath $k) { Remove-ItemProperty -LiteralPath $k -Name 'MdLiveWatch.md' -ErrorAction SilentlyContinue }
  }
  if (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk -Force }
}

if ($Uninstall) { Remove-All; Write-Host "已卸载右键菜单、打开方式与桌面快捷方式。"; return }

# 1) 记录 node 路径（优先使用便携版自带 runtime\node.exe，右键调用时不依赖 PATH）
$bundled = @(
  (Join-Path $dir 'runtime\node.exe'),
  (Join-Path $dir 'node.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
$node = if ($bundled) { $bundled } else { (Get-Command node -ErrorAction SilentlyContinue).Source }
if (-not $node) { throw '找不到 node.exe，请先安装 Node.js 或使用包含 runtime\node.exe 的便携版' }
[IO.File]::WriteAllText((Join-Path $dir 'node.path'), $node)

$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$icon = if ($edge) { "`"$edge`",0" } else { 'imageres.dll,-102' }
$cmd1 = "wscript.exe `"$vbs`" `"%1`""
$cmdV = "wscript.exe `"$vbs`" `"%V`""

function Set-Verb($key, $cmd) {
  New-Item -Path "$key\command" -Force | Out-Null
  Set-ItemProperty -LiteralPath $key -Name '(default)' -Value $verb
  Set-ItemProperty -LiteralPath $key -Name 'Icon' -Value $icon
  Set-ItemProperty -LiteralPath "$key\command" -Name '(default)' -Value $cmd
}

# 2) 右键菜单：.md / .markdown 文件、文件夹、文件夹空白处
Set-Verb "$cls\SystemFileAssociations\.md\shell\MdLiveWatch" $cmd1
Set-Verb "$cls\SystemFileAssociations\.markdown\shell\MdLiveWatch" $cmd1
Set-Verb "$cls\Directory\shell\MdLiveWatch" $cmd1
Set-Verb "$cls\Directory\Background\shell\MdLiveWatch" $cmdV

# 3) 「打开方式」列表
$pk = "$cls\MdLiveWatch.md"
New-Item -Path "$pk\shell\open\command" -Force | Out-Null
New-Item -Path "$pk\DefaultIcon" -Force | Out-Null
Set-ItemProperty -LiteralPath $pk -Name '(default)' -Value 'Markdown 文档'
Set-ItemProperty -LiteralPath "$pk\DefaultIcon" -Name '(default)' -Value $icon
Set-ItemProperty -LiteralPath "$pk\shell\open" -Name 'FriendlyAppName' -Value $name
Set-ItemProperty -LiteralPath "$pk\shell\open\command" -Name '(default)' -Value $cmd1
foreach ($ext in '.md', '.markdown') {
  New-Item -Path "$cls\$ext\OpenWithProgids" -Force | Out-Null
  New-ItemProperty -LiteralPath "$cls\$ext\OpenWithProgids" -Name 'MdLiveWatch.md' -Value '' -PropertyType String -Force | Out-Null
}

# 4) 桌面快捷方式（可把文件/文件夹直接拖上去）
$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($lnk)
$s.TargetPath = "$env:SystemRoot\System32\wscript.exe"
$s.Arguments = "`"$vbs`""
$s.WorkingDirectory = $dir
if ($edge) { $s.IconLocation = "$edge,0" }
$s.Description = 'Agent 文档实时监视器'
$s.Save()

Write-Host "安装完成："
Write-Host "  - 右键 .md 文件 / 文件夹 / 文件夹空白处 -> '$verb'（Win11 在「显示更多选项」里）"
Write-Host "  - 右键 .md -> 打开方式 -> '$name'"
Write-Host "  - 桌面快捷方式：$lnk（可直接把 .md 或文件夹拖上去）"
