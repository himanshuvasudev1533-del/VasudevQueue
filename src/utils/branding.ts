import type { Doctor, HospitalSettings } from '../types/queue';

export const DEFAULT_SETTINGS: HospitalSettings = {
  hospital_name: 'Vasudev Multispeciality Hospital & Research Centre, Raipur',
  ambulance_number: '79870 25114',
  helpdesk_number: '90390 33712',
  language: 'hi-Latn',
};

export const DEFAULT_DOCTORS: Doctor[] = [
  { doctor_id: '1', doctor_name: 'Dr Varun Agrawal', is_active: true },
  { doctor_id: '2', doctor_name: 'Dr Nayna Goyal', is_active: true },
];

export const DOCTOR_HINDI_NAMES: Record<string, string> = {
  '1': 'डॉक्टर वरुण अग्रवाल',
  '2': 'डॉक्टर नयना गोयल',
  'Dr Varun Agrawal': 'डॉक्टर वरुण अग्रवाल',
  'Dr Nayna Goyal': 'डॉक्टर नयना गोयल',
};

export function getDoctorHindiName(doctor: Doctor): string {
  return (
    DOCTOR_HINDI_NAMES[doctor.doctor_id] ||
    DOCTOR_HINDI_NAMES[doctor.doctor_name] ||
    doctor.doctor_name
  );
}

export function splitHospitalName(fullName: string): {
  title: string;
  subtitle: string;
} {
  const clean = fullName.trim();
  if (clean.includes('&')) {
    const idx = clean.indexOf('&');
    const title = clean.slice(0, idx).trim();
    const rest = clean.slice(idx).replace(',', ' ·').trim();
    return { title, subtitle: rest };
  }
  return {
    title: 'Vasudev Multispeciality Hospital',
    subtitle: '& Research Centre · Raipur',
  };
}
