export function uiSmokeChecksPassed(checks: Record<string, unknown>): boolean {
  const entries = Object.entries(checks);
  return entries.length > 0 && entries.every(([name, value]) => value === true || name === 'speechPhysicalRelease' && value === 'skipped');
}
