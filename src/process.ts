export interface RunProcessOptions {
  stdinText?: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
}

export async function runProcess(
  command: string[],
  options: RunProcessOptions = {},
): Promise<string> {
  if (command.length === 0) {
    throw new Error("Command must be a non-empty array.");
  }

  const proc = Bun.spawn(command, {
    stdin: options.stdinText !== undefined ? new TextEncoder().encode(options.stdinText) : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    ...(options.env ? { env: options.env } : {}),
  });

  const timer =
    options.timeoutMs !== undefined ? setTimeout(() => proc.kill(), options.timeoutMs) : undefined;

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);

    if (exitCode !== 0) {
      throw new Error(
        `${command.join(" ")} failed (${exitCode}): ${stderr.trim() || stdout.trim()}`,
      );
    }

    return stdout;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
