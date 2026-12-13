export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function arrayBufferToAudioDataUrl(buffer: ArrayBuffer, mimeType: string): string {
  const cleanMime = (mimeType || 'audio/mpeg').split(';')[0].trim() || 'audio/mpeg';
  return `data:${cleanMime};base64,${uint8ArrayToBase64(new Uint8Array(buffer))}`;
}

export function encodePcm24kChunksToWavDataUrl(
  base64Chunks: string[]
): { dataUrl: string; mimeType: 'audio/wav'; durationMs: number } | null {
  if (!base64Chunks.length) return null;
  const decodedChunks: Uint8Array[] = [];
  let totalBytes = 0;
  const maxPcmBytes = 7_500_000;

  for (const b64 of base64Chunks) {
    if (!b64) continue;
    try {
      const bin = atob(b64);
      const len = bin.length;
      if (len < 2) continue;
      if (totalBytes + len > maxPcmBytes) break;
      const arr = new Uint8Array(len);
      for (let i = 0; i < len; i++) arr[i] = bin.charCodeAt(i);
      decodedChunks.push(arr);
      totalBytes += len;
    } catch {
      // skip malformed chunk
    }
  }

  if (totalBytes < 2) return null;
  const sampleCount = Math.floor(totalBytes / 2);
  const alignedBytes = sampleCount * 2;
  const wav = new Uint8Array(44 + alignedBytes);
  const view = new DataView(wav.buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) wav[offset + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + alignedBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM subchunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, 24000, true); // 24kHz sample rate
  view.setUint32(28, 24000 * 2, true); // Byte rate
  view.setUint16(32, 2, true); // Block align
  view.setUint16(34, 16, true); // Bits per sample
  writeStr(36, 'data');
  view.setUint32(40, alignedBytes, true);

  let offset = 44;
  for (const chunk of decodedChunks) {
    const remaining = 44 + alignedBytes - offset;
    if (remaining <= 0) break;
    const slice = chunk.length <= remaining ? chunk : chunk.subarray(0, remaining);
    wav.set(slice, offset);
    offset += slice.length;
  }

  const durationMs = Math.max(100, Math.round((sampleCount / 24000) * 1000));
  return {
    dataUrl: `data:audio/wav;base64,${uint8ArrayToBase64(wav)}`,
    mimeType: 'audio/wav',
    durationMs,
  };
}

export function formatVoiceDuration(durationMs: number): string {
  const safeMs = Math.max(0, Math.round(Number(durationMs) || 0));
  if (safeMs > 0 && safeMs < 1000) {
    return `${(safeMs / 1000).toFixed(1)}s`;
  }
  const totalSec = Math.round(safeMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
