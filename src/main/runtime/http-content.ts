export async function responseText(response: Response, maximum: number): Promise<string> {
  if (Number(response.headers.get('content-length')) > maximum) {
    await response.body?.cancel(); throw new Error('API response exceeds the size limit.');
  }
  if (!response.body) return '';
  const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > maximum) { await reader.cancel(); throw new Error('API response exceeds the size limit.'); }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally { reader.releaseLock(); }
}
