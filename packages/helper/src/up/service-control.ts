import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { juntoHome } from '../config';
import type { Exec } from '../os/exec';
import {
  LAUNCHD_PLIST_PATH,
  launchdPlist,
  SYSTEMD_UNIT_PATH,
  systemdUnit,
} from '../service/service';

const uid = () => process.getuid?.() ?? 501;

/** Install and start the helper as a background service (F10.2): systemd --user / launchd. */
export async function installHelperService(
  exec: Exec,
  o: { binary: string; path: string },
): Promise<{ ok: boolean; detail: string }> {
  if (process.platform === 'darwin') {
    const file = LAUNCHD_PLIST_PATH();
    await mkdir(path.dirname(file), { recursive: true });
    await mkdir(path.join(juntoHome(), 'logs'), { recursive: true, mode: 0o700 });
    await writeFile(
      file,
      launchdPlist({ ...o, logFile: path.join(juntoHome(), 'logs', 'helper.log') }),
    );
    await exec('launchctl', ['bootout', `gui/${uid()}/dev.junto.helper`]);
    const r = await exec('launchctl', ['bootstrap', `gui/${uid()}`, file]);
    return { ok: r.code === 0, detail: r.code === 0 ? `launchd agent ${file}` : r.stderr.trim() };
  }
  const file = SYSTEMD_UNIT_PATH();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, systemdUnit(o));
  await exec('systemctl', ['--user', 'daemon-reload']);
  const r = await exec('systemctl', ['--user', 'enable', '--now', 'junto-helper']);
  if (r.code === 0) await exec('systemctl', ['--user', 'restart', 'junto-helper']);
  return { ok: r.code === 0, detail: r.code === 0 ? `systemd user unit ${file}` : r.stderr.trim() };
}

export async function helperServiceStatus(exec: Exec): Promise<string> {
  if (process.platform === 'darwin') {
    const r = await exec('launchctl', ['print', `gui/${uid()}/dev.junto.helper`]);
    if (r.code !== 0) return 'not installed';
    return /state = running/.test(r.stdout) ? 'running' : 'installed, not running';
  }
  const r = await exec('systemctl', ['--user', 'is-active', 'junto-helper']);
  const s = r.stdout.trim();
  if (s === 'active') return 'running';
  const enabled = await exec('systemctl', ['--user', 'is-enabled', 'junto-helper']);
  return enabled.code === 0 ? `installed, ${s || 'not running'}` : 'not installed';
}

export async function helperServiceControl(exec: Exec, action: 'start' | 'stop'): Promise<boolean> {
  if (process.platform === 'darwin') {
    const r =
      action === 'start'
        ? await exec('launchctl', ['bootstrap', `gui/${uid()}`, LAUNCHD_PLIST_PATH()]).then(
            async (b) =>
              b.code === 0
                ? b
                : exec('launchctl', ['kickstart', '-k', `gui/${uid()}/dev.junto.helper`]),
          )
        : await exec('launchctl', ['bootout', `gui/${uid()}/dev.junto.helper`]);
    return r.code === 0;
  }
  return (await exec('systemctl', ['--user', action, 'junto-helper'])).code === 0;
}
