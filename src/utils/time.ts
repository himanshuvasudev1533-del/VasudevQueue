export function getElapsedMinutes(
  timestampMs: number | null | undefined,
  serverTimeOffsetMs = 0,
  nowMs = Date.now()
): number {
  if (!timestampMs) return 0;
  return Math.max(0, Math.floor((nowMs + serverTimeOffsetMs - timestampMs) / 60000));
}

export function formatMinutesHinglish(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return `${hours} ghanta ${rem} min`;
}

export function formatClinicClock(nowMs = Date.now()): string {
  return new Date(nowMs).toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatSyncClock(timestampMs: number | null): string {
  if (!timestampMs) return '';
  return new Date(timestampMs).toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
}
