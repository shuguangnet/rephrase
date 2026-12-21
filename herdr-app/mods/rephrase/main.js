import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  appHome,
  checking,
  closeOverlay,
  exec,
  focused,
  nextCommand,
  notify,
  openOverlay,
  props,
  readTextFile,
  run,
  theme,
  window,
} from "herdr";

const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const STAGES = [
  { id: "connecting", label: "连接" },
  { id: "reasoning", label: "推理" },
  { id: "generating", label: "生成" },
  { id: "finalizing", label: "完成" },
];
const PROGRESS_OVERLAY_KEY = "rephrase-progress";
const POLL_INTERVAL_MS = 150;
const AUTO_CLOSE_SUCCESS_MS = 2400;
const AUTO_CLOSE_ERROR_MS = 4800;

function resolveFocusedTerminal() {
  const current = focused();
  return current?.shown ?? current?.terminal ?? current?.agent ?? null;
}

function progressFileFor(terminal) {
  const safeId = String(terminal || "focused").replace(/[^a-zA-Z0-9_-]/g, "_");
  return `/tmp/rephrase-progress-${safeId}.json`;
}

function recordPasteInBackground(terminal) {
  if (!terminal) return;
  void exec("/bin/zsh", [
    "-c",
    'nohup /bin/zsh -c \'export LANG="en_US.UTF-8" LC_CTYPE="UTF-8" PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"; "$HOME/.local/bin/rephrase" paste-record --host herdr --block "$1" >/dev/null 2>&1\' _ "$1" >/dev/null 2>&1 </dev/null &',
    "_",
    terminal,
  ]);
}

function openProgressWindow(terminal, progressFile, startedAt) {
  if (typeof openOverlay !== "function") return false;
  try {
    openOverlay({
      mod: "rephrase",
      kind: "window",
      key: PROGRESS_OVERLAY_KEY,
      frame: "none",
      width: 440,
      props: {
        progressOverlay: true,
        terminal,
        progressFile,
        startedAt,
      },
    });
    return true;
  } catch {
    return false;
  }
}

function triggerRephrase(terminal) {
  if (!terminal) {
    notify({
      title: "Rephrase",
      body: "请先点击聚焦一个 AI 终端面板后再触发改写。",
      level: "warning",
      timeout: 3000,
    });
    return;
  }

  const progressFile = progressFileFor(terminal);
  const startedAt = Date.now();
  const opened = openProgressWindow(terminal, progressFile, startedAt);

  if (!opened) {
    notify({
      title: "Rephrase",
      body: `正在改写 ${terminal} 的提示词...`,
      level: "info",
      timeout: 2500,
    });
  }

  const scriptPath = `${appHome()}/mods/rephrase/run.sh`;
  void exec("/bin/zsh", [
    "-c",
    'rm -f "$2"; nohup /bin/zsh "$1" "$3" "$2" >/dev/null 2>&1 </dev/null &',
    "_",
    scriptPath,
    progressFile,
    terminal,
  ]).catch((err) => {
    notify({
      title: "Rephrase 启动失败",
      body: String(err?.message ?? err),
      level: "error",
      timeout: 5000,
    });
  });
}

function parseProgressState(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

function stageIndex(stage) {
  const idx = STAGES.findIndex((item) => item.id === stage);
  return idx >= 0 ? idx : 0;
}

export default class RephraseRunner extends View {
  init(given, cx) {
    const p = (given && Object.keys(given).length ? given : props()) || {};
    this.isProgressOverlay = p.progressOverlay === true;
    this.overlayId = p.overlay;
    this.terminal = p.terminal || "focused";
    this.progressFile = p.progressFile || progressFileFor(this.terminal);
    this.startedAt = typeof p.startedAt === "number" ? p.startedAt : Date.now();
    this.state = {
      stage: "connecting",
      elapsedMs: 0,
      model: "",
      reasoningChars: 0,
      outputChars: 0,
      text: "⏳ Improving... [starting]",
      done: false,
    };
    this.lastRaw = "";
    this.closed = false;

    if (checking()) return;

    if (this.isProgressOverlay) {
      this.startProgressLoop(cx);
      return;
    }

    if (p.listener === true) {
      cx.spawn(async () => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "paste") {
            const terminal = resolveFocusedTerminal();
            run("terminal.paste");
            recordPasteInBackground(terminal);
          } else if (cmd === "paste-image") {
            const terminal = resolveFocusedTerminal();
            run("terminal.paste_image");
            recordPasteInBackground(terminal);
          } else if (cmd === "run") {
            triggerRephrase(resolveFocusedTerminal());
          }
        }
      });
      return;
    }

    const terminal = resolveFocusedTerminal();
    triggerRephrase(terminal);
    if (this.overlayId) closeOverlay(this.overlayId);
  }

  close() {
    this.closed = true;
  }

  startProgressLoop(cx) {
    cx.spawn(async (cx) => {
      let seenDoneAt = 0;

      while (!this.closed) {
        const visible = window()?.visible !== false;
        const raw = await readTextFile(this.progressFile).catch(() => null);

        if (raw && raw !== this.lastRaw) {
          const parsed = parseProgressState(raw);
          if (parsed) {
            this.lastRaw = raw;
            this.state = parsed;
            if (parsed.done === true && seenDoneAt === 0) {
              seenDoneAt = Date.now();
            } else if (parsed.done !== true) {
              seenDoneAt = 0;
            }
            cx.notify();
          }
        } else if (!this.state.done && visible) {
          const elapsed = Math.max(Number(this.state.elapsedMs) || 0, Date.now() - this.startedAt);
          if (Math.floor(elapsed / 500) !== Math.floor((this.state.elapsedMs || 0) / 500)) {
            this.state = { ...this.state, elapsedMs: elapsed };
            cx.notify();
          }
        }

        if (seenDoneAt > 0) {
          const holdMs = this.state.error ? AUTO_CLOSE_ERROR_MS : AUTO_CLOSE_SUCCESS_MS;
          if (Date.now() - seenDoneAt >= holdMs) {
            this.closed = true;
            if (this.overlayId) closeOverlay(this.overlayId);
            return;
          }
        }

        await cx.sleep(visible ? POLL_INTERVAL_MS : 500);
      }
    });
  }

  renderProgress() {
    const t = theme();
    const s = this.state || {};
    const done = s.done === true;
    const failed = done && Boolean(s.error);
    const activeIdx = done && !failed ? STAGES.length : stageIndex(s.stage);
    const sec = (Math.max(0, Number(s.elapsedMs) || 0) / 1000).toFixed(1);
    const statusColor = failed ? t.blocked : done ? t.done : t.accent;
    const statusGlyph = failed ? "!" : done ? "✓" : SPIN[0];
    const hasCounters = (Number(s.reasoningChars) || 0) > 0 || (Number(s.outputChars) || 0) > 0;
    const modelLabel = s.model || "";
    const statusText = s.text || "⏳ Improving...";
    const summaryText = !failed && s.summaryText ? String(s.summaryText) : "";

    return v_flex()
      .id("rephrase-progress-card")
      .w(440)
      .px(14)
      .py(12)
      .gap(9)
      .rounded(10)
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .gap(8)
          .child(
            h_flex()
              .items_center()
              .gap(8)
              .min_w(0)
              .child(
                div()
                  .w(14)
                  .flex_none()
                  .text_size(13)
                  .font_semibold()
                  .text_color(statusColor)
                  .when(!done, (el) => el.frames(SPIN, 90))
                  .child(statusGlyph),
              )
              .child(
                div()
                  .text_size(13)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child("Rephrase"),
              )
              .child(
                div()
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .bg(t.raised)
                  .text_size(11)
                  .text_color(t.muted)
                  .child(this.terminal),
              ),
          )
          .child(
            h_flex()
              .items_center()
              .gap(8)
              .flex_none()
              .child(
                div()
                  .text_size(11)
                  .text_color(t.muted)
                  .child(`${sec}s`),
              )
              .child(
                div()
                  .id("rephrase-progress-close")
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .cursor_pointer()
                  .text_size(12)
                  .text_color(t.muted)
                  .hover((st) => st.bg(t.hover).text_color(t.foreground))
                  .on_mouse_down("left", (_e, cx) => {
                    cx.stop_propagation();
                  })
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    this.closed = true;
                    if (this.overlayId) closeOverlay(this.overlayId);
                  })
                  .child("×"),
              ),
          ),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .children(
            STAGES.map((stage, idx) => {
              const isDone = idx < activeIdx;
              const isActive = !done && idx === activeIdx;
              const badgeBg = isActive ? t.accent : isDone ? t.raised : t.background;
              const badgeFg = isActive ? t.background : isDone ? t.done : t.muted;
              const marker = isDone ? "✓ " : isActive ? "● " : "○ ";
              return div()
                .flex_1()
                .py(3)
                .px(6)
                .rounded(5)
                .bg(badgeBg)
                .border_1()
                .border_color(isActive ? t.accent : t.border)
                .text_size(11)
                .text_color(badgeFg)
                .child(`${marker}${stage.label}`);
            }),
          ),
      )
      .child(
        div()
          .text_size(12)
          .text_color(failed ? t.blocked : done ? t.done : t.foreground)
          .child(statusText),
      )
      .when(Boolean(summaryText), (el) =>
        el.child(
          div()
            .px(8)
            .py(4)
            .rounded(6)
            .bg(t.raised)
            .text_size(11)
            .text_color(t.muted)
            .child(summaryText),
        ),
      )
      .when(Boolean(modelLabel) || hasCounters, (el) =>
        el.child(
          h_flex()
            .justify_between()
            .items_center()
            .gap(8)
            .text_size(11)
            .text_color(t.muted)
            .child(div().min_w(0).truncate().child(modelLabel || " "))
            .child(
              h_flex()
                .gap(8)
                .flex_none()
                .when((Number(s.reasoningChars) || 0) > 0, (row) =>
                  row.child(div().child(`推理 ${Number(s.reasoningChars)} 字符`)),
                )
                .when((Number(s.outputChars) || 0) > 0, (row) =>
                  row.child(div().child(`输出 ${Number(s.outputChars)} 字符`)),
                ),
            ),
        ),
      );
  }

  render() {
    if (this.isProgressOverlay) {
      return this.renderProgress();
    }
    return div();
  }
}
