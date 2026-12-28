import type { Doctor, Patient } from '../types/queue';
import { formatMinutesHinglish, getElapsedMinutes } from '../utils/time';
import { WaitingRow } from './WaitingRow';

interface DoctorPanelProps {
  doctor: Doctor;
  allDoctors: Doctor[];
  patients: Patient[];
  ready: boolean;
  busy: boolean;
  isTv: boolean;
  isReadOnly: boolean;
  nowMs: number;
  serverTimeOffsetMs: number;
  onCallNext: (
    doctorId: string,
    opts?: {
      patientId?: string;
      expectedCurrentId?: string | null;
      expectedNextId?: string | null;
    }
  ) => void;
  onRecall: (doctorId: string, patientId?: string) => void;
  onRemove: (patientId: string) => void;
  onUpdate: (params: {
    patientId: string;
    patientName?: string;
    doctorId?: string;
  }) => Promise<boolean>;
}

export function DoctorPanel({
  doctor,
  allDoctors,
  patients,
  ready,
  busy,
  isTv,
  isReadOnly,
  nowMs,
  serverTimeOffsetMs,
  onCallNext,
  onRecall,
  onRemove,
  onUpdate,
}: DoctorPanelProps) {
  const docPatients = patients.filter((p) => p.doctor_id === doctor.doctor_id);
  const current = docPatients.find((p) => p.status === 'with') ?? null;
  const waiting = docPatients.filter((p) => p.status === 'waiting');
  const visibleWaiting = isTv ? waiting.slice(0, 4) : waiting;
  const hiddenCount = isTv ? Math.max(0, waiting.length - 4) : 0;
  const disabled = !ready || busy;

  const currentElapsed = current
    ? formatMinutesHinglish(
        getElapsedMinutes(
          current.started_at || current.called_at,
          serverTimeOffsetMs,
          nowMs
        )
      ) + ' se'
    : '';

  return (
    <section className="doc" aria-label={doctor.doctor_name}>
      <h2>{doctor.doctor_name}</h2>
      <div className="now">
        <p>Abhi andar</p>
        <div className="tok">{current ? current.token_number : '–'}</div>
        <div className="nm">{current ? current.patient_name : 'Abhi koi nahi'}</div>
        <p className="since">{currentElapsed}</p>
      </div>

      {!isTv && !isReadOnly && (
        <div className="ctl">
          <button
            type="button"
            className="main next"
            disabled={disabled || (!current && waiting.length === 0)}
            onClick={() =>
              onCallNext(doctor.doctor_id, {
                expectedCurrentId: current?.patient_id ?? null,
                expectedNextId: waiting[0]?.patient_id ?? null,
              })
            }
          >
            {waiting.length === 0 && current
              ? 'Checkup poora hua'
              : 'Agla patient bulao'}
          </button>
          <button
            type="button"
            className="again"
            disabled={disabled || !current}
            onClick={() => onRecall(doctor.doctor_id, current?.patient_id)}
          >
            Dobara bulao
          </button>
        </div>
      )}

      <h3>
        Waiting mein: <span className="count">{waiting.length}</span>
      </h3>

      <ol>
        {visibleWaiting.map((patient) => (
          <WaitingRow
            key={patient.patient_id}
            patient={patient}
            doctors={allDoctors}
            isTv={isTv}
            isReadOnly={isReadOnly}
            disabled={disabled}
            nowMs={nowMs}
            serverTimeOffsetMs={serverTimeOffsetMs}
            onCallPatient={(p) =>
              onCallNext(doctor.doctor_id, {
                patientId: p.patient_id,
                expectedCurrentId: current?.patient_id ?? null,
                expectedNextId: p.patient_id,
              })
            }
            onRemovePatient={onRemove}
            onUpdatePatient={onUpdate}
          />
        ))}
      </ol>

      {hiddenCount > 0 && (
        <p className="tv-more-note">+{hiddenCount} aur patient waiting mein</p>
      )}

      {ready && waiting.length === 0 && (
        <p className="empty">Koi wait nahi kar raha.</p>
      )}
    </section>
  );
}
