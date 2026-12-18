import type { X509Certificate } from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import { caName } from './https.js';

// Keep the certificate open read-only from verification through certutil's import.
// Only the Windows certificate utility needs elevation. Never run a downloaded
// PowerShell script as administrator or change the machine's execution policy.
function installCommand(sha256: string) {
  const script = String.raw`
    $ErrorActionPreference = 'Stop';
    $result = 1;
    $file = $null;
    try {
      if (!(Test-Path -LiteralPath $env:Q3_CERT -PathType Leaf)) { throw '请先右键压缩包，选择“全部解压”，再双击 Install.cmd。' };
      $file = [IO.File]::OpenRead($env:Q3_CERT);
      $hash = (Get-FileHash -InputStream $file -Algorithm SHA256).Hash;
      if ($hash -ne '${sha256}') { throw '证书与安装包不匹配，已停止。请重新下载或联系管理员。' };
      $ca = [Security.Cryptography.X509Certificates.X509Certificate2]::new($file.Name);
      if ($ca.NotBefore -gt (Get-Date) -or $ca.NotAfter -le (Get-Date)) { throw '证书不在有效期内，请检查电脑日期或联系管理员。' };
      $root = 'Cert:\LocalMachine\Root\' + $ca.Thumbprint;
      Write-Host ('Q3 Gateway   ' + $ca.Subject);
      Write-Host ('SHA-256  ' + $hash);
      foreach ($scope in 'LocalMachine','CurrentUser') {
        if (Test-Path -LiteralPath ('Cert:\' + $scope + '\Disallowed\' + $ca.Thumbprint)) { throw '电脑已禁止信任此证书，请联系管理员。' };
      };
      if (Test-Path -LiteralPath $root) {
        Write-Host '这台电脑已安装网关根证书，无需重复安装。' -ForegroundColor Green;
      } elseif ($env:Q3_CHECK) {
        Write-Host '证书文件校验通过。检查模式未安装证书。';
      } else {
        Write-Host '即将为这台电脑的所有用户安装网关根证书。请在 Windows 提示中选择“是”。';
        $system = [Environment]::SystemDirectory;
        $arguments = '-addstore Root ' + [char]34 + $file.Name + [char]34;
        $proc = Start-Process -FilePath (Join-Path $system 'certutil.exe') -ArgumentList $arguments -WorkingDirectory $system -Verb RunAs -WindowStyle Hidden -Wait -PassThru;
        if ($proc.ExitCode -ne 0 -or !(Test-Path -LiteralPath $root)) { throw '安装未完成。请确认有管理员权限，或联系管理员。' };
        Write-Host '安装成功。' -ForegroundColor Green;
      };
      if (!$env:Q3_CHECK) { Write-Host '请在右下角托盘退出 Claude，再重新打开。使用命令行时请重开终端。' };
      $result = 0;
    } catch {
      Write-Host ('未完成  ' + $_.Exception.Message) -ForegroundColor Yellow;
    } finally {
      if ($file) { $file.Dispose() };
    };
    exit $result
  `;
  // cmd.exe joins the quoted PowerShell lines. Keep paths out of the script text.
  const lines = script
    .trim()
    .split(/\r?\n/)
    .map((line) => '"' + line.trim() + '"');
  return [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'chcp 65001 >nul',
    'title Q3 Gateway',
    'set "PSModulePath=%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\Modules"',
    'set "Q3_CERT=%~dp0' + caName + '"',
    'set "Q3_CHECK="',
    'if /i "%~1"=="--check" set "Q3_CHECK=1"',
    '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command ^',
    '  ' + lines.join(' ^\r\n  '),
    'set "Q3_RESULT=%ERRORLEVEL%"',
    'if not defined Q3_CHECK pause',
    'exit /b %Q3_RESULT%',
    '',
  ].join('\r\n');
}

function macCommand(sha256: string) {
  return String.raw`#!/bin/sh
set -eu
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
cd "$(/usr/bin/dirname "$0")"
expected='${sha256}'
keychain=/Library/Keychains/System.keychain
tmp=$(/usr/bin/mktemp -d /private/tmp/q3-ca.XXXXXXXX)
cert="$tmp/ca.cer"
trap '/bin/rm -f "$cert"; /bin/rmdir "$tmp"' EXIT
/bin/cp './${caName}' "$cert" || fail '请完整解压后再双击 Install.command。'
actual=$(/usr/bin/shasum -a 256 "$cert" | /usr/bin/awk '{print toupper($1)}')
[ "$actual" = "$expected" ] || fail '证书与安装包不匹配。请重新下载或联系管理员。'
printf 'Q3 Gateway   SHA-256  %s\n' "$actual"
if [ "$#" -gt 0 ] && [ "$1" = --check ]; then
  echo '证书文件校验通过。检查模式未安装证书。'
  exit 0
fi
trusted() {
  /usr/bin/security find-certificate -a -Z "$keychain" | /usr/bin/grep -Fiq "$expected" &&
    /usr/bin/security verify-cert -q -L -l -p ssl -c "$cert"
}
if trusted; then
  echo '这台 Mac 已安装网关根证书，无需重复安装。'
else
  echo '即将为这台 Mac 安装网关根证书，仅用于 SSL。请在系统弹窗中授权。'
  if ! /usr/bin/osascript - "$cert" <<'APPLESCRIPT'
on run argv
  set caFile to quoted form of (item 1 of argv)
  do shell script "/usr/bin/security add-trusted-cert -d -r trustRoot -p ssl -k /Library/Keychains/System.keychain " & caFile with administrator privileges
end run
APPLESCRIPT
  then
    fail '未完成安装。请确认有管理员权限，或联系管理员。'
  fi
  trusted || fail '未能确认系统已信任证书，请联系管理员。'
  echo '安装成功。'
fi
echo '请在 Claude 中按 Command + Q 完全退出后重开。使用命令行时请重开终端。'
`.replaceAll('\r\n', '\n');
}

export const installers = {
  windows: { name: 'Q3-Gateway-Windows.zip', entry: 'Install.cmd', command: installCommand },
  mac: { name: 'Q3-Gateway-Mac.zip', entry: 'Install.command', command: macCommand },
};

export function buildInstaller(ca: X509Certificate, platform: keyof typeof installers) {
  const { entry, command } = installers[platform];
  const script = strToU8(command(ca.fingerprint256.replaceAll(':', '')));
  // Finder needs the Unix executable bit to open .command with a double click.
  // Fixed timestamps keep the ZIP digest stable across server restarts.
  return Buffer.from(
    zipSync(
      {
        [entry]: [script, { os: 3, attrs: (0o100755 << 16) >>> 0 }],
        [caName]: [ca.raw, { os: 3, attrs: (0o100644 << 16) >>> 0 }],
      },
      { level: 0, mtime: new Date(2020, 0, 1) },
    ),
  );
}
