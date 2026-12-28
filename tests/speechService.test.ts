import { describe, expect, it, vi } from 'vitest';
import {
  QueueSpeechService,
  type SpeechAdapter,
} from '../src/services/speechService';
import type { Doctor, Patient } from '../src/types/queue';

const DOCTORS: Doctor[] = [
  { doctor_id: '1', doctor_name: 'Dr Varun Agrawal', is_active: true },
  { doctor_id: '2', doctor_name: 'Dr Nayna Goyal', is_active: true },
];

function createMockAdapter(voices: Array<Partial<SpeechSynthesisVoice>>): {
  adapter: SpeechAdapter;
  spoken: Array<{ text: string; lang: string; rate: number }>;
  cancel: ReturnType<typeof vi.fn>;
} {
  const spoken: Array<{ text: string; lang: string; rate: number }> = [];
  const cancel = vi.fn();
  return {
    spoken,
    cancel,
    adapter: {
      isSupported: () => true,
      getVoices: () => voices as SpeechSynthesisVoice[],
      speak: (text, lang, _voice, rate) => {
        spoken.push({ text, lang, rate });
      },
      cancel,
    },
  };
}

describe('QueueSpeechService', () => {
  it('announces new calls once in Hindi, skips duplicates, and re-announces on recall', () => {
    const mock = createMockAdapter([
      { lang: 'hi-IN', localService: true, name: 'Hindi Local' },
    ]);
    const speech = new QueueSpeechService(mock.adapter);
    speech.setEnabled(true);
    expect(mock.spoken).toHaveLength(1); // "आवाज़ चालू है"

    const pat1Waiting: Patient = {
      patient_id: 'p1',
      patient_name: 'Ramesh',
      token_number: 1,
      doctor_id: '1',
      queue_date: '2026-12-28',
      status: 'waiting',
      added_at: 1000,
      called_at: null,
      completed_at: null,
    };
    const pat2Waiting: Patient = {
      patient_id: 'p2',
      patient_name: 'Seema',
      token_number: 2,
      doctor_id: '1',
      queue_date: '2026-12-28',
      status: 'waiting',
      added_at: 2000,
      called_at: null,
      completed_at: null,
    };

    // Initial snapshot primes heardKeys
    speech.processSnapshot([pat1Waiting, pat2Waiting], DOCTORS, '2026-12-28');
    expect(mock.spoken).toHaveLength(1);

    // Call p1
    const pat1Called: Patient = {
      ...pat1Waiting,
      status: 'with',
      called_at: 5000,
    };
    speech.processSnapshot([pat1Called, pat2Waiting], DOCTORS, '2026-12-28');
    expect(mock.spoken).toHaveLength(2);
    expect(mock.spoken[1].text).toContain('टोकन नंबर 1, Ramesh, कृपया डॉक्टर वरुण अग्रवाल के पास आइए।');
    expect(mock.spoken[1].text).toContain('इसके बाद Seema तैयार रहें।');
    expect(mock.spoken[1].rate).toBe(0.85);

    // Repeated identical poll snapshots must NOT duplicate announcement
    speech.processSnapshot([pat1Called, pat2Waiting], DOCTORS, '2026-12-28');
    speech.processSnapshot([pat1Called, pat2Waiting], DOCTORS, '2026-12-28');
    expect(mock.spoken).toHaveLength(2);

    // Recall updates called_at -> announces again once
    const pat1Recalled: Patient = {
      ...pat1Called,
      called_at: 9000,
    };
    speech.processSnapshot([pat1Recalled, pat2Waiting], DOCTORS, '2026-12-28');
    expect(mock.spoken).toHaveLength(3);
  });

  it('falls back to English announcements when no Hindi voice is available', () => {
    const mock = createMockAdapter([
      { lang: 'en-IN', localService: true, name: 'English India' },
    ]);
    const speech = new QueueSpeechService(mock.adapter);
    speech.setEnabled(true);

    speech.processSnapshot([], DOCTORS, '2026-12-28');
    speech.processSnapshot(
      [
        {
          patient_id: 'p1',
          patient_name: 'Anil',
          token_number: 3,
          doctor_id: '2',
          queue_date: '2026-12-28',
          status: 'with',
          added_at: 1000,
          called_at: 3000,
          completed_at: null,
        },
      ],
      DOCTORS,
      '2026-12-28'
    );

    expect(mock.spoken[1].text).toBe(
      'Token number 3, Anil, please go to Dr Nayna Goyal.'
    );
    expect(mock.spoken[1].lang).toBe('en-IN');
  });
});
