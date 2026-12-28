import { useEffect, useState, type FormEvent } from 'react';
import type { Doctor } from '../types/queue';

interface AddPatientFormProps {
  doctors: Doctor[];
  disabled: boolean;
  onAddPatient: (patientName: string, doctorId: string) => Promise<boolean>;
}

export function AddPatientForm({
  doctors,
  disabled,
  onAddPatient,
}: AddPatientFormProps) {
  const [name, setName] = useState('');
  const [doctorId, setDoctorId] = useState(doctors[0]?.doctor_id ?? '1');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (doctors.length && !doctors.some((d) => d.doctor_id === doctorId)) {
      setDoctorId(doctors[0].doctor_id);
    }
  }, [doctorId, doctors]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    if (/^[=+\-@]/.test(trimmed)) {
      setLocalError('Naam =, +, -, ya @ se shuru nahi ho sakta.');
      return;
    }
    setLocalError('');
    const ok = await onAddPatient(trimmed, doctorId);
    if (ok) {
      setName('');
    }
  }

  return (
    <>
      <form id="form" className="add-form" onSubmit={handleSubmit}>
        <input
          id="name"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            if (localError) setLocalError('');
          }}
          placeholder="Patient ka naam"
          aria-label="Patient ka naam"
          maxLength={40}
          autoComplete="off"
          required
        />
        <select
          id="pick"
          aria-label="Doctor chunein"
          value={doctorId}
          onChange={(e) => setDoctorId(e.target.value)}
        >
          {doctors.map((d) => (
            <option key={d.doctor_id} value={d.doctor_id}>
              {d.doctor_name}
            </option>
          ))}
        </select>
        <button id="add" type="submit" className="main" disabled={disabled}>
          Jodo
        </button>
      </form>
      {localError && (
        <p className="auth-error" role="alert">
          {localError}
        </p>
      )}
    </>
  );
}
