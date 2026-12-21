# rephrase

[English](./README.md) | 简体中文

面向 Rex 与 Herdr 的插件 + Bun TypeScript CLI，用于检测终端编码 Agent 的输入草稿并将其改写为结构化提示词。

基于 **`@anvia/core`**、**`@anvia/anthropic`** 和 **`@anvia/openai`** 构建。

## 核心特性

- **终端宿主支持：** 支持 **Rex** 和 **Herdr**（自动检测，也可通过 `--host rex|herdr` 手动指定）
- **可自定义模式：** 可在 `~/.config/rephrase/modes/<mode>.md` 中覆盖内置模式或新增自定义模式
- **Agent 适配器：** 支持 `claude`、`codex`、`agy`、`omp`、`pi`、`opencode`，以及通用回退适配器 `generic`
- **Token 与折叠粘贴内容保留：** 原样保留 `@mentions` 和开头的 `/commands`；通过 `rephrase paste-record` 缓存粘贴的长文本与图片，在改写时无损还原折叠芯片（`[Pasted text #1 +20 lines]`、`[Image #1]`）；若未命中缓存则拒绝破坏性原地替换，保护原输入框内容
- **项目上下文感知：** 自动从最近的仓库根目录加载 `AGENTS.md` 和 `README.md`
- **行内加载提示：** 运行改写期间在输入框显示 `⏳ Improving...`（出错时自动还原原草稿）
- **可配置 LLM 后端：** 默认使用 **Anthropic `claude-haiku-4-5`**、推理强度 **`low`**、模式 **`balanced`**

## 安装

```bash
curl -fsSL https://raw.githubusercontent.com/indrazm/rephrase/main/scripts/install.sh | sh
rephrase
```

直接运行 `rephrase` 会启动交互式配置向导（选择服务商、API Key、模型、模式，以及可选的 Rex 插件注册）。

后续升级到最新版本：

```bash
rephrase upgrade
rephrase upgrade --check
```

### 从源码构建

```bash
bun install
bun run build
./dist/rephrase setup
```

然后在 Rex 中激活配置：

```bash
rex config check && rex config reload
```

Rex 默认快捷键为：**`Option + Space`**（`alt+space`）。
若使用 **Herdr.app**（`herdr-app` + `hc`），请参考 [`herdr-app/README.md`](./herdr-app/README.md) 完成原生快捷键与粘贴缓存 Mod 集成（支持 `Cmd + Shift + I` 改写以及折叠长文本/图片的无损还原）。仓库中也提供了插件清单 [`herdr-plugin.toml`](./herdr-plugin.toml)。
若希望在 macOS 上通过 Karabiner-Elements 或 Hammerspoon 配置双击 Option（`⌥⌥`）触发，可绑定执行：

```bash
rephrase run
```

运行日志写入 `/tmp/rephrase.log`。

## CLI 命令

```bash
rephrase                     # 在 TTY 中启动交互式配置向导
rephrase setup               # 启动交互式配置向导
rephrase install             # 在 ~/.config/rex/init.lua 中注册插件
rephrase upgrade [--check]   # 检查并升级到最新 Release 版本
rephrase version             # 输出当前版本号（--version / -v）
rephrase run                 # 检测、改写并原地替换草稿（Rex 或 Herdr）
rephrase run --host herdr    # 强制指定 Herdr 宿主（也支持 --host rex）
rephrase tap --window-ms 400 # 双击防抖门控，窗口内第二次触发执行 'run'
rephrase inspect             # 检查当前聚焦面板并提取草稿
rephrase improve --mode plan # 提取并改写提示词草稿
rephrase rewrite             # 从 stdin 读取草稿或 JSON 并改写
rephrase inject --text "..." # 安全替换当前聚焦终端面板中的提示词
rephrase paste-record        # 记录当前终端面板的剪贴板文本/图片，供折叠粘贴还原使用
rephrase adapters            # 列出受支持的 Agent 适配器
rephrase modes [init]        # 列出可用模式或初始化 ~/.config/rephrase/modes/*.md
rephrase config [init]       # 查看解析后的配置或写入默认配置
```

## 自定义模式

模式系统提示词文件存放在 `~/.config/rephrase/modes/<mode>.md`（与 `config.json` 同目录）。运行 `rephrase setup` 或 `rephrase modes init` 会生成内置模式文件（`balanced.md`、`concise.md`、`thorough.md`、`debug.md`、`plan.md`），随后可按需修改或新建自定义模式（例如新建 `review.md` 并运行 `rephrase run --mode review`）。可在模式文件中使用 `{{agent}}` 占位符引用检测到的编码 Agent。

## 发布

推送与 `package.json` 版本号一致的标签（如 `v0.1.0`）即可触发 `.github/workflows/release.yml`，自动构建 `darwin-arm64`、`darwin-x64`、`linux-arm64` 和 `linux-x64` 二进制产物与 `checksums.txt` 并发布 GitHub Release。

## 构建与测试

```bash
bun test
bun run typecheck
bun run build
```
