import type {
  AppState,
  CameraDiscoveryReport,
  CameraInput,
  CertificateInfo,
  HttpsTarget,
  CameraProfile,
  ConnectionStatus,
  IrLightMode,
  IrLightsInfo,
  Preset,
  PtzCommand,
  PtzResult,
  SirenConfig,
  StreamInfo,
  UpdateStatus,
  WhiteLedState,
  ZoomFocusState,
  PlaybackSample,
  WebRtcStream,
} from './types.js';

// Type-only so the sandboxed preload needs no runtime imports.
export type IpcCalls = {
  'app:get-state': () => AppState;
  'app:get-version': () => string;
  'app:export-diagnostics': () => boolean;
  'app:check-for-updates': () => UpdateStatus;
  'app:download-update': () => UpdateStatus;
  'app:quit-and-install-update': () => void;
  'app:set-fullscreen': (enabled: boolean) => void;
  'app:get-fullscreen': () => boolean;
  'camera:save': (input: CameraInput, id?: string) => AppState;
  'camera:remove': (id: string) => AppState;
  'camera:reorder': (ids: string[]) => AppState;
  'camera:set-active': (id: string) => AppState;
  'camera:set-stream-channel': (id: string, channel: number) => AppState;
  'camera:set-stream-quality': (id: string, lowLatency: boolean) => AppState;
  'camera:cancel-discovery': () => void;
  'camera:discover': () => CameraDiscoveryReport;
  'camera:inspect-certificate': (target: HttpsTarget) => CertificateInfo;
  'camera:inspect-stream-certificate': (streamUrl: string, id?: string) => CertificateInfo;
  'camera:test': (id: string) => ConnectionStatus;
  'camera:get-presets': (id: string) => Preset[];
  'camera:get-stream-info': (id: string) => { high?: StreamInfo; low?: StreamInfo };
  'camera:get-profile': (id: string) => CameraProfile | undefined;
  'camera:get-ir-lights': (id: string) => IrLightsInfo | undefined;
  'camera:set-ir-lights': (id: string, mode: IrLightMode) => void;
  'camera:get-white-led': (id: string) => WhiteLedState | undefined;
  'camera:set-white-led': (id: string, options: { mode?: number; enabled?: boolean; brightness?: number }) => void;
  'camera:get-siren-config': (id: string) => SirenConfig | undefined;
  'camera:play-siren': (id: string) => void;
  'camera:get-device-name': (input: CameraInput) => string | undefined;
  'camera:ptz': (id: string, command: PtzCommand) => void | PtzResult;
  'camera:cancel-focus-repeat': (id: string, repeatId: string) => void;
  'camera:get-zoom-focus': (id: string) => ZoomFocusState;
  'camera:set-zoom-position': (id: string, position: number | 'max') => ZoomFocusState;
  'camera:save-preset': (id: string, presetId: number, name: string) => Preset[];
  'camera:delete-preset': (id: string, presetId: number) => Preset[];
  'camera:get-snapshot-url': (id: string) => string;
  'camera:release-mjpeg': (url: string) => void;
  'camera:get-mjpeg-url': (id: string) => string;
  'camera:get-webrtc-stream': (id: string) => WebRtcStream;
  'camera:release-stream': (id: string) => void;
  'stream:set-audio': (muted: boolean, volume: number) => void;
  'stream:get-health': (pageUrl: string) => PlaybackSample;
};
export type Channel = keyof IpcCalls;
export type Arguments<K extends Channel> = Parameters<IpcCalls[K]>;
export type Result<K extends Channel> = ReturnType<IpcCalls[K]>;
