// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const script = readFileSync('website/index.html', 'utf8').replaceAll('\r\n', '\n').split('<script>')[1].split('</script>')[0];
const win = 'version: 1.0.9\nfiles:\n  - url: Fjoscam Setup 1.0.9.exe\npath: Fjoscam Setup 1.0.9.exe';
const mac = 'version: 1.0.9\nfiles:\n  - url: Fjoscam-1.0.9-arm64.dmg\n  - url: Fjoscam-1.0.9.dmg';

async function links(windows: string, darwin: string) {
  const buttons: Record<string, { href?: string; classList: { remove: () => void } }> = {};
  const document = { getElementById: (id: string) => buttons[id] ??= { classList: { remove: vi.fn() } } };
  const fetch = async (path: string) => ({ ok: true, text: async () => path === 'latest.yml' ? windows : darwin });
  await runInNewContext(script.replace('loadWindows();\nloadMac();', 'Promise.all([loadWindows(), loadMac()])'),
    { document, fetch, console: { error: vi.fn() } });
  return buttons;
}

describe('website download links', () => {
  it('enables exact local installer and disk image names', async () => {
    const result = await links(win, mac);
    expect(result['download-windows'].href).toBe('Fjoscam%20Setup%201.0.9.exe');
    expect(result['download-mac-arm64'].href).toBe('Fjoscam-1.0.9-arm64.dmg');
    expect(result['download-mac-intel'].href).toBe('Fjoscam-1.0.9.dmg');
  });
  it('rejects unlisted, mismatched and external destinations and ambiguous versions', async () => {
    const result = await links(win.replaceAll('Fjoscam Setup', 'https://example.invalid/Setup'), mac.replace('-arm64', ''));
    for (const button of Object.values(result)) expect(button.href).toBeUndefined();
    const bad = await links(win.replace('path: Fjoscam', 'path: Other'), mac + '\nversion: 1.0.8');
    for (const button of Object.values(bad)) expect(button.href).toBeUndefined();
  });
});
