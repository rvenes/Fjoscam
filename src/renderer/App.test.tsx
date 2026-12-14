import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FjoscamApi } from '../preload/preload';
import type { AppState, CameraDiscoveryReport, CameraProfile, IrLightsInfo, UpdateStatus, WhiteLedState, ZoomFocusState } from '../shared/types';

vi.mock('react-dom/client', () => ({ createRoot: () => ({ render: vi.fn() }) }));
import App from './App';
import { normalizeCapabilities } from '../main/reolinkCapabilities';

const cameras = ['A', 'B'].map((id) => ({ id, name: `Camera ${id}`, kind: 'reolink' as const,
  host: '192.0.2.1', protocol: 'http' as const, httpPort: 80, rtspPort: 554, username: 'test',
  channel: 0, streamChannel: 0, lowLatency: false }));
let sendPtz: ReturnType<typeof vi.fn>;
beforeEach(() => {
  sendPtz = vi.fn(async () => undefined);
  let state: AppState = { cameras, activeCameraId: 'A' };
  const api = {
    getState: async () => state, getVersion: async () => 'test',
    getFullscreen: async () => false, setFullscreen: vi.fn(async () => undefined), onFullscreenChanged: () => () => {},
    onOpenPanel: () => () => {}, onCameraEditMode: () => () => {}, onUpdateStatus: () => () => {}, onOpenAbout: () => () => {},
    onPowerState: () => () => {},
    getProfile: async () => profile, getIrLights: async () => undefined, getWhiteLed: async () => undefined, getStreamInfo: async () => ({}),
    getZoomFocus: async () => ({}), getPresets: async () => [], getMjpegUrl: async () => 'http://127.0.0.1:1234/mjpeg/test',
    getWebRtcStream: async () => ({ pageUrl: 'http://127.0.0.1/stream.html' }), setStreamAudio: async () => undefined,
    releaseMjpeg: vi.fn(async () => undefined), releaseStream: vi.fn(async () => undefined),
    getPlaybackHealth: async () => ({ source: 'player', ready: true, frames: 0, frameAgeMs: null, ended: false, mediaError: false }),
    setActiveCamera: async (id: string) => { state = { ...state, activeCameraId: id }; return state; },
    sendPtz, cancelFocusRepeat: vi.fn(async () => undefined),
  } as unknown as FjoscamApi;
  Object.defineProperty(window, 'fjoscam', { configurable: true, value: api });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const profile: CameraProfile = { device: { model: 'Synthetic camera', firmware: 'new-firmware' }, channels: [],
  capabilities: { ptz: true, presets: true, zoomFocus: true, irLights: true, whiteLed: true, siren: false, motion: false, ai: false } };

describe('camera view ownership', () => {
  it('keeps MJPEG when leaving RTSP and releases it explicitly on Disconnect', async () => {
    const url = 'http://127.0.0.1:1234/mjpeg/view-A';
    window.fjoscam.getMjpegUrl = vi.fn(async () => url);
    vi.spyOn(window.fjoscam, 'getWebRtcStream').mockRejectedValue(new Error('Unavailable'));
    const view = render(<App />);
    fireEvent.click(await view.findByText('Use MJPEG fallback'));
    expect((await view.findByAltText('Camera A live view')).getAttribute('src')).toContain(url);
    expect(window.fjoscam.releaseStream).toHaveBeenCalledWith('A');
    expect(window.fjoscam.releaseMjpeg).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole('button', { name: 'Disconnect' }));
    expect(window.fjoscam.releaseMjpeg).toHaveBeenCalledWith(url);
    view.unmount();
    expect(window.fjoscam.releaseMjpeg).toHaveBeenCalledOnce();
  });

  it('releases a late URL without retiring the newly opened Panasonic view', async () => {
    const late = deferred<string>();
    window.fjoscam.getMjpegUrl = vi.fn().mockReturnValueOnce(late.promise).mockResolvedValue('http://127.0.0.1:1234/mjpeg/new');
    vi.spyOn(window.fjoscam, 'getState').mockResolvedValue({ cameras: [{ ...cameras[0], kind: 'panasonic' }], activeCameraId: 'A' });
    const view = render(<App />);
    await waitFor(() => expect(window.fjoscam.getMjpegUrl).toHaveBeenCalledOnce());
    fireEvent.click(view.getByRole('button', { name: 'Reconnect' }));
    await view.findByAltText('Camera A live view');
    await act(async () => late.resolve('http://127.0.0.1:1234/mjpeg/old'));
    expect(window.fjoscam.releaseMjpeg).toHaveBeenCalledOnce();
    expect(window.fjoscam.releaseMjpeg).toHaveBeenCalledWith('http://127.0.0.1:1234/mjpeg/old');
    expect(view.getByAltText('Camera A live view').getAttribute('src')).toContain('/mjpeg/new');
    view.unmount();
    expect(window.fjoscam.releaseMjpeg).toHaveBeenLastCalledWith('http://127.0.0.1:1234/mjpeg/new');
  });

  it('preserves the alias and player and reuses the refreshed profile', async () => {
    window.fjoscam.saveCamera = vi.fn();
    const read = vi.spyOn(window.fjoscam, 'getProfile');
    window.fjoscam.testCamera = vi.fn(async () => ({ ok: true, message: 'Updated', cameraName: 'Device', profile }));
    const view = render(<App />);
    await view.findByTitle('Camera A WebRTC live view');
    fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
    await act(async () => fireEvent.click(view.getByTitle('Refresh presets')));
    expect(read).toHaveBeenCalledOnce();
    expect(window.fjoscam.saveCamera).not.toHaveBeenCalled();
    expect(window.fjoscam.releaseStream).not.toHaveBeenCalled();
    expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument();
  });
  it('runs autofocus once, locks manual focus and ignores a late result after a camera switch', async () => {
    const lens = { zoom: 5, focus: 119, focusRange: { min: 0, max: 230 }, zoomRange: { min: 0, max: 34 } };
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValue({ ...profile,
      capabilities: { ...profile.capabilities, focus: true, preciseFocus: true, autoFocus: true } });
    const read = vi.spyOn(window.fjoscam, 'getZoomFocus').mockResolvedValue(lens);
    const slow = deferred<ZoomFocusState>();
    sendPtz.mockReturnValueOnce(slow.promise);
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: /PTZ/ }));
    const button = await view.findByRole('button', { name: 'Autofocus' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(sendPtz).toHaveBeenCalledExactlyOnceWith('A', { kind: 'autoFocus' });
    expect(view.getByText('Focusing…')).toBeInTheDocument();
    expect(view.getByTitle('Focus far')).toBeDisabled();
    expect(view.getByRole('slider', { name: /Focus position/ })).toBeDisabled();
    read.mockResolvedValue({ ...lens, focus: 126 });
    fireEvent.click(view.getByRole('button', { name: /Camera B/ }));
    await waitFor(() => expect(view.getByRole('slider', { name: /Focus position/ })).toHaveValue('126'));
    await act(async () => slow.resolve({ ...lens, focus: 110 }));
    expect(view.getByRole('slider', { name: /Focus position/ })).toHaveValue('126');
    expect(view.getByTitle('Autofocus')).toBeEnabled();
    sendPtz.mockRejectedValueOnce(new Error('Focus did not settle.'));
    fireEvent.click(view.getByTitle('Autofocus'));
    expect(await view.findByText('Focus did not settle.')).toBeInTheDocument();
    expect(view.getByTitle('Focus near')).toBeEnabled();
  });
  it('sends one focus step on a short tap, waits for lens feedback on hold and cancels the slider on switch', async () => {
    const focusRange = { min: 0, max: 230 };
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValue({ ...profile, capabilities: { ...profile.capabilities, focus: true, preciseFocus: true } });
    vi.spyOn(window.fjoscam, 'getZoomFocus').mockResolvedValue({ zoom: 5, focus: 109, focusRange });
    const slow = deferred<ZoomFocusState>();
    sendPtz.mockReturnValueOnce(slow.promise).mockResolvedValue({ focus: 109, focusRange });
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: /PTZ/ }));
    const slider = await view.findByRole('slider', { name: /Focus position/ });
    const far = view.getByTitle('Focus far');
    expect(view.queryByTitle('Autofocus')).not.toBeInTheDocument();
    far.setPointerCapture = vi.fn();
    vi.useFakeTimers();
    fireEvent.pointerDown(far, { pointerId: 1, isPrimary: true, button: 0 });
    fireEvent.pointerUp(far, { pointerId: 1 });
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(sendPtz).toHaveBeenCalledExactlyOnceWith('A', { kind: 'focusPosition', position: 'far' });
    expect(window.fjoscam.cancelFocusRepeat).not.toHaveBeenCalled();
    await act(async () => slow.resolve({ focus: 110, focusRange }));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(slider).toHaveValue('110');
    expect(sendPtz).toHaveBeenCalledOnce();
    const near = view.getByTitle('Focus near');
    fireEvent.keyDown(near, { key: 'Enter' });
    await act(async () => vi.advanceTimersByTimeAsync(400));
    fireEvent.keyUp(near, { key: 'Enter' });
    expect(sendPtz).toHaveBeenCalledTimes(3);
    expect(sendPtz).toHaveBeenLastCalledWith('A', { kind: 'focusPosition', position: 'near', repeatId: expect.any(String) });
    fireEvent.change(slider, { target: { value: '120' } });
    fireEvent.change(slider, { target: { value: '121' } });
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(sendPtz).toHaveBeenCalledTimes(4);
    expect(sendPtz).toHaveBeenLastCalledWith('A', { kind: 'focusPosition', position: 121 });
    fireEvent.change(slider, { target: { value: '130' } });
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(sendPtz).toHaveBeenCalledTimes(4);
  });
  it.each(['pointerUp', 'pointerCancel', 'blur', 'unmount'] as const)('withdraws only the pending focus repeat on %s', async release => {
    const lens = { zoom: 5, focus: 109, focusRange: { min: 0, max: 230 } };
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValue({ ...profile, capabilities: { ...profile.capabilities, focus: true, preciseFocus: true } });
    vi.spyOn(window.fjoscam, 'getZoomFocus').mockResolvedValue(lens);
    const slow = deferred<ZoomFocusState>();
    sendPtz.mockResolvedValueOnce(lens).mockReturnValueOnce(slow.promise).mockResolvedValue(lens);
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: /PTZ/ }));
    const button = await view.findByTitle('Focus far');
    button.setPointerCapture = vi.fn();
    vi.useFakeTimers();
    fireEvent.pointerDown(button, { pointerId: 1, isPrimary: true, button: 0 });
    await act(async () => vi.advanceTimersByTimeAsync(450));
    expect(sendPtz).toHaveBeenCalledTimes(2);
    const { repeatId } = sendPtz.mock.calls[1][1];
    expect(repeatId).toEqual(expect.any(String));
    if (release === 'unmount') view.unmount();
    else if (release === 'blur') fireEvent.blur(window);
    else fireEvent[release](button, { pointerId: 1 });
    expect(window.fjoscam.cancelFocusRepeat).toHaveBeenCalledExactlyOnceWith('A', repeatId);
    await act(async () => slow.resolve(lens));
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(sendPtz).toHaveBeenCalledTimes(2);
    if (release !== 'unmount') expect(view.getByText(/Tap for one step/)).toBeInTheDocument();
  });
  it('stops pointer and keyboard focus on release or cancellation', async () => {
    const view = render(<App />);
    await view.findByTitle('Camera A WebRTC live view');
    fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
    const button = view.getByTitle('Focus near');
    button.setPointerCapture = vi.fn(); // jsdom does not register synthetic touch IDs.
    fireEvent.pointerDown(button, { pointerId: 1, isPrimary: true, button: 0 });
    fireEvent.pointerUp(button, { pointerId: 1 });
    fireEvent.pointerDown(button, { pointerId: 2, isPrimary: true, button: 0 });
    fireEvent.pointerCancel(button, { pointerId: 2 });
    fireEvent.keyDown(button, { code: 'Enter', key: 'Enter' });
    fireEvent.keyUp(button, { code: 'Enter', key: 'Enter' });
    expect(sendPtz.mock.calls.map(call => call[1].kind)).toEqual(['focus', 'stop', 'focus', 'stop', 'focus', 'stop']);
    expect(window.fjoscam.setFullscreen).not.toHaveBeenCalled();
  });
  it('opens settings without a network search', async () => {
    window.fjoscam.discoverCameras = vi.fn();
    const view = render(<App />);
    await view.findByTitle('Camera A WebRTC live view');
    fireEvent.click(view.getByTitle('Add camera'));
    fireEvent.click(view.getByText('Edit active'));
    expect(window.fjoscam.discoverCameras).not.toHaveBeenCalled();
  });
  it('reopens enabled playback after resume without moving the camera', async () => {
    let emit!: (power: 'suspend' | 'resume') => void;
    window.fjoscam.onPowerState = (callback) => { emit = callback; return () => {}; };
    const stream = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    const view = render(<App />); await view.findByTitle('Camera A WebRTC live view');
    act(() => emit('suspend'));
    await waitFor(() => expect(view.queryByTitle('Camera A WebRTC live view')).toBeNull());
    expect(window.fjoscam.releaseStream).toHaveBeenCalledWith('A');
    act(() => emit('resume'));
    await view.findByTitle('Camera A WebRTC live view');
    expect(stream).toHaveBeenCalledTimes(2);
    expect(sendPtz).not.toHaveBeenCalled();
  });
  it('keeps a manually disconnected stream disconnected after resume', async () => {
    let emit!: (power: 'suspend' | 'resume') => void;
    window.fjoscam.onPowerState = (callback) => { emit = callback; return () => {}; };
    const stream = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    const view = render(<App />); await view.findByTitle('Camera A WebRTC live view');
    fireEvent.click(view.getByRole('button', { name: 'Disconnect' }));
    act(() => emit('suspend')); act(() => emit('resume'));
    expect(view.queryByTitle('Camera A WebRTC live view')).toBeNull();
    expect(stream).toHaveBeenCalledTimes(1);
    expect(sendPtz).not.toHaveBeenCalled();
  });
  it('keeps certificate guidance when video succeeds and opens the affected camera without trusting it', async () => {
    const secureCamera = { ...cameras[0], protocol: 'https' as const, httpPort: 443 };
    window.fjoscam.getState = async () => ({ cameras: [secureCamera, cameras[1]], activeCameraId: 'A' });
    const stream = deferred<{ pageUrl: string }>();
    window.fjoscam.getWebRtcStream = vi.fn(() => stream.promise as ReturnType<FjoscamApi['getWebRtcStream']>);
    window.fjoscam.getPresets = vi.fn().mockRejectedValue(new Error("Error invoking remote method 'camera:get-presets': Error: Camera HTTPS certificate was not trusted."));
    window.fjoscam.inspectCertificate = vi.fn();
    window.fjoscam.saveCamera = vi.fn();
    const view = render(<App />);
    await view.findByText('Camera controls need certificate approval.');
    await act(async () => stream.resolve({ pageUrl: 'http://127.0.0.1/stream.html' }));
    await view.findByTitle('Camera A WebRTC live view');
    expect(view.getByText('Camera controls need certificate approval.')).toBeInTheDocument();
    fireEvent.click(view.getByRole('button', { name: 'Review HTTPS certificate' }));
    expect(view.getByRole('dialog', { name: 'Edit camera' })).toBeInTheDocument();
    expect(view.getByLabelText('Name')).toHaveValue('Camera A');
    expect(view.getByRole('button', { name: 'Inspect HTTPS certificate' })).toHaveFocus();
    expect(window.fjoscam.inspectCertificate).not.toHaveBeenCalled();
    expect(window.fjoscam.saveCamera).not.toHaveBeenCalled();
  });
  it('does not carry a certificate failure to another camera', async () => {
    window.fjoscam.getPresets = vi.fn().mockRejectedValueOnce(new Error('Camera HTTPS certificate was not trusted.')).mockResolvedValue([]);
    const view = render(<App />);
    await view.findByText('Camera controls need certificate approval.');
    fireEvent.click(view.getByRole('button', { name: /Camera B/ }));
    await view.findByTitle('Camera B WebRTC live view');
    expect(view.queryByText('Camera controls need certificate approval.')).toBeNull();
  });
  it('saves the explicitly confirmed certificate and retries controls with saved credentials preserved', async () => {
    const secureCamera = { ...cameras[0], protocol: 'https' as const, httpPort: 443 };
    const certificate = { origin: 'https://192.0.2.1', fingerprint256: Array(32).fill('AB').join(':'), subject: 'Synthetic camera', issuer: 'Synthetic issuer', validFrom: '2026', validTo: '2027' };
    window.fjoscam.getState = async () => ({ cameras: [secureCamera], activeCameraId: 'A' });
    window.fjoscam.getPresets = vi.fn().mockRejectedValueOnce(new Error('Camera HTTPS certificate was not trusted.')).mockResolvedValue([]);
    window.fjoscam.inspectCertificate = vi.fn(async () => certificate);
    window.fjoscam.saveCamera = vi.fn(async (input) => ({ cameras: [{ ...secureCamera, httpsTrust: input.httpsTrust }], activeCameraId: 'A' }));
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: 'Review HTTPS certificate' }));
    fireEvent.click(view.getByRole('button', { name: 'Inspect HTTPS certificate' }));
    expect(await view.findByRole('button', { name: 'Use this certificate' })).toBeDisabled();
    expect(window.fjoscam.saveCamera).not.toHaveBeenCalled();
    fireEvent.click(view.getByLabelText('I have independently verified this fingerprint.'));
    fireEvent.click(view.getByRole('button', { name: 'Use this certificate' }));
    fireEvent.click(view.getByRole('button', { name: 'Save camera and retry' }));
    await waitFor(() => expect(view.queryByRole('dialog', { name: 'Edit camera' })).toBeNull());
    expect(window.fjoscam.saveCamera).toHaveBeenCalledWith(expect.objectContaining({ protocol: 'https', password: '', httpsTrust: { origin: certificate.origin, fingerprint256: certificate.fingerprint256 } }), 'A');
    expect(view.queryByText('Camera controls need certificate approval.')).toBeNull();
    await waitFor(() => expect(window.fjoscam.getPresets).toHaveBeenCalledTimes(2));
  });
  it('shows installation preparation and removes the install action while it runs', async () => {
    let emit!: (status: UpdateStatus) => void;
    window.fjoscam.onUpdateStatus = (callback) => { emit = callback; return () => {}; };
    const view = render(<App />); await view.findByTitle('Camera A WebRTC live view');
    act(() => emit({ state: 'installing', currentVersion: '1.0.7', version: '1.0.8' }));
    expect(view.getByText('Klargjer versjon 1.0.8 for installasjon. Avsluttar kameratilkoplingane...')).toBeInTheDocument();
    expect(view.queryByRole('button', { name: 'Installer og start på nytt' })).toBeNull();
  });
  it('keeps a newer available event when an earlier check IPC reply fails', async () => {
    let emit!: (status: UpdateStatus) => void;
    window.fjoscam.onUpdateStatus = (callback) => { emit = callback; return () => {}; };
    const response = deferred<UpdateStatus>();
    window.fjoscam.checkForUpdates = () => response.promise;
    const view = render(<App />); await view.findByTitle('Camera A WebRTC live view');
    act(() => emit({ state: 'not-available', currentVersion: '1.0.7' }));
    fireEvent.click(view.getByRole('button', { name: 'Sjekk igjen' }));
    act(() => emit({ state: 'available', currentVersion: '1.0.7', version: '1.0.8' }));
    await act(async () => response.reject(new Error('synthetic old failure')));
    expect(view.getByRole('button', { name: 'Last ned' })).toBeInTheDocument();
    expect(view.queryByText('Could not check for updates. Try again.')).toBeNull();
  });
  it('keeps a downloaded event instead of overwriting it with a late downloading response', async () => {
    let emit!: (status: UpdateStatus) => void;
    window.fjoscam.onUpdateStatus = (callback) => { emit = callback; return () => {}; };
    const response = deferred<UpdateStatus>();
    window.fjoscam.downloadUpdate = () => response.promise;
    const view = render(<App />);
    await view.findByTitle('Camera A WebRTC live view');
    act(() => emit({ state: 'available', currentVersion: '1.0.7', version: '1.0.8' }));
    fireEvent.click(view.getByRole('button', { name: 'Last ned' }));
    act(() => emit({ state: 'downloaded', currentVersion: '1.0.7', version: '1.0.8' }));
    await act(async () => response.resolve({ state: 'downloading', currentVersion: '1.0.7', version: '1.0.8' }));
    expect(view.getByRole('button', { name: 'Installer og start på nytt' })).toBeInTheDocument();
  });
  it('shows a fixed error if update download IPC rejects', async () => {
    let emit!: (status: UpdateStatus) => void;
    window.fjoscam.onUpdateStatus = (callback) => { emit = callback; return () => {}; };
    window.fjoscam.downloadUpdate = vi.fn().mockRejectedValue(new Error('synthetic-private-error'));
    const view = render(<App />); await view.findByTitle('Camera A WebRTC live view');
    act(() => emit({ state: 'available', currentVersion: '1.0.7', version: '1.0.8' }));
    fireEvent.click(view.getByRole('button', { name: 'Last ned' }));
    expect(await view.findByText('Could not download the update. Try again.')).toBeInTheDocument();
    expect(view.queryByText(/synthetic-private-error/)).toBeNull();
  });
  it('shows a retryable error if starting the installer rejects', async () => {
    let emit!: (status: UpdateStatus) => void;
    window.fjoscam.onUpdateStatus = (callback) => { emit = callback; return () => {}; };
    window.fjoscam.quitAndInstallUpdate = vi.fn().mockRejectedValue(new Error('synthetic-installer-error'));
    const view = render(<App />); await view.findByTitle('Camera A WebRTC live view');
    act(() => emit({ state: 'downloaded', currentVersion: '1.0.7', version: '1.0.8' }));
    fireEvent.click(view.getByRole('button', { name: 'Installer og start på nytt' }));
    expect(await view.findByText('Could not start the update installer. Try again.')).toBeInTheDocument();
  });
  it('keeps a recovery warning visible while camera status updates', async () => {
    window.fjoscam.getState = async () => ({ cameras, activeCameraId: 'A', configurationNotice: 'recovered-from-backup' });
    window.fjoscam.setActiveCamera = async (id) => ({ cameras, activeCameraId: id, configurationNotice: 'recovered-from-backup' });
    const view = render(<App />);
    expect(await view.findByRole('alert')).toHaveTextContent('Camera settings recovered from backup.');
    fireEvent.click(view.getByRole('button', { name: /Camera B/ }));
    await waitFor(() => expect(view.getByTitle('Camera B WebRTC live view')).toBeInTheDocument());
    expect(view.getByRole('alert')).toHaveTextContent('Recent changes may be missing.');
  });
  it('does not warn about backup recovery for an ordinary start', async () => {
    const view = render(<App />);
    await waitFor(() => expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument());
    expect(view.queryByText('Camera settings recovered from backup.')).toBeNull();
  });
  it('lets a failed discovery retry without claiming that no eligible network exists', async () => {
    window.fjoscam.discoverCameras = vi.fn().mockRejectedValueOnce(new Error('Synthetic search failure')).mockResolvedValue({ cameras: [], networks: [] });
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: 'Add camera' }));
    fireEvent.click(view.getByRole('button', { name: 'Search network' }));
    await view.findByText('Synthetic search failure');
    expect(view.queryByText('Search coverage and limits')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Search again' }));
    await view.findByText('No cameras found. You can still add one manually.');
    expect(view.getByText('Search coverage and limits')).toBeInTheDocument();
    expect(window.fjoscam.discoverCameras).toHaveBeenCalledTimes(2);
  });
  it('reports limited discovery coverage and clears typed credentials when selecting a new candidate', async () => {
    window.fjoscam.discoverCameras = vi.fn(async (): Promise<CameraDiscoveryReport> => ({
      cameras: [{ id: 'scan-10.1.1.2', host: '10.1.1.2', name: 'Candidate device', xaddrs: [], scopes: [], ports: { rtsp: 554 }, source: 'subnet-scan' }],
      networks: [{ name: 'Ethernet', address: '10.1.1.1', subnet: '10.1.0.0/16', scanSubnet: '10.1.1.0/24', hostCount: 253, limitation: 'large-subnet' }],
    }));
    const view = render(<App />);
    await view.findByRole('button', { name: 'Add camera' });
    fireEvent.click(view.getByRole('button', { name: 'Add camera' }));
    fireEvent.click(view.getByRole('button', { name: 'Search network' }));
    const candidate = await view.findByRole('button', { name: /Candidate device/ });
    expect(view.getByText(/only the local \/24 was checked/)).toBeInTheDocument();
    const password = view.getByLabelText(/Password/);
    fireEvent.change(password, { target: { value: 'synthetic-other-camera-password' } });
    fireEvent.click(candidate);
    expect(password).toHaveValue('');
    expect(view.getByLabelText('IP / host')).toHaveValue('10.1.1.2');
  });
  it('ignores a discovery response owned by a closed settings dialog', async () => {
    window.fjoscam.cancelDiscovery = vi.fn(async () => {});
    const old = deferred<CameraDiscoveryReport>();
    window.fjoscam.discoverCameras = vi.fn().mockImplementationOnce(() => old.promise).mockResolvedValue({ cameras: [], networks: [] });
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: 'Add camera' }));
    fireEvent.click(view.getByRole('button', { name: 'Search network' }));
    fireEvent.click(view.getByRole('button', { name: 'Close camera settings' }));
    fireEvent.click(view.getByRole('button', { name: 'Add camera' }));
    fireEvent.click(view.getByRole('button', { name: 'Search network' }));
    await view.findByText('No cameras found. You can still add one manually.');
    expect(window.fjoscam.cancelDiscovery).toHaveBeenCalledOnce();
    await act(async () => old.resolve({ cameras: [{ id: 'old', host: '10.0.0.2', name: 'Old candidate', xaddrs: [], scopes: [], ports: {}, source: 'subnet-scan' }], networks: [] }));
    expect(view.queryByRole('button', { name: /Old candidate/ })).toBeNull();
    expect(view.getByRole('button', { name: 'Search again' })).toBeEnabled();
  });
  it('stops a held move and blocks camera/fullscreen shortcuts while settings own focus', async () => {
    window.fjoscam.discoverCameras = vi.fn(async () => ({ cameras: [], networks: [] }));
    const switchCamera = vi.spyOn(window.fjoscam, 'setActiveCamera');
    const view = render(<App />);
    await waitFor(() => expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument());
    fireEvent.keyDown(window, { code: 'ArrowLeft' });
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', { kind: 'move', direction: 'Left', speed: 30 }));
    const opener = view.getByRole('button', { name: 'Add camera' }); opener.focus(); fireEvent.click(opener);
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', { kind: 'stop' }));
    const dialog = view.getByRole('dialog', { name: 'Add camera' });
    const count = sendPtz.mock.calls.length;
    for (const code of ['ArrowRight', 'KeyW', 'Digit1', 'NumpadMultiply', 'PageUp', 'Enter', 'F11']) fireEvent.keyDown(window, { code });
    expect(sendPtz).toHaveBeenCalledTimes(count); expect(switchCamera).not.toHaveBeenCalled();
    expect(window.fjoscam.setFullscreen).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' });
    expect(view.queryByRole('dialog', { name: 'Add camera' })).toBeNull(); expect(opener).toHaveFocus();
    fireEvent.keyDown(window, { code: 'ArrowRight' });
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', { kind: 'move', direction: 'Right', speed: 30 }));
  });
  it('follows native fullscreen events and preserves keyboard requests without optimistic state', async () => {
    let emit!: (enabled: boolean) => void;
    window.fjoscam.onFullscreenChanged = (callback) => { emit = callback; return () => {}; };
    const view = render(<App />);
    await waitFor(() => expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument());
    fireEvent.keyDown(window, { code: 'Enter' });
    expect(window.fjoscam.setFullscreen).toHaveBeenLastCalledWith(true);
    expect(view.container.querySelector('main')).not.toHaveClass('viewer-fullscreen');
    act(() => emit(true)); expect(view.container.querySelector('main')).toHaveClass('viewer-fullscreen');
    fireEvent.keyDown(window, { code: 'Escape' });
    expect(window.fjoscam.setFullscreen).toHaveBeenLastCalledWith(false);
    act(() => emit(false)); expect(view.container.querySelector('main')).not.toHaveClass('viewer-fullscreen');
    vi.mocked(window.fjoscam.setFullscreen).mockRejectedValueOnce(new Error('synthetic-failure'));
    fireEvent.keyDown(window, { code: 'F11' });
    await waitFor(() => expect(view.getByText('Could not change fullscreen mode. Try the View menu.')).toBeInTheDocument());
    expect(view.container.querySelector('main')).not.toHaveClass('viewer-fullscreen');
  });
  it('releases before camera switch/disconnect and ignores a late old stream without releasing the new owner', async () => {
    const old = deferred<Awaited<ReturnType<FjoscamApi['getWebRtcStream']>>>();
    const events: string[] = [];
    window.fjoscam.releaseStream = vi.fn(async (id) => { events.push(`release:${id}`); });
    vi.spyOn(window.fjoscam, 'getWebRtcStream').mockImplementation(async (id) => {
      events.push(`open:${id}`);
      if (events.length === 1) return old.promise;
      return { mode: 'webrtc', streamName: id, pageUrl: `http://127.0.0.1/stream.html?src=${id}`, scriptUrl: '', wsUrl: '' };
    });
    const view = render(<App />);
    await waitFor(() => expect(events).toEqual(['open:A']));
    fireEvent.click(view.getByRole('button', { name: /Camera B/ }));
    await waitFor(() => expect(events).toEqual(['open:A', 'release:A', 'open:B']));
    fireEvent.click(view.getByRole('button', { name: /Camera A/ }));
    await waitFor(() => expect(events).toEqual(['open:A', 'release:A', 'open:B', 'release:B', 'open:A']));
    await act(async () => old.resolve({ mode: 'webrtc', streamName: 'old', pageUrl: 'http://127.0.0.1/stream.html?src=old', scriptUrl: '', wsUrl: '' }));
    expect(events).toHaveLength(5);
    expect(view.getByTitle('Camera A WebRTC live view').getAttribute('src')).toContain('src=A');
    fireEvent.click(view.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(events.at(-1)).toBe('release:A'));
    view.unmount(); expect(events).toHaveLength(6);
  });
  it('reloads only the player after bridge recovery, preserving stream quality and retry budget', async () => {
    vi.useFakeTimers();
    const playback = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    vi.spyOn(window.fjoscam, 'getPlaybackHealth').mockResolvedValue({ source: 'player', ready: false, frames: 0,
      frameAgeMs: null, ended: false, mediaError: false, bridge: { state: 'recovering', generation: 1, attempts: 1 } });
    const view = render(<App />);
    await act(async () => vi.advanceTimersByTimeAsync(50));
    expect(view.getByRole('status', { name: 'Playback status' })).toHaveTextContent('Restoring local video service');
    const initial = view.getByTitle('Camera A WebRTC live view'); const source = initial.getAttribute('src');
    vi.mocked(window.fjoscam.getPlaybackHealth).mockResolvedValue({ source: 'player', ready: false, frames: 0,
      frameAgeMs: null, ended: false, mediaError: false, bridge: { state: 'running', generation: 2, attempts: 1 } });
    await act(async () => vi.advanceTimersByTimeAsync(1100));
    const reloaded = view.getByTitle('Camera A WebRTC live view');
    expect(reloaded).not.toBe(initial); expect(reloaded.getAttribute('src')).not.toBe(source);
    expect(reloaded.getAttribute('src')).toContain('q=high'); expect(playback).toHaveBeenCalledOnce();
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(view.getByTitle('Camera A WebRTC live view')).toBe(reloaded);
  });
  it('rejects an old profile after A -> B -> A, without launching its light reads', async () => {
    const old = deferred<CameraProfile>();
    const profiles = vi.spyOn(window.fjoscam, 'getProfile').mockImplementationOnce(() => old.promise).mockResolvedValue(profile);
    window.fjoscam.getIrLights = vi.fn(async (): Promise<IrLightsInfo> => ({ mode: 'auto', options: ['auto', 'off'] }));
    const lights = vi.spyOn(window.fjoscam, 'getWhiteLed');
    const view = render(<App />);
    await waitFor(() => expect(profiles).toHaveBeenCalledTimes(1));
    fireEvent.click(view.getByRole('button', { name: /Camera B/ }));
    await waitFor(() => expect(profiles).toHaveBeenCalledTimes(2));
    await view.findByRole('button', { name: /Controls/ });
    fireEvent.click(view.getByRole('button', { name: /Camera A/ }));
    await waitFor(() => expect(profiles).toHaveBeenCalledTimes(3));
    fireEvent.click(await view.findByRole('button', { name: /Controls/ }));
    await act(async () => old.resolve({ ...profile, device: { firmware: 'obsolete-firmware' } }));
    expect(view.queryByText('FW obsolete-firmware')).toBeNull();
    expect(view.getByText('FW new-firmware')).toBeInTheDocument();
    expect(lights).toHaveBeenCalledTimes(2);
  });

  it('does not apply old IR or spotlight values to the next camera', async () => {
    const ir = deferred<IrLightsInfo>();
    const led = deferred<WhiteLedState>();
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValue(profile);
    window.fjoscam.getIrLights = vi.fn().mockImplementationOnce(() => ir.promise).mockResolvedValue({ mode: 'off', options: ['auto', 'off'] });
    vi.spyOn(window.fjoscam, 'getWhiteLed').mockImplementationOnce(() => led.promise).mockResolvedValue({ enabled: false, mode: 0, supportsModes: true, modes: [0, 1, 3] });
    const view = render(<App />);
    await waitFor(() => expect(window.fjoscam.getIrLights).toHaveBeenCalledTimes(1));
    fireEvent.click(view.getByRole('button', { name: /Camera B/ }));
    await waitFor(() => expect(window.fjoscam.getIrLights).toHaveBeenCalledTimes(2));
    fireEvent.click(view.getByRole('button', { name: /Controls/ }));
    await act(async () => { ir.resolve({ mode: 'auto', options: ['auto', 'off'] }); led.resolve({ enabled: true, mode: 1, supportsModes: true, modes: [0, 1, 3] }); });
    expect(view.getByLabelText('IR')).toHaveValue('off');
    expect(view.getByRole('button', { name: 'Off' })).toHaveClass('selected');
  });

  it.each(['switch', 'disconnect'] as const)('ignores an obsolete stream failure after %s', async (action) => {
    const old = deferred<Awaited<ReturnType<FjoscamApi['getWebRtcStream']>>>();
    const playback = vi.spyOn(window.fjoscam, 'getWebRtcStream').mockImplementationOnce(() => old.promise);
    const view = render(<App />);
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(1));
    fireEvent.click(view.getByRole('button', { name: action === 'switch' ? /Camera B/ : 'Disconnect' }));
    if (action === 'switch') await waitFor(() => expect(playback).toHaveBeenCalledTimes(2));
    await act(async () => old.reject(new Error('obsolete stream failure')));
    expect(view.queryByText('obsolete stream failure')).toBeNull();
    if (action === 'disconnect') expect(view.queryByTitle('Camera A WebRTC live view')).toBeNull();
  });

  it('handles a rejected profile request without taking down playback', async () => {
    const request = deferred<CameraProfile>();
    vi.spyOn(window.fjoscam, 'getProfile').mockImplementation(() => request.promise);
    const view = render(<App />);
    await waitFor(() => expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument());
    await act(async () => request.reject(new Error('profile unavailable')));
    expect(view.getByText('profile unavailable')).toBeInTheDocument();
    expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument();
  });

  it('serializes rapid quality changes and starts only the final stream once', async () => {
    const low = deferred<AppState>();
    window.fjoscam.setStreamQuality = vi.fn().mockImplementationOnce(() => low.promise)
      .mockResolvedValue({ cameras, activeCameraId: 'A' });
    const playback = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    const view = render(<App />);
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(1));
    vi.useFakeTimers();
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Low' }));
      fireEvent.click(view.getByRole('button', { name: 'High' }));
    });
    expect(window.fjoscam.setStreamQuality).toHaveBeenCalledTimes(1);
    await act(async () => low.resolve({ cameras: cameras.map((camera) => ({ ...camera, lowLatency: true })), activeCameraId: 'A' }));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(window.fjoscam.setStreamQuality).toHaveBeenCalledTimes(2);
    expect(view.getByRole('button', { name: 'High' })).toHaveClass('selected');
    expect(playback).toHaveBeenCalledTimes(2);
    expect(view.getByTitle('Camera A WebRTC live view').getAttribute('src')).toContain('q=high');
    fireEvent.click(view.getByRole('button', { name: 'Disconnect' }));
    expect(view.getByRole('status', { name: 'Playback status' })).toHaveTextContent('Disconnected');
  });

  it('starts playback exactly once on reconnect', async () => {
    const playback = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    const view = render(<App />);
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(1));
    fireEvent.click(view.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(view.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(2));
  });

  it('starts the selected lens once and keeps automatic tele zoom on its camera', async () => {
    const state: AppState = { cameras: [{ ...cameras[0], name: 'TrackMix', lensMode: 'dual' }, cameras[1]], activeCameraId: 'A' };
    vi.spyOn(window.fjoscam, 'getState').mockResolvedValue(state);
    window.fjoscam.setStreamChannel = vi.fn(async () => ({ ...state, cameras: state.cameras.map((camera) => camera.id === 'A' ? { ...camera, streamChannel: 1 } : camera) }));
    window.fjoscam.setZoomPosition = vi.fn(async () => ({ zoom: 34 }));
    const playback = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    const view = render(<App />);
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(1));
    vi.useFakeTimers();
    await act(async () => fireEvent.click(view.getByRole('button', { name: 'Zoom' })));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(playback).toHaveBeenCalledTimes(2);
    expect(window.fjoscam.setZoomPosition).toHaveBeenCalledExactlyOnceWith('A', 'max');
    expect(view.getByTitle('TrackMix WebRTC live view').getAttribute('src')).toContain('lens=1');
  });

  it('recovers the previous view after a failed save and accepts later edits', async () => {
    const rejected = deferred<AppState>();
    window.fjoscam.setStreamQuality = vi.fn().mockImplementationOnce(() => rejected.promise)
      .mockResolvedValue({ cameras: cameras.map((camera) => ({ ...camera, lowLatency: true })), activeCameraId: 'A' });
    const playback = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    const view = render(<App />);
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(1));
    await act(async () => fireEvent.click(view.getByRole('button', { name: 'Low' })));
    await act(async () => rejected.reject(new Error('synthetic write failure')));
    expect(view.getByRole('button', { name: 'High' })).toHaveClass('selected');
    expect(view.getByText('synthetic write failure')).toBeInTheDocument();
    expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument();
    await act(async () => fireEvent.click(view.getByRole('button', { name: 'Low' })));
    expect(view.getByRole('button', { name: 'Low' })).toHaveClass('selected');
    expect(view.queryByText('synthetic write failure')).toBeNull();
    expect(playback).toHaveBeenCalledTimes(3);
  });

  it('discards a late test result and its automatic name save after a camera switch', async () => {
    const pending = deferred<Awaited<ReturnType<FjoscamApi['testCamera']>>>();
    window.fjoscam.testCamera = vi.fn(() => pending.promise);
    window.fjoscam.saveCamera = vi.fn();
    const view = render(<App />);
    await waitFor(() => expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument());
    fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
    fireEvent.click(view.getByTitle('Refresh presets'));
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    await act(async () => pending.resolve({ ok: true, message: 'obsolete test result', cameraName: 'Old name', presets: [{ id: 1, name: 'Old preset' }] }));
    expect(view.queryByText('obsolete test result')).toBeNull();
    expect(view.queryByText('Old preset')).toBeNull();
    expect(window.fjoscam.saveCamera).not.toHaveBeenCalled();
    expect(view.getByRole('heading', { name: 'Camera B' })).toBeInTheDocument();
  });

  it('keeps a new camera light state when an old light command completes', async () => {
    const pending = deferred<void>();
    window.fjoscam.setWhiteLed = vi.fn(() => pending.promise);
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValue(profile);
    window.fjoscam.getIrLights = vi.fn(async (): Promise<IrLightsInfo> => ({ mode: 'off', options: ['off'] }));
    vi.spyOn(window.fjoscam, 'getWhiteLed').mockResolvedValue({ enabled: false, mode: 0, supportsModes: true, modes: [0, 1, 3] });
    const view = render(<App />);
    await waitFor(() => expect(view.getByRole('button', { name: /Controls/ })).toBeInTheDocument());
    fireEvent.click(view.getByRole('button', { name: /Controls/ }));
    fireEvent.click(view.getByRole('button', { name: 'Auto' }));
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    await act(async () => pending.resolve());
    expect(view.getByRole('button', { name: 'Off' })).toHaveClass('selected');
    expect(view.queryByText('Spotlight auto (motion at night)')).toBeNull();
    expect(window.fjoscam.setWhiteLed).toHaveBeenCalledExactlyOnceWith('A', { mode: 1 });
  });

  it('drops old profile and debounced zoom after editing the same camera ID', async () => {
    const old = deferred<CameraProfile>();
    const profiles = vi.spyOn(window.fjoscam, 'getProfile').mockImplementationOnce(() => old.promise).mockResolvedValue(profile);
    window.fjoscam.getIrLights = vi.fn(async (): Promise<IrLightsInfo> => ({ mode: 'off', options: ['off'] }));
    window.fjoscam.setZoomPosition = vi.fn();
    window.fjoscam.discoverCameras = vi.fn(async () => ({ cameras: [], networks: [] }));
    window.fjoscam.saveCamera = vi.fn(async () => ({ cameras: [{ ...cameras[0], host: '192.0.2.99' }], activeCameraId: 'A' }));
    const view = render(<App />);
    await waitFor(() => expect(profiles).toHaveBeenCalledTimes(1));
    vi.useFakeTimers();
    fireEvent.keyDown(window, { code: 'NumpadMultiply' });
    fireEvent.click(view.getByTitle('Add camera'));
    fireEvent.click(view.getByText('Edit active'));
    fireEvent.change(view.getByLabelText('IP / host'), { target: { value: '192.0.2.99' } });
    await act(async () => fireEvent.click(view.getByText('Save camera')));
    await act(async () => old.resolve({ ...profile, device: { model: 'Obsolete camera' } }));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(profiles).toHaveBeenCalledTimes(2);
    expect(view.queryByText('Obsolete camera')).toBeNull();
    expect(window.fjoscam.setZoomPosition).not.toHaveBeenCalled();
  });

  it('ignores an in-flight zoom result after A -> B -> A', async () => {
    const old = deferred<ZoomFocusState>();
    window.fjoscam.setZoomPosition = vi.fn(() => old.promise);
    vi.spyOn(window.fjoscam, 'getZoomFocus').mockResolvedValue({ zoom: 4, zoomRange: { min: 0, max: 34 } });
    const view = render(<App />);
    await waitFor(() => expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument());
    fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
    vi.useFakeTimers();
    fireEvent.keyDown(window, { code: 'NumpadMultiply' });
    await act(async () => vi.advanceTimersByTimeAsync(210));
    expect(window.fjoscam.setZoomPosition).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera A/ })));
    await act(async () => old.resolve({ zoom: 30 }));
    expect(view.getByRole('slider', { name: /Optical zoom/ })).toHaveValue('4');
    expect(window.fjoscam.setZoomPosition).not.toHaveBeenCalledWith('B', expect.anything());
  });

  it('does not overlap zoom polls and cancels a queued command on unmount', async () => {
    vi.useFakeTimers();
    const pending = deferred<ZoomFocusState>();
    const zoom = vi.spyOn(window.fjoscam, 'getZoomFocus').mockImplementation(() => pending.promise);
    window.fjoscam.setZoomPosition = vi.fn();
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<App />); });
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(zoom).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { code: 'NumpadMultiply' });
    view.unmount();
    await act(async () => { pending.resolve({ zoom: 30 }); await vi.advanceTimersByTimeAsync(4000); });
    expect(window.fjoscam.setZoomPosition).not.toHaveBeenCalled();
    expect(zoom).toHaveBeenCalledTimes(1);
  });
});

describe('truthful playback status', () => {
  it('starts High video while stream metadata is still pending and ignores it after switching camera', async () => {
    const metadata = deferred<Awaited<ReturnType<FjoscamApi['getStreamInfo']>>>();
    const info = vi.spyOn(window.fjoscam, 'getStreamInfo').mockReturnValueOnce(metadata.promise).mockResolvedValue({});
    const playback = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    const view = render(<App />);
    await waitFor(() => expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument());
    expect(info).toHaveBeenCalledWith('A');
    expect(playback).toHaveBeenCalledTimes(1);
    expect(view.getByRole('button', { name: 'High' })).toHaveClass('selected');
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    await act(async () => metadata.resolve({ high: { quality: 'high', resolution: 'OBSOLETE', width: 1, height: 1, fps: 1, bitrateKbps: 1 } }));
    expect(view.queryByText(/OBSOLETE/)).toBeNull();
    expect(view.getByTitle('Camera B WebRTC live view')).toBeInTheDocument();
  });

  it('pauses polling on Disconnect and hidden documents, then resumes without applying hidden results', async () => {
    vi.useFakeTimers();
    const old = deferred<ZoomFocusState>();
    const zoom = vi.spyOn(window.fjoscam, 'getZoomFocus').mockReturnValueOnce(old.promise).mockResolvedValue({ zoom: 4 });
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<App />); });
    expect(zoom).toHaveBeenCalledTimes(1);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      await act(async () => { old.resolve({ zoom: 30 }); await vi.advanceTimersByTimeAsync(60000); });
      expect(zoom).toHaveBeenCalledTimes(1);
      hidden.mockReturnValue(false);
      await act(async () => document.dispatchEvent(new Event('visibilitychange')));
      expect(zoom).toHaveBeenCalledTimes(2);
      fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
      expect(view.getByRole('slider', { name: /Optical zoom/ })).toHaveValue('4');
      await act(async () => fireEvent.click(view.getByRole('button', { name: 'Disconnect' })));
      await act(async () => vi.advanceTimersByTimeAsync(60000));
      expect(zoom).toHaveBeenCalledTimes(2);
      await act(async () => fireEvent.click(view.getByRole('button', { name: 'Connect' })));
      expect(zoom).toHaveBeenCalledTimes(3);
    } finally { hidden.mockRestore(); }
  });

  it('backs off failed or empty zoom reads and restores normal polling after recovery', async () => {
    vi.useFakeTimers();
    const zoom = vi.spyOn(window.fjoscam, 'getZoomFocus').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({}).mockResolvedValue({ zoom: 7 });
    await act(async () => { render(<App />); });
    expect(zoom).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(5999));
    expect(zoom).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(zoom).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(11999));
    expect(zoom).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(zoom).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(zoom).toHaveBeenCalledTimes(4);
  });

  it('switches a lamp independently of mode and brightness, showing only confirmed state', async () => {
    const capabilities = normalizeCapabilities({ floodLight: { ver: 0, permit: 0 }, supportFLswitch: { ver: 1, permit: 6 },
      supportFLBrightness: { ver: 1, permit: 4 } }, 0);
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValue({ ...profile, capabilities });
    const off = { enabled: false, mode: 0, brightness: 85, supportsBrightness: true, modes: [] };
    const read = deferred<WhiteLedState>();
    vi.spyOn(window.fjoscam, 'getWhiteLed').mockResolvedValueOnce(off).mockImplementationOnce(() => read.promise).mockResolvedValue(off);
    window.fjoscam.setWhiteLed = vi.fn().mockResolvedValue(undefined);
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: /Controls/ }));
    const on = await view.findByRole('button', { name: 'Light on' });
    expect(view.getByRole('slider', { name: /Light/ })).toBeDisabled();
    expect(view.queryByRole('button', { name: 'Schedule' })).toBeNull();
    fireEvent.click(on);
    await waitFor(() => expect(window.fjoscam.getWhiteLed).toHaveBeenCalledTimes(2));
    expect(on).toHaveAttribute('aria-pressed', 'false');
    expect(window.fjoscam.setWhiteLed).toHaveBeenCalledExactlyOnceWith('A', { enabled: true });
    await act(async () => read.resolve({ ...off, enabled: true }));
    expect(on).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(view.getByRole('button', { name: 'Light off' }));
    await waitFor(() => expect(on).toHaveAttribute('aria-pressed', 'false'));
    expect(window.fjoscam.setWhiteLed).toHaveBeenLastCalledWith('A', { enabled: false });
  });

  it.each(['success', 'timeout'])('waits for delayed spotlight feedback after %s without repeating the write', async outcome => {
    vi.spyOn(window.fjoscam, 'getWhiteLed').mockResolvedValueOnce({ enabled: false })
      .mockResolvedValueOnce({ enabled: false, mode: 0 }).mockResolvedValue({ enabled: true, mode: 0 });
    window.fjoscam.setWhiteLed = outcome === 'timeout' ? vi.fn().mockRejectedValue(new Error('Timeout')) : vi.fn().mockResolvedValue(undefined);
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: /Controls/ }));
    const on = await view.findByRole('button', { name: 'Light on' });
    vi.useFakeTimers();
    await act(async () => fireEvent.click(on));
    expect(window.fjoscam.getWhiteLed).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(window.fjoscam.getWhiteLed).toHaveBeenCalledTimes(3);
    expect(window.fjoscam.setWhiteLed).toHaveBeenCalledOnce();
    expect(on).toHaveAttribute('aria-pressed', 'true');
    expect(view.getByText('Spotlight on')).toBeInTheDocument();
  });

  it('ignores late spotlight write readback after switching cameras', async () => {
    const late = deferred<WhiteLedState>();
    vi.spyOn(window.fjoscam, 'getWhiteLed').mockResolvedValueOnce({ enabled: false })
      .mockImplementationOnce(() => late.promise).mockResolvedValue({ enabled: false });
    window.fjoscam.setWhiteLed = vi.fn().mockResolvedValue(undefined);
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: /Controls/ }));
    fireEvent.click(await view.findByRole('button', { name: 'Light on' }));
    await waitFor(() => expect(window.fjoscam.getWhiteLed).toHaveBeenCalledTimes(2));
    fireEvent.click(view.getByRole('button', { name: /Camera B/ }));
    await waitFor(() => expect(window.fjoscam.getWhiteLed).toHaveBeenCalledTimes(3));
    await act(async () => late.resolve({ enabled: true }));
    expect(view.getByRole('button', { name: 'Light off' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('coalesces pending spotlight changes and cancels unsent edits when changing camera', async () => {
    vi.spyOn(window.fjoscam, 'getWhiteLed').mockResolvedValue({ enabled: false, mode: 0, brightness: 10, supportsModes: true, modes: [0, 1, 3], supportsBrightness: true });
    const first = deferred<void>();
    window.fjoscam.setWhiteLed = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
    const view = render(<App />);
    await waitFor(() => expect(window.fjoscam.getWhiteLed).toHaveBeenCalled());
    fireEvent.click(view.getByRole('button', { name: /Controls/ }));
    const brightness = view.getByRole('slider', { name: /Light/ });
    vi.useFakeTimers();
    await act(async () => fireEvent.click(view.getByRole('button', { name: 'Auto' })));
    fireEvent.change(brightness, { target: { value: '20' } });
    fireEvent.change(brightness, { target: { value: '80' } });
    fireEvent.click(view.getByRole('button', { name: 'Off' }));
    expect(window.fjoscam.setWhiteLed).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve());
    expect(window.fjoscam.setWhiteLed).toHaveBeenLastCalledWith('A', { brightness: 80, mode: 0 });
    expect(window.fjoscam.setWhiteLed).toHaveBeenCalledTimes(2);
    fireEvent.change(brightness, { target: { value: '90' } });
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(window.fjoscam.setWhiteLed).toHaveBeenCalledTimes(2);
  });

  it('does not report live on iframe load and keeps API success separate from video', async () => {
    window.fjoscam.testCamera = vi.fn(async () => ({ ok: true, scope: 'api' as const, message: 'Camera API connected' }));
    const view = render(<App />);
    await waitFor(() => expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument());
    fireEvent.load(view.getByTitle('Camera A WebRTC live view'));
    expect(view.getByRole('status', { name: 'Playback status' })).not.toHaveTextContent('Video playing');
    fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
    fireEvent.click(view.getByTitle('Refresh presets'));
    await waitFor(() => expect(view.getByText('Camera API connected')).toBeInTheDocument());
    expect(view.getByRole('status', { name: 'Playback status' })).toHaveTextContent('waiting for video');
  });

  it('reports frame stall and lets Reconnect start the same High stream once', async () => {
    const read = vi.spyOn(window.fjoscam, 'getPlaybackHealth').mockResolvedValue({ source: 'player', ready: true, frames: 10, frameAgeMs: 20, ended: false, mediaError: false });
    const playback = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    const view = render(<App />);
    await waitFor(() => expect(view.getByRole('status', { name: 'Playback status' })).toHaveTextContent('Video playing'));
    read.mockResolvedValue({ source: 'player', ready: true, frames: 10, frameAgeMs: 12000, ended: false, mediaError: false });
    // Re-enter the effect with a new generation rather than waiting for a real interval.
    fireEvent.click(view.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(view.getByRole('status', { name: 'Playback status' })).toHaveTextContent('No new video frame'));
    expect(view.getByRole('button', { name: 'High' })).toHaveClass('selected');
    expect(view.getByTitle('Camera A WebRTC live view').getAttribute('src')).toContain('q=high');
  });
});

describe('reported camera capabilities', () => {
  it('preserves TrackMix zoom on lens change, offers absolute steps and restores optical controls on the RLC', async () => {
    const tracking = { ...profile, device: { model: 'Reolink TrackMix WiFi' },
      capabilities: { ...profile.capabilities, hybridZoom: true, zoomRead: true, focus: false } };
    vi.spyOn(window.fjoscam, 'getProfile').mockImplementation(async id => id === 'A' ? tracking : profile);
    vi.spyOn(window.fjoscam, 'getZoomFocus').mockResolvedValue({ zoom: 1500, zoomRange: { min: 1000, max: 6000 } });
    window.fjoscam.setZoomPosition = vi.fn(async (_id, position) => ({ zoom: Number(position) }));
    window.fjoscam.setStreamChannel = vi.fn(async (_id, streamChannel) =>
      ({ activeCameraId: 'A', cameras: [{ ...cameras[0], streamChannel }, cameras[1]] }));
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: /PTZ/ }));
    await view.findByText(/Select Zoom above/);
    expect(view.queryByTitle('Focus far')).toBeNull();
    expect(window.fjoscam.getZoomFocus).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { code: 'NumpadMultiply' });
    fireEvent.click(view.getByRole('button', { name: 'Zoom' }));
    const slider = await view.findByRole('slider', { name: /Hybrid zoom/ });
    expect(slider).toHaveAttribute('aria-valuetext', '1.5×');
    expect(slider).toHaveAttribute('step', '100');
    vi.useFakeTimers();
    const settle = () => act(async () => vi.advanceTimersByTimeAsync(400));
    await settle();
    expect(window.fjoscam.setZoomPosition).not.toHaveBeenCalled();
    fireEvent.click(view.getByTitle('Zoom in (0.1×)'));
    await settle();
    expect(window.fjoscam.setZoomPosition).toHaveBeenLastCalledWith('A', 1600);
    fireEvent.keyDown(window, { code: 'NumpadDivide' });
    await settle();
    expect(window.fjoscam.setZoomPosition).toHaveBeenLastCalledWith('A', 1500);
    fireEvent.keyDown(slider, { key: '*' });
    await settle();
    expect(window.fjoscam.setZoomPosition).toHaveBeenLastCalledWith('A', 1600);
    fireEvent.keyDown(window, { key: '/' });
    await settle();
    expect(window.fjoscam.setZoomPosition).toHaveBeenLastCalledWith('A', 1500);
    fireEvent.keyDown(window, { key: '/', ctrlKey: true });
    await settle();
    expect(window.fjoscam.setZoomPosition).toHaveBeenCalledTimes(4);
    fireEvent.change(slider, { target: { value: '2500' } });
    await settle();
    expect(window.fjoscam.setZoomPosition).toHaveBeenLastCalledWith('A', 2500);
    expect(sendPtz).not.toHaveBeenCalled();
    fireEvent.click(view.getByTitle('Zoom out (0.1×)'));
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    await settle();
    expect(window.fjoscam.setZoomPosition).toHaveBeenCalledTimes(5);
    expect(view.getByTitle('Focus far')).toBeEnabled();
    expect(view.getByTitle('Zoom in (hold)')).toBeEnabled();
    expect(view.getByRole('slider', { name: /Optical zoom/ })).toBeEnabled();
  });
  it.each(['unsupported', 'read-only', 'unknown'] as const)('blocks commands and permits only reported status reads for %s capabilities', async (kind) => {
    const flag = kind === 'unsupported' ? { ver: 0, permit: 7 } : kind === 'read-only' ? { ver: 2, permit: 4 } : undefined;
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValue({ ...profile, capabilities: normalizeCapabilities({ ptzType: flag, ptzCtrl: flag, ptzPreset: flag, ledControl: flag, floodLight: flag, alarmAudio: flag }, 0) });
    const zoom = vi.spyOn(window.fjoscam, 'getZoomFocus');
    const presets = vi.spyOn(window.fjoscam, 'getPresets');
    const light = vi.spyOn(window.fjoscam, 'getWhiteLed');
    window.fjoscam.setZoomPosition = vi.fn();
    const view = render(<App />);
    await waitFor(() => expect(view.getByRole('button', { name: /Controls/ })).toBeInTheDocument());
    fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
    fireEvent.click(view.getByRole('button', { name: /Controls/ }));
    expect(view.getByTitle('Left')).toBeDisabled();
    expect(view.getByTitle('Zoom in (hold)')).toBeDisabled();
    expect(view.getByTitle('Focus far')).toBeDisabled();
    expect(view.getByTitle('Save current PTZ preset')).toBeDisabled();
    expect(view.queryByText('Play siren')).toBeNull();
    if (kind === 'read-only') expect(view.getByText(/read-only or no permission/)).toBeInTheDocument();
    if (kind === 'unknown') expect(view.getByText(/could not be confirmed/)).toBeInTheDocument();
    fireEvent.keyDown(window, { code: 'ArrowLeft' });
    fireEvent.keyDown(window, { code: 'NumpadMultiply' });
    fireEvent.keyDown(window, { code: 'Digit1' });
    expect(sendPtz).not.toHaveBeenCalled();
    expect(window.fjoscam.setZoomPosition).not.toHaveBeenCalled();
    expect(presets).not.toHaveBeenCalled();
    expect(zoom).toHaveBeenCalledTimes(kind === 'read-only' ? 1 : 0);
    expect(light).toHaveBeenCalledTimes(kind === 'read-only' ? 1 : 0);
  });

  it('does not carry polling permission across a switch to an unsupported camera', async () => {
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValueOnce(profile).mockResolvedValue({ ...profile, capabilities: normalizeCapabilities({ ptzType: { ver: 0, permit: 7 } }, 0) });
    const zoom = vi.spyOn(window.fjoscam, 'getZoomFocus');
    const view = render(<App />);
    await waitFor(() => expect(zoom).toHaveBeenCalledWith('A'));
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    expect(zoom).not.toHaveBeenCalledWith('B');
    fireEvent.keyDown(window, { code: 'ArrowLeft' });
    expect(sendPtz).not.toHaveBeenCalled();
  });

  it('recovers missing capability data with refresh while retaining the safety Stop', async () => {
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValueOnce(undefined).mockResolvedValue(profile);
    window.fjoscam.testCamera = vi.fn(async () => ({ ok: true, message: 'Connected' }));
    const view = render(<App />);
    await waitFor(() => expect(view.getByTitle('Camera A WebRTC live view')).toBeInTheDocument());
    fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
    expect(view.getByTitle('Left')).toBeDisabled();
    fireEvent.click(view.getByTitle('Stop'));
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', { kind: 'stop' }));
    fireEvent.click(view.getByTitle('Refresh presets'));
    await waitFor(() => expect(view.getByTitle('Left')).toBeEnabled());
    fireEvent.keyDown(window, { code: 'ArrowLeft' });
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', expect.objectContaining({ kind: 'move' })));
  });

  it('cancels a debounced zoom command when refreshed permissions remove zoom', async () => {
    const denied = { ...profile, capabilities: normalizeCapabilities({ ptzType: { ver: 2, permit: 4 }, ptzCtrl: { ver: 2, permit: 4 } }, 0) };
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValueOnce(profile).mockResolvedValue(denied);
    window.fjoscam.testCamera = vi.fn(async () => ({ ok: true, message: 'Connected' }));
    window.fjoscam.setZoomPosition = vi.fn();
    const view = render(<App />);
    await waitFor(() => expect(view.getByRole('button', { name: /Controls/ })).toBeInTheDocument());
    fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
    vi.useFakeTimers();
    fireEvent.keyDown(window, { code: 'NumpadMultiply' });
    await act(async () => fireEvent.click(view.getByTitle('Refresh presets')));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    expect(window.fjoscam.setZoomPosition).not.toHaveBeenCalled();
    expect(view.getByTitle('Zoom in (hold)')).toBeDisabled();
  });

  it('keeps Panasonic movement and presets but hides all generic-stream controls', async () => {
    const state: AppState = { cameras: [{ ...cameras[0], kind: 'panasonic' }, { ...cameras[1], kind: 'generic' }], activeCameraId: 'A' };
    vi.spyOn(window.fjoscam, 'getState').mockResolvedValue(state);
    vi.spyOn(window.fjoscam, 'setActiveCamera').mockResolvedValue({ ...state, activeCameraId: 'B' });
    const profiles = vi.spyOn(window.fjoscam, 'getProfile');
    const view = render(<App />);
    await waitFor(() => expect(view.getByRole('button', { name: 'Preset 1' })).toBeInTheDocument());
    fireEvent.click(view.getByRole('button', { name: /PTZ/ }));
    expect(view.getByTitle('Left')).toBeEnabled();
    expect(view.getByTitle('Save current PTZ preset')).toBeDisabled();
    fireEvent.keyDown(window, { code: 'Digit1' });
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', { kind: 'preset', presetId: 1 }));
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    expect(view.queryByRole('button', { name: /PTZ/ })).toBeNull();
    expect(view.queryByText('Preset 1')).toBeNull();
    expect(window.fjoscam.releaseMjpeg).toHaveBeenCalledWith('http://127.0.0.1:1234/mjpeg/test');
    expect(profiles).not.toHaveBeenCalled();
  });

  it('saves an explicit dual-lens override instead of inferring it from a name', async () => {
    window.fjoscam.discoverCameras = vi.fn(async () => ({ cameras: [], networks: [] }));
    window.fjoscam.saveCamera = vi.fn(async (input) => ({ cameras: [{ ...cameras[0], ...input }], activeCameraId: 'A' }));
    const view = render(<App />);
    await waitFor(() => expect(view.getByRole('button', { name: /Controls/ })).toBeInTheDocument());
    expect(view.queryByRole('button', { name: 'Wide' })).toBeNull();
    fireEvent.click(view.getByTitle('Add camera')); fireEvent.click(view.getByText('Edit active'));
    fireEvent.change(view.getByLabelText('Lens controls'), { target: { value: 'dual' } });
    fireEvent.click(view.getByText('Save camera'));
    await waitFor(() => expect(view.getByRole('button', { name: 'Wide' })).toBeInTheDocument());
    expect(window.fjoscam.saveCamera).toHaveBeenCalledWith(expect.objectContaining({ lensMode: 'dual' }), 'A');
  });
});

describe('autofocus after pan or tilt', () => {
  const label = 'Autofocus after pan or tilt';
  const lens = { zoom: 5, focus: 109, focusRange: { min: 0, max: 230 }, zoomRange: { min: 0, max: 34 } };
  const tick = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const scans = () => sendPtz.mock.calls.filter(([, cmd]) => cmd.kind === 'autoFocus');
  async function open() {
    sendPtz.mockImplementation(async (_id, cmd) => cmd.kind === 'move' ? 'moveConfirmed' : undefined);
    vi.spyOn(window.fjoscam, 'getProfile').mockResolvedValue({ ...profile,
      capabilities: { ...profile.capabilities, focus: true, preciseFocus: true, autoFocus: true } });
    vi.spyOn(window.fjoscam, 'getZoomFocus').mockResolvedValue(lens);
    const view = render(<App />);
    fireEvent.click(await view.findByRole('button', { name: /PTZ/ }));
    const toggle = await view.findByLabelText(label);
    await view.findByTitle('Autofocus');
    return { view, toggle };
  }
  afterEach(() => localStorage.clear());
  it('defaults to off, remembers each camera separately and hides on unsupported cameras', async () => {
    const { view, toggle } = await open();
    expect(toggle).not.toBeChecked();
    vi.useFakeTimers();
    fireEvent.keyDown(window, { code: 'ArrowRight' });
    fireEvent.keyUp(window, { code: 'ArrowRight' });
    await tick(1500);
    expect(scans()).toHaveLength(0);
    vi.useRealTimers();
    fireEvent.click(toggle);
    fireEvent.click(view.getByRole('button', { name: /Camera B/ }));
    expect(await view.findByLabelText(label)).not.toBeChecked();
    fireEvent.click(view.getByRole('button', { name: /Camera A/ }));
    expect(await view.findByLabelText(label)).toBeChecked();
    vi.mocked(window.fjoscam.getProfile).mockResolvedValue(profile);
    await act(async () => fireEvent.click(view.getByRole('button', { name: /Camera B/ })));
    expect(view.queryByLabelText(label)).toBeNull();
  });
  it('waits for confirmed Stop, then combines mouse pan and keyboard tilt into one scan', async () => {
    const { view, toggle } = await open();
    fireEvent.click(toggle);
    vi.useFakeTimers();
    const stop = deferred<void>();
    sendPtz.mockResolvedValueOnce('moveConfirmed').mockReturnValueOnce(stop.promise);
    const right = view.getByTitle('Right');
    fireEvent.mouseDown(right);
    fireEvent.mouseUp(right);
    fireEvent.mouseLeave(right);
    await tick(2000);
    expect(sendPtz.mock.calls.map(([, c]) => c.kind)).toEqual(['move', 'stop']);
    await act(async () => stop.resolve());
    await tick(700);
    fireEvent.keyDown(toggle, { code: 'ArrowUp' });
    await tick(1700);
    expect(scans()).toHaveLength(0);
    fireEvent.keyUp(toggle, { code: 'ArrowUp' });
    await tick(999);
    expect(scans()).toHaveLength(0);
    await tick(2000);
    expect(sendPtz.mock.calls.map(([, c]) => c.kind)).toEqual(['move', 'stop', 'move', 'stop', 'autoFocus']);
    expect(scans()[0][0]).toBe('A');
  });
  it.each(['off', 'switch', 'blur', 'manual', 'zoom', 'disconnect', 'skipped move', 'failed move', 'failed stop', 'stop'])(
    'drops a pending scan on %s', async reason => {
      const { view, toggle } = await open();
      fireEvent.click(toggle);
      vi.useFakeTimers();
      if (reason === 'failed move') sendPtz.mockRejectedValueOnce(new Error('Move failed'));
      if (reason === 'failed stop') sendPtz.mockResolvedValueOnce('moveConfirmed').mockRejectedValueOnce(new Error('Stop failed'));
      if (reason === 'skipped move') sendPtz.mockResolvedValueOnce(undefined);
      if (reason === 'manual') sendPtz.mockResolvedValueOnce('moveConfirmed').mockResolvedValueOnce(undefined).mockResolvedValueOnce(lens);
      fireEvent.keyDown(window, { code: 'KeyW' });
      fireEvent.keyUp(window, { code: 'KeyW' });
      await tick(100);
      if (reason === 'off') fireEvent.click(toggle);
      if (reason === 'switch') fireEvent.click(view.getByRole('button', { name: /Camera B/ }));
      if (reason === 'blur') fireEvent.blur(window);
      if (reason === 'manual') {
        fireEvent.keyDown(view.getByTitle('Focus near'), { key: 'Enter' });
        fireEvent.keyUp(view.getByTitle('Focus near'), { key: 'Enter' });
      }
      if (reason === 'zoom') fireEvent.keyDown(window, { code: 'NumpadMultiply' });
      if (reason === 'disconnect') fireEvent.click(view.getByRole('button', { name: 'Disconnect' }));
      if (reason === 'stop') fireEvent.click(view.getByTitle('Stop'));
      await tick(2500);
      expect(scans()).toHaveLength(0);
    });
});

describe('held PTZ controls', () => {
  it('stops the originating camera on blur and after a camera switch', async () => {
    const view = render(<App />);
    await waitFor(() => expect(view.getByRole('button', { name: /Controls/ })).toBeInTheDocument());
    fireEvent.keyDown(window, { code: 'ArrowLeft' });
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', expect.objectContaining({ kind: 'move' })));
    fireEvent.blur(window);
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', { kind: 'stop' }));
    sendPtz.mockClear();
    fireEvent.keyDown(window, { code: 'ArrowLeft' });
    fireEvent.keyDown(window, { code: 'PageDown' });
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', { kind: 'stop' }));
    fireEvent.keyUp(window, { code: 'ArrowLeft' });
    expect(sendPtz).not.toHaveBeenCalledWith('B', { kind: 'stop' });
  });

  it('releases held movement even when keyup is delivered to an input', async () => {
    const view = render(<App />);
    await waitFor(() => expect(view.getByRole('button', { name: /Controls/ })).toBeInTheDocument());
    fireEvent.keyDown(window, { code: 'ArrowLeft' });
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyUp(input, { code: 'ArrowLeft' });
    await waitFor(() => expect(sendPtz).toHaveBeenCalledWith('A', { kind: 'stop' }));
    input.remove();
  });
});

describe('saved generic stream settings', () => {
  it('keeps saved addresses out of the form and reloads playback after replacing one', async () => {
    const generic = { ...cameras[0], kind: 'generic' as const, hasStreamUrl: true };
    const state: AppState = { cameras: [generic], activeCameraId: generic.id };
    vi.spyOn(window.fjoscam, 'getState').mockResolvedValue(state);
    window.fjoscam.discoverCameras = vi.fn(async () => ({ cameras: [], networks: [] }));
    window.fjoscam.saveCamera = vi.fn(async () => state);
    const playback = vi.spyOn(window.fjoscam, 'getWebRtcStream');
    const view = render(<App />);
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(1));
    fireEvent.click(view.getByTitle('Add camera'));
    fireEvent.click(view.getByText('Edit active'));
    const field = view.getByPlaceholderText('Leave blank to keep saved URL') as HTMLInputElement;
    expect(field.value).toBe('');
    expect(field.type).toBe('password');
    fireEvent.click(view.getByText('Save camera'));
    await waitFor(() => expect(window.fjoscam.saveCamera).toHaveBeenCalledWith(expect.objectContaining({ streamUrl: '', password: '' }), 'A'));
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(2));
    fireEvent.click(view.getByTitle('Add camera'));
    fireEvent.click(view.getByText('Edit active'));
    const replacement = 'rtsps://user:synthetic-replacement@192.0.2.3/private-path';
    fireEvent.change(view.getByPlaceholderText('Leave blank to keep saved URL'), { target: { value: replacement } });
    fireEvent.click(view.getByText('Save camera'));
    await waitFor(() => expect(window.fjoscam.saveCamera).toHaveBeenLastCalledWith(expect.objectContaining({ streamUrl: replacement, host: '' }), 'A'));
    await waitFor(() => expect(playback).toHaveBeenCalledTimes(3));
  });

  it('clears an unsaved replacement when settings are cancelled', async () => {
    window.fjoscam.discoverCameras = vi.fn(async () => ({ cameras: [], networks: [] }));
    const view = render(<App />);
    await waitFor(() => expect(view.getAllByText('Camera A').length).toBeGreaterThan(0));
    fireEvent.click(view.getByTitle('Add camera'));
    fireEvent.change(view.getByLabelText('Camera type'), { target: { value: 'generic' } });
    fireEvent.change(view.getByPlaceholderText('rtsp:// or rtsps:// address'), { target: { value: 'rtsp://test:synthetic-unsaved@192.0.2.1/token' } });
    fireEvent.click(view.getByRole('button', { name: 'Close camera settings' }));
    fireEvent.click(view.getByTitle('Add camera'));
    fireEvent.change(view.getByLabelText('Camera type'), { target: { value: 'generic' } });
    expect((view.getByPlaceholderText('rtsp:// or rtsps:// address') as HTMLInputElement).value).toBe('');
    await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Close camera settings' })); });
  });
});

describe('HTTPS trust in camera settings', () => {
  const httpsTrust = { origin: 'https://192.0.2.1', fingerprint256: Array(32).fill('AB').join(':') };
  function setup() {
    const state: AppState = { cameras: [{ ...cameras[0], protocol: 'https', httpPort: 443, httpsTrust }], activeCameraId: 'A' };
    vi.spyOn(window.fjoscam, 'getState').mockResolvedValue(state);
    window.fjoscam.discoverCameras = vi.fn(async () => ({ cameras: [], networks: [] }));
    window.fjoscam.saveCamera = vi.fn(async () => state);
    return render(<App />);
  }

  it('clears the certificate exception when editing the camera address', async () => {
    const view = setup();
    await waitFor(() => expect(view.getAllByText('Camera A').length).toBeGreaterThan(0));
    fireEvent.click(view.getByTitle('Add camera'));
    fireEvent.click(view.getByText('Edit active'));
    expect(view.getByText(httpsTrust.fingerprint256)).toBeInTheDocument();
    fireEvent.change(view.getByLabelText('IP / host'), { target: { value: '192.0.2.2' } });
    expect(view.queryByText(httpsTrust.fingerprint256)).toBeNull();
    fireEvent.click(view.getByText('Save camera'));
    await waitFor(() => expect(window.fjoscam.saveCamera).toHaveBeenCalledWith(expect.objectContaining({ host: '192.0.2.2', httpsTrust: undefined }), 'A'));
  });

  it('does not restore a removed certificate exception after a slow name lookup', async () => {
    let release!: (name: string) => void;
    window.fjoscam.getDeviceName = vi.fn(() => new Promise<string>((resolve) => { release = resolve; }));
    const view = setup();
    await waitFor(() => expect(view.getAllByText('Camera A').length).toBeGreaterThan(0));
    fireEvent.click(view.getByTitle('Add camera'));
    fireEvent.click(view.getByText('Edit active'));
    fireEvent.click(view.getByText('Fetch'));
    fireEvent.click(view.getByText('Remove certificate exception'));
    release('Name from earlier settings');
    await waitFor(() => expect(view.getByText('Save camera')).toBeEnabled());
    expect(view.queryByText(httpsTrust.fingerprint256)).toBeNull();
    fireEvent.click(view.getByText('Save camera'));
    await waitFor(() => expect(window.fjoscam.saveCamera).toHaveBeenCalledWith(expect.objectContaining({ httpsTrust: undefined }), 'A'));
  });
});

describe('explicit ONVIF compatibility setting', () => {
  it('requires an opt-in even for an existing HTTPS camera and saves its port', async () => {
    const state: AppState = { cameras: [{ ...cameras[0], protocol: 'https', httpPort: 443 }], activeCameraId: 'A' };
    vi.spyOn(window.fjoscam, 'getState').mockResolvedValue(state);
    window.fjoscam.discoverCameras = vi.fn(async () => ({ cameras: [], networks: [] }));
    window.fjoscam.saveCamera = vi.fn(async () => state);
    const view = render(<App />);
    await waitFor(() => expect(view.getAllByText('Camera A').length).toBeGreaterThan(0));
    fireEvent.click(view.getByTitle('Add camera')); fireEvent.click(view.getByText('Edit active'));
    const toggle = view.getByRole('checkbox', { name: 'Allow unencrypted ONVIF PTZ fallback' });
    expect(toggle).not.toBeChecked();
    expect(view.queryByLabelText('ONVIF HTTP port')).toBeNull();
    fireEvent.click(toggle);
    fireEvent.change(view.getByLabelText('ONVIF HTTP port'), { target: { value: '8888' } });
    fireEvent.click(view.getByText('Save camera'));
    await waitFor(() => expect(window.fjoscam.saveCamera).toHaveBeenCalledWith(expect.objectContaining({ allowInsecureOnvif: true, onvifPort: 8888 }), 'A'));
  });

  it('clears HTTP fallback permission when changing the target host or camera type', async () => {
    const state: AppState = { cameras: [{ ...cameras[0], allowInsecureOnvif: true, onvifPort: 8000 }], activeCameraId: 'A' };
    vi.spyOn(window.fjoscam, 'getState').mockResolvedValue(state);
    window.fjoscam.discoverCameras = vi.fn(async () => ({ cameras: [], networks: [] }));
    const view = render(<App />);
    await waitFor(() => expect(view.getAllByText('Camera A').length).toBeGreaterThan(0));
    fireEvent.click(view.getByTitle('Add camera')); fireEvent.click(view.getByText('Edit active'));
    expect(view.getByRole('checkbox', { name: 'Allow unencrypted ONVIF PTZ fallback' })).toBeChecked();
    fireEvent.change(view.getByLabelText('IP / host'), { target: { value: '192.0.2.2' } });
    expect(view.getByRole('checkbox', { name: 'Allow unencrypted ONVIF PTZ fallback' })).not.toBeChecked();
    fireEvent.click(view.getByRole('checkbox', { name: 'Allow unencrypted ONVIF PTZ fallback' }));
    fireEvent.change(view.getByLabelText('Camera type'), { target: { value: 'generic' } });
    expect(view.queryByRole('checkbox', { name: 'Allow unencrypted ONVIF PTZ fallback' })).toBeNull();
    fireEvent.change(view.getByLabelText('Camera type'), { target: { value: 'reolink' } });
    expect(view.getByRole('checkbox', { name: 'Allow unencrypted ONVIF PTZ fallback' })).not.toBeChecked();
    await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Close camera settings' })); });
  });
});
