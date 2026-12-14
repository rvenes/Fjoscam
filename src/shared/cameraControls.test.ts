import { describe, expect, it } from 'vitest';
import { allowsPtz, allowsWhiteLed, cameraControls, supportsSecondaryLens } from './cameraControls';
import type { CameraConfig, CameraProfile } from './types';
const camera = { kind: 'reolink', channel: 0, streamChannel: 0, name: 'TrackMix dual' } as CameraConfig;
const profile: CameraProfile = { channels: [], device: { model: 'Reolink TrackMix PoE' }, capabilities: { ptz: true, presets: true, zoomFocus: false, focus: false, irLights: false, whiteLed: false, siren: false, motion: false, ai: false, fourDirections: true, presetWrite: false } };
describe('camera control policy', () => {
  it('blocks continuous focus for position-controlled cameras and blocks FocusPos for legacy controls', () => {
    const c = cameraControls(camera, { ...profile, capabilities: { ...profile.capabilities, focus: true, preciseFocus: true } });
    expect(allowsPtz({ kind: 'focusPosition', position: 'far' }, c)).toBe(true);
    expect(allowsPtz({ kind: 'focus', direction: 'far', speed: 20 }, c)).toBe(false);
    expect(allowsPtz({ kind: 'focusPosition', position: 123 }, cameraControls({ ...camera, kind: 'panasonic' }))).toBe(false);
  });
  it('only permits absolute hybrid zoom on the tracking stream', () => {
    const hybrid = { ...profile, device: { model: 'TrackMix WiFi' }, capabilities: { ...profile.capabilities, hybridZoom: true, zoomFocus: true } };
    const tele = cameraControls({ ...camera, streamChannel: 1 }, hybrid);
    const position = { kind: 'zoomPosition', position: 1500 } as const;
    expect(allowsPtz(position, tele)).toBe(true);
    expect(allowsPtz(position, cameraControls(camera, hybrid))).toBe(false);
    expect(allowsPtz(position, cameraControls({ ...camera, streamChannel: 1, lensMode: 'single' }, hybrid))).toBe(false);
    expect(allowsPtz({ kind: 'zoom', direction: 'in', speed: 5 }, tele)).toBe(false);
    expect(allowsPtz({ kind: 'zoomLevel', level: 1 }, tele)).toBe(false);
    expect(allowsPtz({ kind: 'focus', direction: 'near', speed: 5 }, tele)).toBe(false);
  });
  it('checks all fields of a coalesced light change independently', () => {
    const c = cameraControls(camera, { ...profile, capabilities: { ...profile.capabilities, whiteLed: true, lightBrightness: false, lightMode: false } });
    expect(allowsWhiteLed({ enabled: false }, c)).toBe(true);
    expect(allowsWhiteLed({ enabled: true, brightness: 20 }, c)).toBe(false);
    expect(allowsWhiteLed({ enabled: true, mode: 0 }, c)).toBe(false);
    expect(allowsWhiteLed({ brightness: 20 }, { ...c, light: false, lightBrightness: true })).toBe(true);
  });
  it('does not identify a lens from a name or NVR stream channel', () => {
    expect(supportsSecondaryLens(camera)).toBe(false);
    expect(supportsSecondaryLens({ ...camera, streamChannel: 5 })).toBe(false);
    expect(supportsSecondaryLens(camera, profile)).toBe(true);
    expect(supportsSecondaryLens({ ...camera, channel: 5 }, profile)).toBe(false);
  });
  it('respects explicit lens selection without enabling controls on generic streams', () => {
    expect(supportsSecondaryLens({ ...camera, lensMode: 'single' }, profile)).toBe(false);
    expect(supportsSecondaryLens({ ...camera, lensMode: 'dual' })).toBe(true);
    expect(supportsSecondaryLens({ ...camera, kind: 'generic', lensMode: 'dual' }, profile)).toBe(false);
  });
  it('guards all PTZ entry points and retains Stop when support is unknown', () => {
    const controls = cameraControls(camera, profile);
    expect(allowsPtz({ kind: 'move', direction: 'LeftUp', speed: 20 }, controls)).toBe(false);
    expect(allowsPtz({ kind: 'move', direction: 'Left', speed: 20 }, controls)).toBe(true);
    expect(allowsPtz({ kind: 'zoom', direction: 'in', speed: 20 }, controls)).toBe(false);
    expect(allowsPtz({ kind: 'focus', direction: 'far', speed: 20 }, controls)).toBe(false);
    expect(controls.presetWrite).toBe(false);
    expect(allowsPtz({ kind: 'stop' }, cameraControls(camera))).toBe(true);
    expect(cameraControls({ ...camera, kind: 'generic' }, profile)).toMatchObject({ move: false, zoom: false, presets: false, ir: false, light: false });
  });
  it('preserves legacy Panasonic controls without Reolink light or preset writes', () => {
    expect(cameraControls({ ...camera, kind: 'panasonic' })).toMatchObject({ move: true, zoom: true, focus: true, presets: true, presetWrite: false, ir: false, light: false, siren: false });
  });
});
