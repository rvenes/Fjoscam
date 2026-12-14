import { CameraHttpError, ReolinkApiError, isCameraLoginRejection } from './cameraErrors.js';

export function commandPolicy(command: string, op?: string) {
  const read = command.startsWith('Get');
  const stop = command === 'PtzCtrl' && op === 'Stop';
  const login = command === 'Login';
  return {
    retryToken: read || stop,
    discover: read || login,
    // A CGI body or token must never follow a Location header.
    redirects: 0,
    canProbe: (error: unknown) => {
      if (!login) return isRetryableEndpointError(error);
      // Only when the connection/handshake failed before credentials could be sent.
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      return code === 'ECONNREFUSED' || code === 'EPROTO';
    },
    singleAction: !read && !stop && !login && command !== 'Logout',
  };
}

export function isTlsError(error: unknown) {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'FJOSCAM_TLS_CERTIFICATE';
}

export function shouldFallbackToOnvif(error: unknown) {
  if (isCameraLoginRejection(error) || isTlsError(error)) return false;
  if (error instanceof ReolinkApiError) return !error.abilityDenied;
  return isRetryableEndpointError(error) || (error instanceof CameraHttpError && error.status === 404);
}

export function isRetryableEndpointError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = 'code' in error ? (error as Error & { code?: unknown }).code : undefined;
  return (
    code === 'ECONNREFUSED' ||
    code === 'EPROTO' ||
    code === 'ECONNRESET' ||
    /WRONG_VERSION_NUMBER|non-JSON response|Bad Request|socket hang up|timed out/i.test(error.message)
  );
}
