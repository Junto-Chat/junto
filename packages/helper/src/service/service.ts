import { homedir } from 'node:os';
import path from 'node:path';

/** systemd --user unit (Linux, F10.2). Services get a minimal PATH, hence the captured one. */
export function systemdUnit(o: { binary: string; path: string }): string {
  return [
    '[Unit]',
    'Description=Junto helper (runs your AI when you tag it)',
    'After=network-online.target',
    '',
    '[Service]',
    `ExecStart=${o.binary} helper run`,
    'Restart=always',
    'RestartSec=5',
    `Environment=PATH=${o.path}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** launchd LaunchAgent (macOS, F10.2). */
export function launchdPlist(o: { binary: string; path: string; logFile: string }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.junto.helper</string>
  <key>ProgramArguments</key>
  <array><string>${xml(o.binary)}</string><string>helper</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${xml(o.path)}</string></dict>
  <key>StandardOutPath</key><string>${xml(o.logFile)}</string>
  <key>StandardErrorPath</key><string>${xml(o.logFile)}</string>
</dict>
</plist>
`;
}

export const SYSTEMD_UNIT_PATH = () =>
  path.join(homedir(), '.config', 'systemd', 'user', 'junto-helper.service');
export const LAUNCHD_PLIST_PATH = () =>
  path.join(homedir(), 'Library', 'LaunchAgents', 'dev.junto.helper.plist');

/**
 * Find `claude` (and `node`, which an npm-installed claude needs) the way the user's own shell
 * would, so nvm/asdf/mise installs work. Markers fence off any noise from shell start-up files.
 */
export function shellProbeScript(): string {
  return 'echo __JUNTO_BEGIN__; command -v claude; command -v node; echo __JUNTO_END__';
}

export function parseShellProbe(out: string): { claude: string | null; node: string | null } {
  const m = /__JUNTO_BEGIN__\n([\s\S]*?)__JUNTO_END__/.exec(out);
  const lines = (m?.[1] ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('/'));
  const claude = lines.find((l) => /\/claude$/.test(l)) ?? null;
  const node = lines.find((l) => /\/node$/.test(l)) ?? null;
  return { claude, node };
}

/** The PATH the service needs: the folders of claude and node, then the usual system folders. */
export function servicePath(found: { claude: string | null; node: string | null }): string {
  const dirs = [found.claude, found.node]
    .filter((p): p is string => !!p)
    .map((p) => path.dirname(p));
  return [
    ...new Set([
      ...dirs,
      path.join(homedir(), '.local', 'bin'),
      '/usr/local/bin',
      '/opt/homebrew/bin',
      '/usr/bin',
      '/bin',
    ]),
  ].join(':');
}
