import { useLayoutEffect, useRef, useState } from 'react';
import type { PlaybackSample } from '../shared/types';

export type PlaybackHealth = { state: 'waiting' | 'live' | 'stalled' | 'error'; text: string;
  certificate?: 'HTTPS' | 'RTSPS'; decoded?: string; lastFrame?: number; attempts?: number };
export function playbackHealth(sample: PlaybackSample, elapsedMs: number): PlaybackHealth {
  const bridge = sample.bridge;
  if (bridge && bridge.state !== 'running') {
    const reason = bridge.reason === 'port-in-use' ? 'Local video port is already in use.'
      : bridge.reason === 'permission-denied' ? 'Local video service was denied access.'
        : bridge.reason === 'stream-invalidated' ? 'Stream settings changed.' : 'Local video service stopped.';
    if (bridge.state === 'recovering') return { state: 'waiting', text: bridge.retryInMs
      ? `Restoring local video service · retry in ${Math.ceil(bridge.retryInMs / 1000)}s`
      : `Restoring local video service · attempt ${Math.max(1, bridge.attempts)}/5` };
    return { state: 'error', text: `${reason} Reconnect to retry.` };
  }
  if (sample.mediaError || sample.ended) return { state: 'error', text: 'Playback interrupted. Reconnect to retry.' };
  if (sample.frames > 0 && sample.frameAgeMs !== null) {
    if (sample.frameAgeMs < 10000) return { state: 'live', text: sample.source === 'mjpeg' ? 'MJPEG frames arriving' : 'Video playing' };
    return { state: 'stalled', text: `No new ${sample.source === 'mjpeg' ? 'MJPEG' : 'video'} frame for ${Math.floor(sample.frameAgeMs / 1000)}s. Reconnect to retry.` };
  }
  return elapsedMs >= 15000
    ? { state: 'stalled', text: 'No video frames received. Check camera, credentials and codec, or reconnect.' }
    : { state: 'waiting', text: sample.ready ? 'Player ready · waiting for video' : 'Waiting for player' };
}

export function usePlaybackHealth(url: string, enabled: boolean, onRecovered?: () => void, allowFrameRetry = false) {
  const [result, setResult] = useState<{ url: string; health: PlaybackHealth }>();
  const recovered = useRef(onRecovered);
  const retryAllowed = useRef(false);
  useLayoutEffect(() => { recovered.current = onRecovered; retryAllowed.current = allowFrameRetry; });
  useLayoutEffect(() => {
    if (!url || !enabled) return;
    let closed = false;
    let sequence = 0;
    let pending = false;
    let requested = 0;
    const started = Date.now();
    let generation: number | undefined;
    let recovering = false;
    let sawLiveFrame = false;
    let retried = false;
    const poll = async () => {
      if (closed || document.hidden) return;
      if (pending) {
        if (Date.now() - requested < 5000) return;
        sequence++;
        pending = false;
        setResult({ url, health: { state: 'error', text: 'Playback status is not responding. Reconnect to retry.' } });
        return;
      }
      const ticket = ++sequence;
      pending = true;
      requested = Date.now();
      try {
        const sample = await window.fjoscam.getPlaybackHealth(url);
        if (!closed && ticket === sequence) {
          const bridge = sample.bridge;
          if (bridge) {
            if (bridge.state === 'running' && (recovering || (generation !== undefined && generation !== bridge.generation))) {
              recovering = false;
              generation = bridge.generation;
              recovered.current?.(); // Reload just the player; do not reset the retry budget.
            } else if (bridge.state === 'recovering') recovering = true;
            generation = bridge.generation;
          }
          const certificate = bridge?.reason === 'certificate' ? 'RTSPS' : sample.certificate;
          const health = playbackHealth(sample, Date.now() - started);
          if (!certificate && health.state === 'live') sawLiveFrame = true;
          // Only reopen a previously working player once. A fresh player must
          // prove it is live again before becoming eligible for another retry.
          if (sawLiveFrame && !retried && !certificate && retryAllowed.current && !document.hidden &&
              sample.source === 'player' && bridge?.state === 'running' &&
              health.state === 'stalled' && (sample.frameAgeMs ?? 0) >= 20_000) {
            retried = true;
            recovered.current?.();
          }
          setResult({ url, health: { ...health, certificate, attempts: bridge?.attempts,
            ...(certificate ? { state: 'error', text: certificate + ' certificate needs approval.' } as const : {}),
            lastFrame: sample.frameAgeMs === null ? undefined : Date.now() - sample.frameAgeMs,
            decoded: sample.width && sample.height ? sample.width + '×' + sample.height : undefined } });
        }
      } catch {
        if (!closed && ticket === sequence) setResult({ url, health: { state: 'error', text: 'Playback status unavailable. Reconnect to retry.' } });
      } finally { if (ticket === sequence) pending = false; }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    const visible = () => {
      sequence++;
      pending = false;
      if (!document.hidden) void poll();
    };
    document.addEventListener('visibilitychange', visible);
    return () => { closed = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', visible); };
  }, [url, enabled]);
  return enabled && url && result?.url === url ? result.health : { state: 'waiting', text: enabled ? 'Preparing playback' : 'Disconnected' } as PlaybackHealth;
}
