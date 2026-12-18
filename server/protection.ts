import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
// The secret goes through stdin, never argv.
export function dpapi(action: 'Protect' | 'Unprotect', data: Buffer) {
  const ps = join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(
    ps,
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
        '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ' +
        '[Console]::Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::' +
        action +
        '($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))',
    ],
    { input: data.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 10000 },
  );
  if (result.status !== 0 || !result.stdout.trim())
    throw Error('无法使用 Windows 数据保护，请用原 Windows 账号启动网关');
  return Buffer.from(result.stdout.trim(), 'base64');
}
