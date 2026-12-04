# M0 开发样件

本目录提供一个能被打成 DSH bundle 的 ESM 包，用于验证命令注册和宿主进程中的 SQLite。包版本为 `0.1.0-rc.1`，宿主精确锁定为 `0.2.2-rc.3`。包标为私有，供本地探测。Spec、Dev、Drift、模型调用、差异审批和正式数据库均在后续实现。

加载时只注册 `/sdd-m0-probe`。人显式调用该命令后，代码创建内存 SQLite 数据库，验证写入及查询，随即关闭。命令没有参数，不接受路径、SQL、代码或 URL。它无需模型凭据，无模型工具、外部命令和网络调用。命令成功只证明宿主能力；审批人的来源需要另做 M0 验证。正式提案的持久化、锁和恢复也需独立测试。

## 在源码目录离线测试和打包

使用具备 `node:sqlite` 的 Node 24 和已有 npm。所有命令都在本 README 所在目录执行，不需要安装依赖。

```sh
npm --offline test
node probe.mjs
npm --offline --ignore-scripts pack
```

最后一条命令生成 `dsh-sdd-m0-probe-0.1.0-rc.1.tgz`。单测覆盖命令注册、非法参数、命令返回值、独立探针重复运行、宿主锁定与 bundle 声明。产物同样携带测试，可在新临时目录中用 `tar -xzf <归档绝对路径>` 解包，再到 `package` 子目录运行 `npm --offline test`。如系统只提供 Node，可直接执行 `node --test probe.test.mjs`。

## M0 · 隔离的 Web profile

以下为 PowerShell 示例。准备版本匹配的 DSH CLI 和其所需 pnpm，从样件目录运行，确认 `dsh --version` 精确输出 `0.2.2-rc.3`。每次演练使用独立的临时 DSH home 和空工作区。可在专用测试机上执行；勿指向日常 profile。

若只有 npm 或 PATH 指向其他版本，先在当前专用 PowerShell 终端定义 `function dsh { & npx.cmd --yes '@deepseek-ai/dsh@0.2.2-rc.3' @args }`。这样下列 Web 安装、启动和卸载命令都会调用同一版启动器。首次获取启动器需要网络或已填充的 npm 缓存。

```powershell
$archivePath = (Resolve-Path './dsh-sdd-m0-probe-0.1.0-rc.1.tgz').Path
$labRoot = Join-Path ([IO.Path]::GetTempPath()) ('sdd-m0-' + [guid]::NewGuid().ToString('N'))
$env:DSH_HOME = Join-Path $labRoot 'home'
New-Item -ItemType Directory -Path (Join-Path $labRoot 'project') -Force | Out-Null
Set-Location -LiteralPath (Join-Path $labRoot 'project')
dsh --version
dsh plugin --profile web add $archivePath
dsh --profile web --dump-config
dsh web
```

在配置输出中找到 `sdd-m0-host`，打开该进程显示的本地 Web 地址，选择上述空目录。在有命令输入入口的会话里提交 `/sdd-m0-probe`。预期得到 `{"probe":"sdd-m0","sqlite":"memory-roundtrip","status":"passed"}`。配置中出现条目与命令实际成功分别登记。若 Web 客户端要求先配置模型才能进入命令界面，记录该前置条件；无需发送模型请求来代替命令验收。停止测试进程，在同一个终端运行 `dsh plugin --profile web remove dsh-sdd-m0-probe`，重新装载后应找不到该命令。关闭此专用终端即可释放临时环境变量。

## M0 · Windows Desktop

使用配有 DSH Desktop rc.3 的独立测试系统账户或虚拟机。先启动一次 Desktop，初始化该账户的 Desktop profile，然后完全退出。通过该版本 **Desktop 安装目录内** 的 `resources/runtime/cli/bin/dsh.cmd` 运行下面的操作；普通 npm CLI 与 Desktop 归属不同。

```powershell
# 指定已核对版本的 Desktop 安装目录及本样件的归档
$desktopCli = Join-Path $desktopInstallDir 'resources/runtime/cli/bin/dsh.cmd'
& $desktopCli --version
& $desktopCli plugin --profile desktop add $archivePath
& $desktopCli plugin --profile desktop list
```

重新启动该测试账户的 Desktop，在会话内执行同一探针。退出 Desktop，再用同一命令入口执行 `plugin --profile desktop remove dsh-sdd-m0-probe`。若运行器版本不匹配，保留实际结果，回到目标版本测试。验收时记录宿主、版本、profile、命令发现与实际结果；凭据和真实项目文件不进入回执。

## 此样件的验证范围

- Windows Node 24.22.3、npm 11.6.2 的离线单测通过，3 项。单独运行 `node probe.mjs` 完成内存 SQLite 读写。
- 已用实际源码目录生成 npm 归档，并在空临时目录解包复跑测试。包内没有运行依赖。
- 本机检查到的 Desktop 随附 CLI 为 `0.2.2-rc.5`，另一个受管运行时为 `0.2.2-rc.1`。目标 rc.3 的 Web 和 Desktop 会话装载、命令实际执行以及重新装卸均有待对应宿主验收。接口锁定表示开发目标。

[DSH 官方 bundle 打包和装载说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md) · [Desktop 随附 CLI 说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md#bundled-command-runtime)
