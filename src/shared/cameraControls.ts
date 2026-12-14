import type { CameraConfig, CameraProfile, PtzCommand } from './types.js';

export function isReolinkCamera(camera: Pick<CameraConfig, 'kind'>): boolean {
  return camera.kind === undefined || camera.kind === 'reolink';
}

export function cameraControls(camera: CameraConfig | null, profile?: CameraProfile) {
  const panasonic = camera?.kind === 'panasonic';
  const reolink = !!camera && isReolinkCamera(camera);
  const capabilities = reolink ? profile?.capabilities : undefined;
  const hybridZoom = capabilities?.hybridZoom === true;
  const trackingView = !!camera && supportsSecondaryLens(camera, profile) && camera.streamChannel === 1;
  return {
    move: panasonic || capabilities?.ptz === true,
    hybridZoom,
    zoom: panasonic || (capabilities?.zoomFocus === true && (!hybridZoom || trackingView)),
    focus: panasonic || (!hybridZoom && (capabilities?.focus ?? capabilities?.zoomFocus) === true),
    preciseFocus: !hybridZoom && capabilities?.preciseFocus === true && capabilities.focus === true,
    autoFocus: !hybridZoom && capabilities?.autoFocus === true && capabilities.zoomFocus === true &&
      capabilities.preciseFocus === true && capabilities.focus === true,
    presets: panasonic || capabilities?.presets === true,
    presetWrite: reolink && (capabilities?.presetWrite ?? capabilities?.presets) === true,
    ir: capabilities?.irLights === true,
    light: capabilities?.whiteLed === true,
    lightBrightness: (capabilities?.lightBrightness ?? capabilities?.whiteLed) === true,
    lightMode: (capabilities?.lightMode ?? capabilities?.whiteLed) === true,
    siren: capabilities?.siren === true,
    fourDirections: capabilities?.fourDirections === true,
  };
}

export function allowsWhiteLed(patch: { enabled?: boolean; mode?: number; brightness?: number }, controls: ReturnType<typeof cameraControls>) {
  return (patch.enabled === undefined || controls.light) &&
    (patch.brightness === undefined || controls.lightBrightness) &&
    (patch.mode === undefined || controls.lightMode);
}

export function allowsPtz(command: PtzCommand, controls: ReturnType<typeof cameraControls>): boolean {
  switch (command.kind) {
    case 'stop': return true; // Never gate a safety Stop on a late capability read.
    case 'move': return controls.move && (!controls.fourDirections || ['Up', 'Down', 'Left', 'Right'].includes(command.direction));
    case 'zoom': case 'zoomLevel': return controls.zoom && !controls.hybridZoom;
    case 'zoomPosition': return controls.zoom;
    case 'focus': return controls.focus && !controls.preciseFocus;
    case 'focusPosition': return controls.preciseFocus;
    case 'autoFocus': return controls.autoFocus;
    case 'preset': return controls.presets;
  }
}

export function supportsSecondaryLens(camera: CameraConfig, profile?: CameraProfile): boolean {
  if (!isReolinkCamera(camera)) return false;
  if (camera.lensMode === 'single') return false;
  if (camera.lensMode === 'dual') return true;
  // Device-level NVR metadata and arbitrary view channel numbers are not lens detection.
  return camera.channel === 0 && /^Reolink\s+TrackMix\b|^TrackMix\b/i.test(profile?.device?.model ?? '');
}
