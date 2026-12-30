/**
 * rename-folder — thin button for /rename-folder <source> <destination>.
 *
 * Contains NO rename logic. It resolves the two args to absolute paths,
 * shows the script's dry-run preview, asks for confirmation, then runs the
 * deterministic script with --apply and reports the result. The audit
 * (judgment about name-dependence) is the rename-folder-audit skill, run
 * by the agent before this command — this extension only executes mechanics.
 *
 * Auto-loaded from ~/.pi/agent/extensions/.
 */
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const execFileAsync = promisify(execFile);
const SCRIPT = join(homedir(), ".pi/agent/extensions/rename-folder/rename-folder.mjs");

async function runScript(args: string[]): Promise<{ stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
    return { stdout, stderr };
  } catch (e: any) {
    return { stdout: e.stdout ?? "", stderr: e.stderr ?? String(e.message ?? e) };
  }
}

export default function renameFolderExtension(pi: ExtensionAPI) {
  pi.registerCommand("rename-folder", {
    description: "Rename a folder (dry-run preview + confirm, then runs rename-folder.mjs --apply)",
    handler: async (args, ctx) => {
      const parts = args.trim().split(/\s+/).filter(Boolean);
      if (parts.length !== 2) {
        ctx.ui.notify("Usage: /rename-folder <source> <destination>", "warning");
        return;
      }
      const [src, dst] = parts.map((p) => resolve(ctx.cwd, p));
      if (resolve(ctx.cwd) === src || resolve(ctx.cwd).startsWith(src + "/")) {
        ctx.ui.notify("Refusing: this session sits inside the source folder. Start a session outside it first.", "error");
        return;
      }
      const preview = await runScript([src, dst]);
      if (!preview.stdout.includes("DRY-RUN") && !preview.stdout.includes("Already renamed")) {
        ctx.ui.notify(`Dry-run failed:\n${preview.stderr || preview.stdout}`, "error");
        return;
      }
      const ok = await ctx.ui.confirm(
        "Rename folder?",
        `${src}\n→ ${dst}\n\n${preview.stdout}\nRun with --apply?`,
      );
      if (!ok) {
        ctx.ui.notify("Rename cancelled.", "info");
        return;
      }
      const result = await runScript([src, dst, "--apply"]);
      if (result.stdout.includes("Done:")) {
        ctx.ui.notify(`Rename complete:\n${result.stdout}`, "info");
      } else {
        ctx.ui.notify(`Rename did not complete:\n${result.stderr || result.stdout}`, "error");
      }
    },
  });
}