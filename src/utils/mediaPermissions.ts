export type MediaPermState = 'granted' | 'prompt' | 'denied' | 'unsupported';

export async function queryMediaPermission(kind: 'microphone' | 'camera'): Promise<MediaPermState> {
  try {
    if (typeof navigator === 'undefined') return 'unsupported';
    if (!navigator.mediaDevices?.getUserMedia) return 'unsupported';
    if (!navigator.permissions?.query) return 'prompt';
    const res = await navigator.permissions.query({ name: kind as PermissionName });
    if (res.state === 'granted' || res.state === 'denied' || res.state === 'prompt') {
      return res.state;
    }
  } catch {
    // Some browsers/webviews reject Permissions API names for camera/microphone; fall back to prompt.
  }
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function'
    ? 'prompt'
    : 'unsupported';
}

export function formatMediaPermissionError(err: unknown, sensor: 'microphone' | 'camera' | 'screen'): string {
  const name = err instanceof DOMException ? err.name : (err as { name?: string })?.name || '';
  const msg = err instanceof Error ? err.message : String(err || '');
  const label = sensor === 'microphone' ? 'Microphone' : sensor === 'camera' ? 'Camera' : 'Screen sharing';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /denied|permission/i.test(msg)) {
    return `${label} access was blocked. Allow ${sensor} access in your browser/app permissions and click Retry.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return `No ${sensor} device detected. Connect or enable your ${sensor} and try again.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `${label} is currently in use by another app or tab. Close the other stream and click Retry.`;
  }
  if (name === 'SecurityError') {
    return `${label} requires a secure HTTPS context or permitted frame.`;
  }
  return msg || `${label} could not be accessed.`;
}

export async function requestAudioStream(): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone streaming requires a modern browser over HTTPS.');
  }
  // Ensure native Capacitor speech permission is also primed when running on Android WebView
  try {
    const plugin = (window as { Capacitor?: { Plugins?: { SpeechRecognition?: { requestPermissions?: () => Promise<unknown> } } } })
      .Capacitor?.Plugins?.SpeechRecognition;
    if (plugin?.requestPermissions) {
      await plugin.requestPermissions();
    }
  } catch {
    // non-fatal on desktop/web
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
      return await navigator.mediaDevices.getUserMedia({ audio: true });
    }
    throw new Error(formatMediaPermissionError(err, 'microphone'));
  }
}

export async function requestVideoStream(facing: 'user' | 'environment' = 'user'): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Camera access requires a modern browser over HTTPS.');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: facing },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
      return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    }
    throw new Error(formatMediaPermissionError(err, 'camera'));
  }
}
