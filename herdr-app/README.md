# Herdr.app 集成指南

本目录提供桌面端 **Herdr.app**（`herdr-app` + `hc`）的原生集成 Mod，实现：

- **零闪烁快捷键触发**：默认 `Cmd + Shift + I`（也可在命令面板 `Cmd + Shift + P` 搜索 `Rephrase Prompt`）
- **原生实时流式进度浮窗**：触发后自动在 Herdr.app 中打开**不抢焦点、可拖拽记住位置、不碰剪贴板**的浮动进度卡片，直接复用 `/tmp/rephrase-progress-<terminal>.json` 实时显示 `connecting` → `reasoning` → `generating` → `finalizing` 阶段、耗时、字符数及最终态（`✅ Done [...]` / `⚠️ Failed: ...`），无需手动 `tail -f /tmp/rephrase-herdr.log`；不可用时自动回退为通知提示
- **粘贴长文本与截图自动缓存**：无感接管终端 `Cmd + V` / `Ctrl + V`，0ms 延迟透传原粘贴行为，并在后台调用 `rephrase paste-record` 记录长文本正文与 PNG 截图
- **折叠粘贴内容无损还原**：改写时自动展开 `[Pasted text #1 +20 lines]` 等折叠正文给模型理解，并在写回输入框时将完整正文逐字还原、截图自动重新贴回

## 安装步骤

### 1. 构建并安装 `rephrase` 二进制

```bash
bun install
bun run build
mkdir -p ~/.local/bin
cp ./dist/rephrase ~/.local/bin/rephrase
chmod +x ~/.local/bin/rephrase
```

### 2. 复制 Herdr.app Mod

```bash
mkdir -p ~/.config/herdr-app/mods/rephrase
cp ./herdr-app/mods/rephrase/* ~/.config/herdr-app/mods/rephrase/
chmod +x ~/.config/herdr-app/mods/rephrase/run.sh
```

### 3. 在当前 Layout 中挂载 0px 常驻监听器

在你的 layout JSON（例如 `~/.config/herdr-app/layouts/herdr-powertools.json`）的 `work.children` 末尾加入：

```json
{
  "id": "rephrase-keys",
  "type": "block",
  "content": {
    "mod": "rephrase",
    "props": {
      "listener": true
    }
  },
  "size": {
    "px": 0
  }
}
```

### 4. 在 `~/.config/herdr-app/keys.json` 绑定快捷键

在 `"global"` 中添加：

```json
"cmd-shift-i": "rephrase.run"
```

在 `"terminal"` 中将粘贴快捷键透传至监听器：

```json
"cmd-v": "rephrase.paste",
"ctrl-v": "rephrase.paste-image"
```

### 5. 验证生效

```bash
herdr-app check ~/.config/herdr-app/mods/rephrase
herdr-app status
```

确认输出 `check passed` 且 `"errors": []`。运行日志仍保留在 `/tmp/rephrase-herdr.log`，单终端实时进度状态仍保留在 `/tmp/rephrase-progress-<terminal>.json`；如需同时在终端输入框内刷新进度（会短暂使用剪贴板），仍可在 `~/.config/rephrase/config.json` 中设置 `"liveComposerProgress": true`。
