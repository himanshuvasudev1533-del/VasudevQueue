import type { Doctor, Patient } from '../types/queue';
import { getDoctorHindiName } from '../utils/branding';

export interface SpeechAdapter {
  isSupported(): boolean;
  getVoices(): SpeechSynthesisVoice[];
  speak(text: string, lang: string, voice: SpeechSynthesisVoice | null, rate: number): void;
  cancel(): void;
}

class BrowserSpeechAdapter implements SpeechAdapter {
  isSupported(): boolean {
    return typeof window !== 'undefined' && 'speechSynthesis' in window;
  }

  getVoices(): SpeechSynthesisVoice[] {
    if (!this.isSupported()) return [];
    return window.speechSynthesis.getVoices();
  }

  speak(
    text: string,
    lang: string,
    voice: SpeechSynthesisVoice | null,
    rate: number
  ): void {
    if (!this.isSupported()) return;
    const utterance = new SpeechSynthesisUtterance(text);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    } else {
      utterance.lang = lang;
    }
    utterance.rate = rate;
    window.speechSynthesis.speak(utterance);
  }

  cancel(): void {
    if (!this.isSupported()) return;
    window.speechSynthesis.cancel();
  }
}

export function buildAnnouncementText(
  patient: Patient,
  doctor: Doctor,
  nextWaiting: Patient | undefined
): { hindi: string; english: string } {
  const doctorHi = getDoctorHindiName(doctor);
  const hindi =
    `टोकन नंबर ${patient.token_number}, ${patient.patient_name}, कृपया ${doctorHi} के पास आइए।` +
    (nextWaiting ? ` इसके बाद ${nextWaiting.patient_name} तैयार रहें।` : '');

  const english =
    `Token number ${patient.token_number}, ${patient.patient_name}, please go to ${doctor.doctor_name}.` +
    (nextWaiting ? ` Next, ${nextWaiting.patient_name}, please be ready.` : '');

  return { hindi, english };
}

export function makeCallAnnouncementKey(patient: Patient): string {
  return `${patient.patient_id}:${patient.called_at || patient.started_at || patient.added_at}`;
}

export class QueueSpeechService {
  private readonly adapter: SpeechAdapter;
  private enabled = false;
  private heardKeys: Set<string> | null = null;
  private currentQueueDate = '';

  constructor(adapter?: SpeechAdapter) {
    this.adapter = adapter ?? new BrowserSpeechAdapter();
    if (this.adapter.isSupported()) {
      this.adapter.getVoices();
    }
  }

  isSupported(): boolean {
    return this.adapter.isSupported();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(nextEnabled: boolean): boolean {
    if (!this.adapter.isSupported()) {
      this.enabled = false;
      return false;
    }
    this.enabled = nextEnabled;
    if (nextEnabled) {
      this.say('आवाज़ चालू है', 'Sound is on');
    } else {
      this.adapter.cancel();
    }
    return this.enabled;
  }

  resetForDate(queueDate: string): void {
    if (this.currentQueueDate !== queueDate) {
      this.currentQueueDate = queueDate;
      this.heardKeys = null;
    }
  }

  say(hindi: string, english: string): void {
    if (!this.enabled || !this.adapter.isSupported()) return;
    const allVoices = this.adapter.getVoices();
    const hindiVoices = allVoices.filter((v) =>
      v.lang.toLowerCase().startsWith('hi')
    );
    const isOnline =
      typeof navigator === 'undefined' ? true : navigator.onLine;
    const hindiVoice =
      hindiVoices.find((v) => v.localService) ??
      (isOnline ? hindiVoices[0] ?? null : null);

    if (hindiVoice) {
      this.adapter.speak(hindi, hindiVoice.lang, hindiVoice, 0.85);
      return;
    }

    const enVoice =
      allVoices.find(
        (v) => v.localService && v.lang.toLowerCase().startsWith('en')
      ) ?? null;
    this.adapter.speak(english, 'en-IN', enVoice, 0.85);
  }

  processSnapshot(
    patients: Patient[],
    doctors: Doctor[],
    queueDate: string
  ): Patient[] {
    this.resetForDate(queueDate);
    const activeCalls = patients.filter((p) => p.status === 'with');

    // On first snapshot load, record active calls without re-announcing historical ones
    if (this.heardKeys === null) {
      this.heardKeys = new Set(activeCalls.map(makeCallAnnouncementKey));
      return [];
    }

    const announced: Patient[] = [];
    for (const patient of activeCalls) {
      const key = makeCallAnnouncementKey(patient);
      if (this.heardKeys.has(key)) {
        continue;
      }
      // Mark heard BEFORE speaking to prevent duplicate announcements across rapid snapshots
      this.heardKeys.add(key);

      const doctor = doctors.find((d) => d.doctor_id === patient.doctor_id);
      if (!doctor) continue;

      const nextWaiting = patients.find(
        (w) => w.status === 'waiting' && w.doctor_id === patient.doctor_id
      );
      const { hindi, english } = buildAnnouncementText(
        patient,
        doctor,
        nextWaiting
      );
      this.say(hindi, english);
      announced.push(patient);
    }

    return announced;
  }

  getHeardCount(): number {
    return this.heardKeys ? this.heardKeys.size : 0;
  }
}
