import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

// Recheck even cached downloads just before launch. Arguments never become
// PowerShell source. Reject missing, invalid, untimestamped or changed signers.
const check = [
  "$ErrorActionPreference = 'Stop'",
  "$app = Get-AuthenticodeSignature -LiteralPath $env:FJOSCAM_RUNNING_APP",
  "$update = Get-AuthenticodeSignature -LiteralPath $env:FJOSCAM_INSTALLER",
  "if ($app.Status -ne 'Valid' -or $update.Status -ne 'Valid') { exit 1 }",
  "if (!$update.TimeStamperCertificate -or !$app.SignerCertificate -or !$update.SignerCertificate) { exit 1 }",
  "if ($app.SignerCertificate.Subject -cne $update.SignerCertificate.Subject) { exit 1 }",
  "Write-Output 'Verified'",
].join('\n');

export async function verifyInstaller(path: unknown): Promise<void> {
  if (process.platform !== 'win32') return;
  if (typeof path !== 'string' || !/\.exe$/i.test(path) || !process.env.SystemRoot) throw new Error('Missing Windows installer.');
  const shell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const { stdout } = await promisify(execFile)(shell, ['-NoProfile', '-NonInteractive', '-Command', check], {
    windowsHide: true, timeout: 20000, maxBuffer: 16384,
    env: { ...process.env, FJOSCAM_RUNNING_APP: process.execPath, FJOSCAM_INSTALLER: path },
  });
  if (stdout.trim() !== 'Verified') throw new Error('Update signature verification failed.');
}
