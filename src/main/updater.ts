import { verifyInstaller } from './verifyInstaller.js';
import { BrowserWindow, app } from 'electron';
import { autoUpdater, type ProgressInfo } from 'electron-updater';
import type { UpdateStatus } from '../shared/types.js';

export class AppUpdater {
  private installer?: string;
  private lastAvailableVersion: string | undefined;
  private downloadedVersion: string | undefined;
  private installation: Promise<void> | undefined;

  constructor(private readonly withInstallation: (launch: () => void) => Promise<void> = async (launch) => { launch(); }) {
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;

    autoUpdater.on('checking-for-update', () => this.broadcast({ state: 'checking', currentVersion: app.getVersion() }));
    autoUpdater.on('update-available', (info) => {
      if (this.downloadedVersion !== info.version) this.downloadedVersion = undefined;
      this.lastAvailableVersion = info.version;
      this.broadcast({
        state: 'available',
        currentVersion: app.getVersion(),
        version: info.version,
        releaseDate: info.releaseDate,
        releaseName: info.releaseName ?? undefined,
      });
    });
    autoUpdater.on('update-not-available', () => this.broadcast({ state: 'not-available', currentVersion: app.getVersion() }));
    autoUpdater.on('download-progress', (progress) => this.broadcast(downloadStatus(progress, this.lastAvailableVersion)));
    autoUpdater.on('update-downloaded', (info) => {
      this.installer = info.downloadedFile;
      this.downloadedVersion = info.version;
      this.lastAvailableVersion = info.version;
      this.broadcast({ state: 'downloaded', currentVersion: app.getVersion(), version: info.version });
    });
    autoUpdater.on('error', () => { this.installation = undefined; this.reportError(); });
  }

  getVersion(): string {
    return app.getVersion();
  }

  checkForUpdates(): UpdateStatus {
    if (!app.isPackaged) {
      return { state: 'error', currentVersion: app.getVersion(), message: 'Auto-update can only be tested from a packaged app.' };
    }
    try { void autoUpdater.checkForUpdates().catch(() => this.reportError()); }
    catch { return this.reportError(); }
    return { state: 'checking', currentVersion: app.getVersion() };
  }

  downloadUpdate(): UpdateStatus {
    if (!app.isPackaged) {
      return { state: 'error', currentVersion: app.getVersion(), message: 'Auto-update can only be tested from a packaged app.' };
    }
    if (this.installation) return this.reportError();
    this.downloadedVersion = undefined;
    try { void autoUpdater.downloadUpdate().catch(() => this.reportError()); }
    catch { return this.reportError(); }
    return { state: 'downloading', currentVersion: app.getVersion(), version: this.lastAvailableVersion };
  }

  quitAndInstall(): Promise<void> {
    if (this.installation) return this.installation;
    const version = this.downloadedVersion;
    if (!app.isPackaged || !version) return Promise.reject(new Error('No downloaded update is ready to install.'));
    const operation = Promise.resolve().then(async () => {
      this.broadcast({ state: 'installing', currentVersion: app.getVersion(), version });
      try {
        const installer = this.installer;
        await verifyInstaller(installer);
        await this.withInstallation(() => {
          if (version !== this.downloadedVersion || this.installer !== installer) throw new Error('Update changed.');
          autoUpdater.quitAndInstall(false, true);
        });
      } catch {
        this.installation = undefined;
        this.reportError();
        throw new Error('Could not prepare or start the update installer.');
      }
    });
    this.installation = operation;
    return operation;
  }

  private reportError(): UpdateStatus {
    // Updater errors can contain the full feed response or local file paths.
    const status: UpdateStatus = { state: 'error', currentVersion: app.getVersion(),
      message: 'Update failed. Check the connection and update source, then try again.' };
    this.broadcast(status);
    return status;
  }

  private broadcast(status: UpdateStatus): void {
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        if (!window.webContents.isDestroyed()) window.webContents.send('app:update-status', status);
      } catch { /* A closing window must not break updater events or other windows. */ }
    }
  }
}

function downloadStatus(progress: ProgressInfo, version?: string): UpdateStatus {
  const nonnegative = (value: number): number | undefined => Number.isFinite(value) && value >= 0 ? value : undefined;
  return {
    state: 'downloading',
    currentVersion: app.getVersion(),
    version,
    percent: nonnegative(progress.percent) === undefined ? undefined : Math.min(100, progress.percent),
    transferred: nonnegative(progress.transferred),
    total: nonnegative(progress.total),
  };
}
