import { useEffect, useState } from 'react';
import { formatClinicClock } from '../utils/time';

export function useClock(intervalMs = 5000): {
  nowMs: number;
  clockText: string;
} {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);

  return {
    nowMs,
    clockText: formatClinicClock(nowMs),
  };
}
