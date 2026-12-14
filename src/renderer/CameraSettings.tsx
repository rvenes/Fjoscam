import type { Dispatch, FormEvent, SetStateAction } from 'react';
import type { CameraConfig, CameraDiscoveryResult, CameraInput } from '../shared/types';
import { Modal } from './Modal';
import { CameraDiscovery } from './CameraDiscovery';
import { CameraTlsSettings } from './CameraTlsSettings';

type Props = {
  form: CameraInput; setForm: Dispatch<SetStateAction<CameraInput>>;
  editingId?: string; activeCamera: CameraConfig | null; hasStreamUrl?: boolean;
  existingCameraHosts: ReadonlySet<string>; useDiscoveredCamera: (camera: CameraDiscoveryResult) => void;
  busy: boolean; highlightCertificate: boolean; configurationError: string; message: string;
  closeSettings: () => void; editCamera: (camera: CameraConfig) => void;
  saveCamera: (event: FormEvent) => Promise<void>; fetchCameraName: () => Promise<void>;
  setCameraKind: (kind: CameraInput['kind']) => void;
};

export function CameraSettings({ form, setForm, editingId, activeCamera, hasStreamUrl, existingCameraHosts,
  useDiscoveredCamera, busy, highlightCertificate, configurationError, message, closeSettings,
  editCamera, saveCamera, fetchCameraName, setCameraKind }: Props) {
  return (
  <Modal title={editingId ? 'Edit camera' : 'Add camera'} onClose={closeSettings}>
    <form className="settings-modal" onMouseDown={(event) => event.stopPropagation()} onSubmit={(event) => void saveCamera(event)}>
      <div className="modal-heading">
        <h2>{editingId ? 'Edit camera' : 'Add camera'}</h2>
        <button type="button" className="icon-button" aria-label="Close camera settings" onClick={closeSettings}>
          ×
        </button>
      </div>
      {!editingId && (
        <CameraDiscovery existingHosts={existingCameraHosts} onSelect={useDiscoveredCamera} />
      )}
      <div className="form-grid">
        <label>Camera type<select value={form.kind} onChange={(event) => setCameraKind(event.target.value as CameraInput['kind'])}><option value="reolink">Reolink LAN camera</option><option value="panasonic">Panasonic legacy MJPEG</option><option value="generic">Generic RTSP/RTSPS stream</option></select></label>
        <label>Name<span className="input-action"><input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />{form.kind === 'reolink' && <button type="button" onClick={() => void fetchCameraName()} disabled={busy}>Fetch</button>}</span></label>
        {form.kind !== 'generic' && <>
        <label>IP / host<input value={form.host} onChange={(event) => setForm({ ...form, host: event.target.value, httpsTrust: undefined, allowInsecureOnvif: false })} /></label>
        <label>Protocol<select value={form.protocol} onChange={(event) => setForm({ ...form, protocol: event.target.value as 'http' | 'https', httpPort: [80, 443].includes(form.httpPort) ? (event.target.value === 'https' ? 443 : 80) : form.httpPort, httpsTrust: undefined })}><option>http</option><option>https</option></select></label>
        <label>HTTP port<input type="number" value={form.httpPort} onChange={(event) => setForm({ ...form, httpPort: Number(event.target.value), httpsTrust: undefined })} /></label>
        </>}
        {form.kind === 'generic' ? (
          <label className="wide-field">Stream URL
            <input type="password" autoComplete="new-password" spellCheck={false} value={form.streamUrl ?? ''}
              placeholder={editingId && hasStreamUrl ? 'Leave blank to keep saved URL' : 'rtsp:// or rtsps:// address'}
              onChange={(event) => setForm({ ...form, streamUrl: event.target.value, rtspsTrust: undefined, host: '' })} />
            <small>{editingId && hasStreamUrl
              ? 'A stream URL is saved. Leave this field blank to keep it, or enter a complete replacement.'
              : 'The complete address is stored encrypted for this OS account.'}</small>
          </label>
        ) : form.kind === 'reolink' ? (
          <>
            <label>RTSP port<input type="number" value={form.rtspPort} onChange={(event) => setForm({ ...form, rtspPort: Number(event.target.value) })} /></label>
            <label>Control channel<input type="number" min="0" value={form.channel} onChange={(event) => setForm({ ...form, channel: Number(event.target.value) })} /></label>
            <label>View channel<input type="number" min="0" value={form.streamChannel} onChange={(event) => setForm({ ...form, streamChannel: Number(event.target.value) })} /></label>
            <label>Lens controls<select value={form.lensMode ?? 'auto'} onChange={(event) => setForm({ ...form, lensMode: event.target.value as CameraInput['lensMode'] })}><option value="auto">Auto (reported model)</option><option value="single">Single / NVR channel</option><option value="dual">Dual lens (Wide 0 / Zoom 1)</option></select></label>
          </>
        ) : (
          <>
            <label className="wide-field">MJPEG path<input value={form.mjpegPath ?? ''} onChange={(event) => setForm({ ...form, mjpegPath: event.target.value })} /></label>
            <label className="wide-field">PTZ path<input value={form.ptzPath ?? ''} onChange={(event) => setForm({ ...form, ptzPath: event.target.value })} /></label>
          </>
        )}
        {form.kind !== 'generic' && (
          <>
            <label>Username<input value={form.username} onChange={(event) => setForm({ ...form, username: event.target.value })} /></label>
            <label>Password<input type="password" value={form.password} placeholder={editingId ? 'Enter to replace saved password' : ''} onChange={(event) => setForm({ ...form, password: event.target.value })} /></label>
          </>
        )}
      </div>
      {form.kind !== 'generic' && form.protocol === 'https' && <CameraTlsSettings highlighted={highlightCertificate} key={editingId ?? 'new'} target={form} trust={form.httpsTrust} onChange={(httpsTrust) => setForm((current) => ({ ...current, httpsTrust }))} />}
      {form.kind === 'generic' && <CameraTlsSettings highlighted={highlightCertificate} key={`stream-${editingId ?? 'new'}`} stream={{ url: form.streamUrl ?? '', cameraId: editingId }} trust={form.rtspsTrust} onChange={(rtspsTrust) => setForm((current) => ({ ...current, rtspsTrust }))} />}
      {form.kind === 'reolink' && <section className="camera-onvif" aria-label="ONVIF fallback">
        <label className="check-row">
          <input type="checkbox" checked={form.allowInsecureOnvif === true} onChange={(event) => setForm({ ...form, allowInsecureOnvif: event.target.checked })} />
          Allow unencrypted ONVIF PTZ fallback
        </label>
        <p>Enable only on a trusted local network if Reolink API movement fails. ONVIF sends authentication data and camera commands over HTTP, even when HTTPS is selected above. Certificate errors never trigger this fallback.</p>
        {form.allowInsecureOnvif === true && <label>ONVIF HTTP port<input type="number" min="1" max="65535" value={form.onvifPort ?? 8000} onChange={(event) => setForm({ ...form, onvifPort: Number(event.target.value) })} /></label>}
      </section>}
      {form.kind === 'reolink' && (
        <label className="check-row wide-field">
          <input type="checkbox" checked={form.lowLatency} onChange={(event) => setForm({ ...form, lowLatency: event.target.checked })} />
          Start this camera on Low/Fluent
        </label>
      )}
      {editingId && form.kind !== 'generic' && <small>Enter the password again if you change the account, address, camera type or transport.</small>}
      <div className="modal-actions">
        {activeCamera && <button type="button" onClick={() => editCamera(activeCamera)}>Edit active</button>}
        <button type="submit" disabled={busy}>{busy ? 'Saving...' : highlightCertificate ? 'Save camera and retry' : 'Save camera'}</button>
      </div>
      {(configurationError || message) && <p className="form-message">{configurationError || message}</p>}
    </form>
  </Modal>
  );
}
