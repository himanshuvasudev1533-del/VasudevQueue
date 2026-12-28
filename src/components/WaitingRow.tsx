import { useState, type FormEvent } from 'react';
import type { Doctor, Patient } from '../types/queue';
import { formatMinutesHinglish, getElapsedMinutes } from '../utils/time';

interface WaitingRowProps {
  patient: Patient;
  doctors: Doctor[];
  isTv: boolean;
  isReadOnly: boolean;
  disabled: boolean;
  nowMs: number;
  serverTimeOffsetMs: number;
  onCallPatient: (patient: Patient) => void;
  onRemovePatient: (patientId: string) => void;
  onUpdatePatient: (params: {
    patientId: string;
    patientName?: string;
    doctorId?: string;
  }) => Promise<boolean>;
}

export function WaitingRow({
  patient,
  doctors,
  isTv,
  isReadOnly,
  disabled,
  nowMs,
  serverTimeOffsetMs,
  onCallPatient,
  onRemovePatient,
  onUpdatePatient,
}: WaitingRowProps) {
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(patient.patient_name);
  const [editDocId, setEditDocId] = useState(patient.doctor_id);

  const waitMinutes = getElapsedMinutes(
    patient.added_at,
    serverTimeOffsetMs,
    nowMs
  );

  async function handleSaveEdit(e: FormEvent) {
    e.preventDefault();
    const clean = editName.trim();
    if (!clean || /^[=+\-@]/.test(clean)) return;
    const ok = await onUpdatePatient({
      patientId: patient.patient_id,
      patientName: clean !== patient.patient_name ? clean : undefined,
      doctorId: editDocId !== patient.doctor_id ? editDocId : undefined,
    });
    if (ok) {
      setEditing(false);
    }
  }

  return (
    <li>
      <span className="n">{patient.token_number}</span>
      <span className="who">{patient.patient_name}</span>
      <span className={waitMinutes >= 30 ? 'warn' : ''}>
        {formatMinutesHinglish(waitMinutes)} se
      </span>

      {!isTv && !isReadOnly && (
        <>
          <div className="btns">
            <button
              type="button"
              disabled={disabled}
              onClick={() => onCallPatient(patient)}
            >
              Bulao
            </button>
            <button
              type="button"
              className="subtle-btn"
              disabled={disabled}
              onClick={() => {
                setEditName(patient.patient_name);
                setEditDocId(patient.doctor_id);
                setEditing((v) => !v);
                setConfirmRemove(false);
              }}
            >
              {editing ? 'Band' : 'Badlo'}
            </button>
            <button
              type="button"
              className={confirmRemove ? 'danger-btn' : ''}
              disabled={disabled}
              onClick={() => {
                if (confirmRemove) {
                  onRemovePatient(patient.patient_id);
                } else {
                  setConfirmRemove(true);
                }
              }}
              onBlur={() => setConfirmRemove(false)}
            >
              {confirmRemove ? 'Pakka hatao?' : 'Hatao'}
            </button>
          </div>

          {editing && (
            <form className="edit-row" onSubmit={handleSaveEdit}>
              <input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                maxLength={40}
                aria-label="Edit patient name"
                required
              />
              <select
                value={editDocId}
                onChange={(e) => setEditDocId(e.target.value)}
                aria-label="Change doctor"
              >
                {doctors.map((d) => (
                  <option key={d.doctor_id} value={d.doctor_id}>
                    {d.doctor_name}
                  </option>
                ))}
              </select>
              <button type="submit" className="main" disabled={disabled}>
                Save
              </button>
            </form>
          )}
        </>
      )}
    </li>
  );
}
