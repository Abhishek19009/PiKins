import { SPEECH_MAX_BYTES, SPEECH_MAX_MS, speechSettings, speechHotkeyLabel, releasesSpeechHotkey, type SpeechSettings, type SpeechShortcut } from '../../shared/speech/speech.js';
import { speechWav } from '../../shared/speech/speech-audio.js';
interface SpeechHooks {
  send(name: string, payload?: unknown): Promise<unknown>;
  botId(): string | undefined;
  blocked(): boolean;
  settings(): SpeechSettings;
  insert(botId: string, text: string): void;
  setup(): void;
  notify(text: string): void;
}
type Phase = 'idle' | 'starting' | 'recording' | 'transcribing';
export class SpeechComposer {
  private phase: Phase = 'idle';
  private generation = 0;
  private id?: string;
  private target?: string;
  private mode: 'button' | 'hotkey' = 'button';
  private stream?: MediaStream;
  private recorder?: MediaRecorder;
  private chunks: Blob[] = [];
  private bytes = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private startedAt = 0;
  private contextSignature = '';
  constructor(private mic: HTMLButtonElement, private status: HTMLElement, private hooks: SpeechHooks) {
    mic.onclick = () => { if (this.phase === 'recording') this.stop(); else if (this.phase !== 'idle') this.cancel(); else void this.start('button'); };
    window.addEventListener('keydown', event => { if (event.key === 'Escape' && this.phase !== 'idle') { event.preventDefault(); event.stopImmediatePropagation(); this.cancel(); } }, true);
    window.addEventListener('keyup', event => {
      if (this.mode === 'hotkey' && this.capturing && releasesSpeechHotkey(event.code, this.hooks.settings().hotkey, event.key)) { event.preventDefault(); this.shortcut('stop'); }
    }, true);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.cancelRecording(); });
    window.addEventListener('beforeunload', () => this.cancel());
    const observer = new MutationObserver(() => this.sync());
    observer.observe(document.getElementById('modal')!, { attributes: true, attributeFilter: ['class'] });
    observer.observe(document.getElementById('birth-overlay')!, { attributes: true, attributeFilter: ['class'] });
    observer.observe(document.body, { childList: true });
    this.sync();
  }
  get capturing(): boolean { return this.phase === 'starting' || this.phase === 'recording'; }
  shortcut(action: SpeechShortcut): void {
    if (action === 'cancel') { this.cancel(); return; }
    if (action === 'cancel-recording') { this.cancelRecording(); return; }
    if (action === 'start') { if (this.phase === 'idle') void this.start('hotkey'); }
    else if (this.mode === 'hotkey') { if (this.phase === 'starting') this.cancel(); else if (this.phase === 'recording') this.stop(); }
  }
  sync(): void {
    if (this.capturing && (this.hooks.blocked() || this.hooks.botId() !== this.target || !this.hooks.settings().enabled)) this.cancel();
    const settings = speechSettings(this.hooks.settings()), available = !!this.hooks.botId() && !this.hooks.blocked() && settings.enabled;
    this.mic.disabled = !available && this.phase === 'idle';
    this.mic.dataset.state = this.phase;
    this.mic.setAttribute('aria-pressed', String(this.capturing));
    this.mic.setAttribute('aria-busy', String(this.phase === 'transcribing'));
    const label = this.phase === 'recording' ? 'Stop recording and transcribe' : this.phase === 'starting' ? 'Cancel microphone setup' : this.phase === 'transcribing' ? 'Cancel transcription' : `Speech to text · hold ${speechHotkeyLabel(settings.hotkey)}`;
    this.mic.title = label; this.mic.setAttribute('aria-label', label);
    const signature = JSON.stringify([available, this.phase !== 'idle', this.capturing]);
    if (signature !== this.contextSignature) { this.contextSignature = signature; void this.hooks.send('speech:context', { available, active: this.phase !== 'idle', recording: this.capturing }).catch(() => {}); }
  }
  private setPhase(phase: Phase, text = ''): void { this.phase = phase; this.status.textContent = text; this.status.classList.toggle('hidden', !text); this.sync(); }
  private releaseStream(): void {
    clearTimeout(this.timer); this.timer = undefined;
    for (const track of this.stream?.getTracks() ?? []) { track.onended = null; track.stop(); }
    this.stream = undefined;
  }
  cancelRecording(): void { if (this.capturing) this.cancel(); }
  cancel(): void {
    if (this.phase === 'idle') return;
    const id = this.id; this.generation++; this.id = undefined;
    const recorder = this.recorder; this.recorder = undefined; this.releaseStream(); this.chunks = []; this.bytes = 0;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    if (id) { void this.hooks.send('speech:cancel', { id }).catch(() => {}); void this.hooks.send('speech:release', { id }).catch(() => {}); }
    this.setPhase('idle'); this.hooks.notify('Speech cancelled. Recording discarded.');
  }
  private async start(mode: 'button' | 'hotkey'): Promise<void> {
    const target = this.hooks.botId(); if (!target || this.hooks.blocked() || !this.hooks.settings().enabled || this.phase !== 'idle') return;
    const generation = ++this.generation, id = crypto.randomUUID(); this.id = id; this.target = target; this.mode = mode;
    this.setPhase('starting', 'Opening microphone… · Esc cancels');
    try {
      const prepared = await this.hooks.send('speech:prepare', { botId: target, id }) as { configured: boolean };
      if (generation !== this.generation) return;
      if (!prepared.configured) { this.id = undefined; this.setPhase('idle'); this.hooks.setup(); return; }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      if (this.hooks.blocked() || this.hooks.botId() !== target) { this.cancel(); return; }
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
      const recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 32_000 }); this.recorder = recorder; this.chunks = []; this.bytes = 0;
      for (const track of stream.getTracks()) track.onended = () => { if (generation === this.generation) { this.cancel(); this.hooks.notify('Microphone disconnected. Recording discarded.'); } };
      recorder.ondataavailable = event => {
        if (generation !== this.generation || !event.data.size) return;
        this.bytes += event.data.size;
        if (this.bytes > SPEECH_MAX_BYTES) { this.stop(); this.hooks.notify('Recording size limit reached; transcribing the captured audio.'); return; }
        this.chunks.push(event.data);
      };
      recorder.onerror = () => { if (generation === this.generation) { this.cancel(); this.hooks.notify('Microphone recording failed. Please try again.'); } };
      recorder.onstop = () => { if (generation === this.generation) void this.finish(generation, id, target); };
      recorder.start(250); this.startedAt = performance.now();
      this.setPhase('recording', `Listening… · ${mode === 'hotkey' ? 'release the shortcut' : 'click the mic to finish'} · Esc cancels`);
      this.timer = setTimeout(() => { if (generation === this.generation) { this.stop(); this.hooks.notify('Five-minute recording limit reached; transcribing now.'); } }, SPEECH_MAX_MS);
    } catch (error) {
      if (generation === this.generation) { this.releaseStream(); this.recorder = undefined; this.chunks = []; this.id = undefined; this.setPhase('idle'); this.hooks.notify(error instanceof Error ? error.message : 'Microphone unavailable.'); }
    } finally { if (generation !== this.generation || !this.capturing) void this.hooks.send('speech:release', { id }).catch(() => {}); }
  }
  private stop(): void {
    if (this.phase !== 'recording' || !this.recorder) return;
    this.setPhase('transcribing', 'Transcribing… · Esc cancels');
    this.recorder.stop(); this.releaseStream();
    if (this.id) void this.hooks.send('speech:release', { id: this.id }).catch(() => {});
  }
  private async finish(generation: number, id: string, target: string): Promise<void> {
    this.releaseStream(); this.recorder = undefined;
    const blob = new Blob(this.chunks, { type: 'audio/webm' }); this.chunks = []; this.bytes = 0;
    if (this.phase === 'recording') this.setPhase('transcribing', 'Transcribing… · Esc cancels');
    let context: AudioContext | undefined;
    try {
      if (!blob.size || performance.now() - this.startedAt < 200) throw new Error('Recording is too short. Hold the shortcut while speaking.');
      context = new AudioContext(); const decoded = await context.decodeAudioData(await blob.arrayBuffer());
      await context.close(); context = undefined;
      if (generation !== this.generation) return;
      const wav = speechWav(Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index)), decoded.sampleRate);
      if (wav.byteLength > SPEECH_MAX_BYTES) throw new Error('Recording exceeds the 10 MB speech limit.');
      let binary = ''; for (let index = 0; index < wav.length; index += 8192) binary += String.fromCharCode(...wav.subarray(index, index + 8192));
      const result = await this.hooks.send('speech:transcribe', { botId: target, id, data: btoa(binary), format: 'wav', durationMs: Math.min(decoded.duration * 1000, SPEECH_MAX_MS) }) as { text: string };
      if (generation !== this.generation) return;
      if (result.text) this.hooks.insert(target, result.text); else this.hooks.notify('No speech recognized. Your draft is unchanged.');
    } catch (error) {
      if (generation === this.generation) this.hooks.notify(error instanceof Error ? error.message : 'Transcription failed. Recording discarded.');
    } finally {
      if (context) void context.close().catch(() => {});
      if (generation === this.generation) { this.id = undefined; this.setPhase('idle'); }
    }
  }
}
