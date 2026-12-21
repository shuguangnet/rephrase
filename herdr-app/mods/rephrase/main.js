import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, exec, focused, nextCommand, notify, props, run } from "herdr";

function resolveFocusedTerminal() {
  const current = focused();
  return current?.shown ?? current?.terminal ?? current?.agent ?? null;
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

  notify({
    title: "Rephrase",
    body: `正在改写 ${terminal} 的提示词...`,
    level: "info",
    timeout: 2500,
  });

  const scriptPath = `${appHome()}/mods/rephrase/run.sh`;
  void exec("/bin/zsh", [
    "-c",
    'nohup /bin/zsh "$1" "$2" >/dev/null 2>&1 </dev/null &',
    "_",
    scriptPath,
    terminal,
  ]);
}

export default class RephraseRunner extends View {
  init(given, cx) {
    if (checking()) return;

    const p = (given && Object.keys(given).length ? given : props()) || {};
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
    const overlayId = p.overlay;
    triggerRephrase(terminal);
    if (overlayId) closeOverlay(overlayId);
  }

  render() {
    return div();
  }
}
