export const WINDOWS_APP_ID = 'com.pikins.app';

export function appUserModelId(isPackaged: boolean, smoke = false): string {
  if (smoke) return `${WINDOWS_APP_ID}.smoke`;
  return isPackaged ? WINDOWS_APP_ID : `${WINDOWS_APP_ID}.dev`;
}
