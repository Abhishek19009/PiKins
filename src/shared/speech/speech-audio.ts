import { SPEECH_MAX_MS } from './speech.js';
export function speechWav(channels: readonly Float32Array[], sampleRate: number): Uint8Array {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 192000 || channels.some(channel => channel.length !== channels[0]!.length)) throw new Error('Invalid microphone audio.');
  const rate = 16_000, frames = Math.min(Math.floor(channels[0]!.length * rate / sampleRate), SPEECH_MAX_MS / 1000 * rate);
  if (!frames) throw new Error('Recording is too short.');
  const bytes = new Uint8Array(44 + frames * 2), view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)); };
  text(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); text(8, 'WAVE'); text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); text(36, 'data'); view.setUint32(40, frames * 2, true);
  for (let i = 0; i < frames; i++) {
    const source = i * sampleRate / rate, low = Math.floor(source), high = Math.min(low + 1, channels[0]!.length - 1), mix = source - low;
    let sample = 0; for (const channel of channels) sample += channel[low]! * (1 - mix) + channel[high]! * mix;
    sample = Math.max(-1, Math.min(1, sample / channels.length)); view.setInt16(44 + i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}
export function insertSpeechText(text: string, transcript: string, position = text.length): { text: string; cursor: number } {
  const value = transcript.trim(), at = Math.max(0, Math.min(text.length, position));
  if (!value) return { text, cursor: at };
  const before = text.slice(0, at), after = text.slice(at), insertion = `${before && !/\s$/.test(before) ? ' ' : ''}${value}${after && !/^\s/.test(after) ? ' ' : ''}`;
  if (text.length + insertion.length > 12_000) throw new Error('Transcript would exceed the 12,000-character message limit. Shorten the draft or recording.');
  return { text: before + insertion + after, cursor: at + insertion.length };
}
