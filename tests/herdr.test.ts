import { describe, expect, test } from "bun:test";
import {
  getHerdrClearKeys,
  mapProgramToAgent,
  parseHerdrTerminalInfo,
  resolveClipboardEnv,
} from "../src/herdr.ts";

describe("herdr terminal info parsing", () => {
  test("detects agent from status.app and foreground metadata", () => {
    const infoRaw = JSON.stringify({
      argv: ["/bin/zsh", "-l"],
      cwd: "/Users/test/repo",
      foreground: {
        argv: ["agy", "--dangerously-skip-permissions"],
        cwd: "/Users/test/repo/sub",
        name: "agy",
        pid: 17101,
      },
      status: {
        app: "antigravity",
        state: "idle",
      },
      title: "● repo · 就绪",
    });

    const parsed = parseHerdrTerminalInfo(infoRaw);
    expect(parsed.detectedAgent).toBe("agy");
    expect(parsed.pwd).toBe("/Users/test/repo/sub");
    expect(parsed.foregroundPid).toBe(17101);
    expect(parsed.foregroundArgv0).toBe("agy");
    expect(parsed.programStatus).toBe("idle");
  });

  test("detects pi agent from status object and pi title prefix", () => {
    const fromStatus = parseHerdrTerminalInfo(
      JSON.stringify({
        argv: ["/bin/zsh", "-l"],
        cwd: "/Users/test/repo",
        status: { app: "pi", state: "idle" },
        title: "π - fix bug - repo",
      }),
    );
    expect(fromStatus.detectedAgent).toBe("pi");
    expect(fromStatus.programStatus).toBe("idle");

    expect(mapProgramToAgent("π - fix bug - repo")).toBe("pi");
    expect(mapProgramToAgent("codex")).toBe("codex");
  });

  test("detects omp agent before pi from status.app, argv, and π > title", () => {
    const parsed = parseHerdrTerminalInfo(
      JSON.stringify({
        argv: ["/bin/zsh", "-l"],
        cwd: "/Users/test/repo",
        foreground: {
          argv: ["/Users/test/.local/bin/omp", "--restore", "session.jsonl"],
          cwd: "/Users/test/repo",
          name: "omp",
          pid: 2063,
        },
        status: { app: "omp", state: "idle" },
        title: "π > 💭 OMP: 强制 omp 中文思考链",
      }),
    );
    expect(parsed.detectedAgent).toBe("omp");
    expect(parsed.programStatus).toBe("idle");
    expect(mapProgramToAgent("π > 💭 OMP: 强制 omp 中文思考链")).toBe("omp");
    expect(mapProgramToAgent("/Users/test/.bun/bin/omp")).toBe("omp");
  });
});

describe("resolveClipboardEnv", () => {
  test("injects UTF-8 locale on darwin when locale env vars are missing", () => {
    const env = resolveClipboardEnv({ PATH: "/usr/bin:/bin" }, "darwin");
    expect(env?.LANG).toBe("en_US.UTF-8");
    expect(env?.LC_CTYPE).toBe("UTF-8");
  });

  test("returns undefined when darwin already has UTF-8 locale or on linux", () => {
    expect(resolveClipboardEnv({ LANG: "zh_CN.UTF-8" }, "darwin")).toBeUndefined();
    expect(resolveClipboardEnv({ LC_CTYPE: "UTF-8" }, "darwin")).toBeUndefined();
    expect(resolveClipboardEnv({ PATH: "/usr/bin" }, "linux")).toBeUndefined();
  });
});

describe("getHerdrClearKeys", () => {
  test("uses single-line clear for single line and repeated clear for multiline drafts", () => {
    expect(getHerdrClearKeys("codex", 1)).toEqual(["ctrl+e", "ctrl+u"]);
    expect(getHerdrClearKeys("codex", 3)).toHaveLength(15);
    expect(getHerdrClearKeys("claude", 1)).toHaveLength(120);
  });
});
