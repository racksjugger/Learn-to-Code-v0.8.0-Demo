// Finds the Claude Code program. Programs are started without a shell (proc.ts), which on Windows can't run npm's
// claude.cmd, so the real claude.exe behind it is used instead.
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { which } from '../proc';

/** Returns the Claude Code program to run: the setting, else the one on PATH, else the native installer's; plain `claude` if none is found. */
export function findClaude(setting = 'claude', home = os.homedir()): string {
  const wanted = setting.trim() || 'claude';
  if (process.platform !== 'win32') return wanted;
  const found = /[\\/]/.test(wanted) ? wanted : which(wanted);
  const program = found && behindShim(found);
  if (program) return program;
  const native = path.join(home, '.local', 'bin', 'claude.exe'); // PATH may not have caught up with a new install
  return existsSync(native) ? native : 'claude';
}

/** Returns the claude.exe behind npm's claude.cmd (undefined if it isn't there); any other program is returned as it is. */
function behindShim(file: string): string | undefined {
  if (!/\.(cmd|bat)$/i.test(file)) return file;
  const exe = path.join(path.dirname(file), 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
  return existsSync(exe) ? exe : undefined;
}
