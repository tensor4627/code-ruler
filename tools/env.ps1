$repoRoot = Split-Path -Parent $PSScriptRoot
$toolsNode = Join-Path $repoRoot '.tools\node'
if (Test-Path $toolsNode) {
  $env:PATH = "$toolsNode;$env:PATH"
}
$env:pnpm_config_store_dir = Join-Path $repoRoot '.lab\pnpm-store'
function npm { & npm.cmd @args }
function npx { & npx.cmd @args }
function dsh { & npx.cmd --yes '@deepseek-ai/dsh@0.2.2-rc.3' @args }
