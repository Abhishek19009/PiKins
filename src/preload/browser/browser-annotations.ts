import { ipcRenderer } from 'electron';
import { annotationPicker } from './annotation-picker.js';
import type { AnnotationPickerSettings } from '../../shared/browser/browser-annotations.js';

const picker = annotationPicker((documentId, selection) => ipcRenderer.send('browser:annotation-selection', { documentId, selection }));
let documentId = 0;
ipcRenderer.on('browser:annotation-config', (_event, settings: AnnotationPickerSettings) => {
  documentId = settings.documentId; picker.configure(settings);
});
ipcRenderer.on('browser:annotation-control', (_event, value: { documentId: number; action: string; index?: number }) => {
  if (value.documentId !== documentId) return;
  if (value.action === 'clear') picker.clear();
  if (value.action === 'parent' && Number.isInteger(value.index)) picker.parent(value.index!);
});
window.addEventListener('DOMContentLoaded', () => ipcRenderer.send('browser:annotation-ready', document.contentType), { once: true });
