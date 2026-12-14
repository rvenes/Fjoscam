// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReolinkClient } from './reolinkClient.js';
import { requestJson } from './request.js';
import { CameraHttpError } from './cameraErrors.js';
import type { CameraWithSecret } from '../shared/types.js';

vi.mock('./request.js', () => ({ requestJson: vi.fn(), requestBinary: vi.fn() }));
const camera: CameraWithSecret = { id: 'zoom', kind: 'reolink', name: 'Synthetic', host: '192.0.2.1', protocol: 'https',
  httpPort: 443, rtspPort: 554, username: 'synthetic', password: 'synthetic', channel: 0, streamChannel: 0, lowLatency: false };
const level = { kind: 'zoomLevel', level: 4 } as const;
let bounds: { min: number; max: number };
let position: number;
function state() { return [{ code: 0, value: { ZoomFocus: { zoom: { pos: position } } }, range: { ZoomFocus: { zoom: { pos: { ...bounds } } } } }]; }
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; }); return { promise, resolve };
}
function calls(command: string) { return vi.mocked(requestJson).mock.calls.filter(([url]) => url.searchParams.get('cmd') === command); }
function lastTarget() {
  const body = calls('StartZoomFocus').at(-1)![1] as Array<{ param: { ZoomFocus: { pos: number; channel: number } } }>;
  return body[0].param.ZoomFocus;
}
beforeEach(() => {
  vi.resetAllMocks(); bounds = { min: 0, max: 34 }; position = 12;
  vi.mocked(requestJson).mockImplementation(async (url, body) => {
    if (url.searchParams.get('cmd') === 'Login') return [{ code: 0, value: { Token: { name: 'synthetic-token', leaseTime: 3600 } } }] as never;
    if (url.searchParams.get('cmd') === 'GetZoomFocus') return state() as never;
    if (url.searchParams.get('cmd') === 'StartZoomFocus') position = (body as Array<{ param: { ZoomFocus: { pos: number } } }>)[0].param.ZoomFocus.pos;
    return [{ code: 0, value: {} }] as never;
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('absolute RLC focus', () => {
  const lens = (focus: number) => ({ focus, focusRange: { min: 0, max: 230 } });
  it('returns the current position without writing if released during a repeat read', async () => {
    const client = new ReolinkClient();
    let held = true;
    const read = deferred<ReturnType<typeof lens>>();
    vi.spyOn(client, 'getZoomFocus').mockReturnValueOnce(read.promise);
    const sent = client.sendPtz(camera, { kind: 'focusPosition', position: 'near', repeatId: 'r' },
      () => true, { focusHeld: () => held });
    held = false;
    read.resolve(lens(126));
    await expect(sent).resolves.toEqual(lens(126));
    expect(calls('StartZoomFocus')).toHaveLength(0);
    expect(calls('PtzCtrl')).toHaveLength(0);
  });
  it('confirms an already dispatched repeat without sending another step on release', async () => {
    vi.useFakeTimers();
    const client = new ReolinkClient();
    let held = true;
    vi.spyOn(client, 'getZoomFocus').mockResolvedValueOnce(lens(109)).mockResolvedValue(lens(110));
    const sent = client.sendPtz(camera, { kind: 'focusPosition', position: 'far', repeatId: 'r' },
      () => true, { focusHeld: () => held });
    await vi.advanceTimersByTimeAsync(1);
    expect(lastTarget()).toMatchObject({ op: 'FocusPos', pos: 110 });
    held = false;
    await vi.advanceTimersByTimeAsync(500);
    await expect(sent).resolves.toEqual(lens(110));
    expect(calls('StartZoomFocus')).toHaveLength(1);
  });
  it.each([['near', 108], ['far', 110], [125, 125]] as const)('sets %s once despite a slow reply and stale read', async (target, expected) => {
    vi.useFakeTimers();
    const client = new ReolinkClient();
    vi.spyOn(client, 'getZoomFocus').mockResolvedValueOnce(lens(109)).mockResolvedValueOnce(lens(109)).mockResolvedValue(lens(expected));
    const reply = deferred<unknown>();
    vi.mocked(requestJson).mockResolvedValueOnce([{ code: 0, value: { Token: { name: 'fixture' } } }])
      .mockImplementationOnce(() => reply.promise as Promise<never>);
    const sent = client.sendPtz(camera, { kind: 'focusPosition', position: target });
    await vi.advanceTimersByTimeAsync(3000);
    expect(lastTarget()).toEqual({ channel: 0, op: 'FocusPos', pos: expected });
    reply.resolve([{ code: 0, value: {} }]);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(sent).resolves.toMatchObject({ focus: expected });
    expect(calls('StartZoomFocus')).toHaveLength(1);
    expect(calls('PtzCtrl')).toHaveLength(0);
  });
  it('stays within lens limits and never guesses missing or invalid positions', async () => {
    const client = new ReolinkClient();
    const read = vi.spyOn(client, 'getZoomFocus').mockResolvedValueOnce(lens(0)).mockResolvedValueOnce(lens(230));
    await client.sendPtz(camera, { kind: 'focusPosition', position: 'near' });
    await client.sendPtz(camera, { kind: 'focusPosition', position: 'far' });
    for (const value of [{ focus: 109 }, lens(231), lens(100)]) {
      read.mockResolvedValueOnce(value);
      await expect(client.sendPtz(camera, { kind: 'focusPosition', position: 240 })).rejects.toThrow(/focus/i);
    }
    expect(calls('StartZoomFocus')).toHaveLength(0);
  });
  it('abandons an old step when the view changes during a slow position read', async () => {
    const client = new ReolinkClient();
    let active = true;
    vi.spyOn(client, 'getZoomFocus').mockImplementation(async () => { active = false; return lens(126); });
    await expect(client.sendPtz(camera, { kind: 'focusPosition', position: 'near' }, () => active)).rejects.toThrow('cancelled');
    expect(calls('StartZoomFocus')).toHaveLength(0);
  });
});

describe('one-shot autofocus', () => {
  const command = { kind: 'autoFocus' } as const;
  const lens = (focus: number) => ({ zoom: 5, zoomRange: bounds, focus, focusRange: { min: 0, max: 230 } });
  function setup(disable: unknown = 0) {
    vi.useFakeTimers();
    const client = new ReolinkClient();
    vi.spyOn(client, 'getToken').mockResolvedValue('synthetic');
    vi.mocked(requestJson).mockResolvedValueOnce([{ code: 0, value: { AutoFocus: { disable } } }]);
    const read = vi.spyOn(client, 'getZoomFocus').mockResolvedValue(lens(109));
    return { client, read };
  }
  it('reissues only the live zoom and waits through a pause and late fine adjustment', async () => {
    const { client, read } = setup();
    const start = Date.now();
    read.mockImplementation(async () => lens(Date.now() - start < 8800 ? 119 : 110));
    const result = client.sendPtz(camera, command);
    await vi.advanceTimersByTimeAsync(12_000);
    await expect(result).resolves.toEqual(lens(110));
    expect(calls('StartZoomFocus')).toHaveLength(1);
    expect(lastTarget()).toEqual({ channel: 0, op: 'ZoomPos', pos: 5 });
    expect(calls('SetAutoFocus')).toHaveLength(0);
    expect(calls('PtzCtrl')).toHaveLength(0);
  });
  it.each([1, null, '0'])('does not override disabled or ambiguous autofocus (%s)', async disable => {
    const { client } = setup(disable);
    await expect(client.sendPtz(camera, command)).rejects.toThrow(/auto ?focus/i);
    expect(calls('StartZoomFocus')).toHaveLength(0);
  });
  it('refuses an unverified zoom instead of using a fallback', async () => {
    const { client, read } = setup();
    read.mockResolvedValueOnce({ ...lens(100), zoom: 35 });
    await expect(client.sendPtz(camera, command)).rejects.toThrow(/zoom/i);
    expect(calls('StartZoomFocus')).toHaveLength(0);
  });
  it('re-reads missing limits once and uses only the latest live zoom', async () => {
    const { client, read } = setup();
    read.mockResolvedValueOnce({ zoom: 4, focus: 110 });
    const result = client.sendPtz(camera, command);
    await vi.advanceTimersByTimeAsync(300);
    expect(calls('StartZoomFocus')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(12_000);
    await expect(result).resolves.toEqual(lens(109));
    expect(calls('StartZoomFocus')).toHaveLength(1);
    expect(lastTarget()).toMatchObject({ op: 'ZoomPos', pos: 5 });
  });
  it('does not move the lens if both position reads lack limits', async () => {
    const { client, read } = setup();
    read.mockResolvedValue({ zoom: 5, focus: 110 });
    const check = expect(client.sendPtz(camera, command)).rejects.toThrow(/lens range unavailable/);
    await vi.advanceTimersByTimeAsync(1000);
    await check;
    expect(read).toHaveBeenCalledTimes(2);
    expect(calls('StartZoomFocus')).toHaveLength(0);
  });
  it('does not fight a subsequent zoom change', async () => {
    const { client, read } = setup();
    read.mockResolvedValueOnce(lens(111)).mockResolvedValue({ ...lens(110), zoom: 6 });
    const check = expect(client.sendPtz(camera, command)).rejects.toThrow(/original zoom/i);
    await vi.advanceTimersByTimeAsync(1000);
    await check;
    expect(calls('StartZoomFocus')).toHaveLength(1);
  });
  it('stops polling when superseded', async () => {
    const { client, read } = setup();
    let active = true;
    const check = expect(client.sendPtz(camera, command, () => active)).rejects.toThrow('cancelled');
    await vi.advanceTimersByTimeAsync(1);
    active = false;
    await vi.advanceTimersByTimeAsync(1000);
    await check;
    expect(read).toHaveBeenCalledOnce();
  });
  it('reports an unsettled lens with a bounded number of reads', async () => {
    const { client, read } = setup();
    let focus = 90;
    read.mockImplementation(async () => lens(focus++));
    const check = expect(client.sendPtz(camera, command)).rejects.toThrow(/did not settle/);
    await vi.advanceTimersByTimeAsync(22_000);
    await check;
    expect(read.mock.calls.length).toBeLessThanOrEqual(26);
  });
});

describe('Reolink zoom ownership and cache', () => {
  it('refuses the legacy optical range for hybrid zoom and uses control channel 0 for tracking', async () => {
    const client = new ReolinkClient();
    const tele = { ...camera, streamChannel: 1 };
    const change = () => client.sendPtz(tele, { kind: 'zoomPosition', position: 1500 }, () => true, { zoomKind: 'hybrid' });
    await expect(change()).rejects.toThrow('Hybrid zoom range');
    expect(calls('StartZoomFocus')).toHaveLength(0);
    bounds = { min: 1000, max: 6000 };
    await client.getZoomFocus(tele);
    await expect(change()).resolves.toMatchObject({ zoom: 1500 });
    expect(lastTarget()).toMatchObject({ channel: 0, pos: 1500 });
  });
  it('uses a fresh range after a channel change or an edit, instead of the old camera ID range', async () => {
    const client = new ReolinkClient(); await client.getZoomFocus(camera);
    bounds = { min: 1000, max: 6000 };
    await client.sendPtz({ ...camera, channel: 2 }, level);
    expect(lastTarget()).toMatchObject({ pos: 6000, channel: 2 });
    bounds = { min: 0, max: 20 };
    client.updateCameraConfiguration(camera.id, camera);
    await client.sendPtz(camera, level);
    expect(lastTarget().pos).toBe(20);
    expect(calls('GetZoomFocus')).toHaveLength(3);
    client.updateCameraConfiguration(camera.id);
    await expect(client.sendPtz(camera, level)).rejects.toThrow('configuration changed');
    expect(calls('StartZoomFocus')).toHaveLength(2);
  });
  it('expires zoom ranges after five minutes and does not expose a mutable cache object', async () => {
    vi.useFakeTimers(); const client = new ReolinkClient();
    const read = await client.getZoomFocus(camera); read.zoomRange!.max = 9999;
    await client.sendPtz(camera, level); expect(lastTarget().pos).toBe(34);
    bounds = { min: 0, max: 50 };
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    await client.sendPtz(camera, level); expect(lastTarget().pos).toBe(50);
    expect(calls('GetZoomFocus')).toHaveLength(2);
  });
  it('bounds cache entries and refetches the evicted oldest camera', async () => {
    const client = new ReolinkClient();
    for (let index = 0; index < 129; index++) await client.getZoomFocus({ ...camera, id: `camera-${index}` });
    bounds = { min: 0, max: 70 };
    await client.sendPtz({ ...camera, id: 'camera-0' }, level);
    expect(calls('GetZoomFocus')).toHaveLength(130); expect(lastTarget().pos).toBe(70);
  });
  it('rejects a late old response after editing and never repopulates the cleared range', async () => {
    const client = new ReolinkClient(); const delayed = deferred<unknown>();
    vi.mocked(requestJson).mockResolvedValueOnce([{ code: 0, value: { Token: { name: 'synthetic-token' } } }]);
    vi.mocked(requestJson).mockImplementationOnce(() => delayed.promise as Promise<never>);
    const reading = client.getZoomFocus(camera); const rejected = expect(reading).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(calls('GetZoomFocus')).toHaveLength(1));
    client.updateCameraConfiguration(camera.id, camera);
    delayed.resolve(state()); await rejected;
    bounds = { min: 0, max: 80 };
    await client.sendPtz(camera, level); expect(lastTarget().pos).toBe(80);
    expect(calls('GetZoomFocus')).toHaveLength(2); // No stale action:0 fallback.
  });
  it('does not send absolute zoom after cancellation during a slow login', async () => {
    const client = new ReolinkClient(); await client.getZoomFocus(camera);
    const token = deferred<string>(); let active = true;
    const getToken = vi.spyOn(client, 'getToken').mockImplementationOnce(() => token.promise);
    const moving = client.sendPtz(camera, level, () => active); const rejected = expect(moving).rejects.toThrow('cancelled');
    await vi.waitFor(() => expect(getToken).toHaveBeenCalledOnce());
    active = false; token.resolve('synthetic-token'); await rejected;
    expect(calls('StartZoomFocus')).toHaveLength(0);
  });
  it('invalidates an expired token without replaying a zoom', async () => {
    const client = new ReolinkClient(); await client.getZoomFocus(camera);
    vi.mocked(requestJson).mockRejectedValueOnce(new CameraHttpError(401));
    await expect(client.sendPtz(camera, level)).rejects.toThrow('401');
    expect(calls('Login')).toHaveLength(1);
    expect(calls('StartZoomFocus')).toHaveLength(1);
  });
  it('stops settle polling promptly when the queued move is cancelled', async () => {
    vi.useFakeTimers(); const client = new ReolinkClient(); let active = true;
    const moving = client.sendPtz(camera, { kind: 'zoomPosition', position: 20 }, () => active);
    const rejected = expect(moving).rejects.toThrow('cancelled');
    await vi.advanceTimersByTimeAsync(0); expect(calls('StartZoomFocus')).toHaveLength(1);
    active = false; await vi.advanceTimersByTimeAsync(300); await rejected;
    expect(calls('GetZoomFocus')).toHaveLength(1);
  });
  it('preserves successful absolute zoom settling and the returned position', async () => {
    vi.useFakeTimers(); const client = new ReolinkClient();
    const moving = client.setZoomPosition(camera, 100);
    await vi.advanceTimersByTimeAsync(300);
    await expect(moving).resolves.toMatchObject({ zoom: 34 }); expect(lastTarget().pos).toBe(34);
  });
});
