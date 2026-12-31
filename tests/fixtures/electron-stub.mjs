// Pure lifecycle tests do not create windows or contact providers. A real
// Electron UI smoke separately covers the integration with Chromium.
export class BrowserWindow {}
export class WebContentsView { constructor() { throw new Error('Unexpected browser creation in a lifecycle test.'); } }
export const session = { fromPartition() { throw new Error('Unexpected Chromium session in a lifecycle test.'); } };
export const nativeImage = {};
export const safeStorage = { isEncryptionAvailable: () => false };
