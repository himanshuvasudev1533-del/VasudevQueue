export type PatientStatus = 'waiting' | 'with' | 'done' | 'removed';

export type UserRole = 'staff' | 'tv';

export interface Doctor {
  doctor_id: string;
  doctor_name: string;
  is_active: boolean;
}

export interface Patient {
  patient_id: string;
  patient_name: string;
  token_number: number;
  doctor_id: string;
  queue_date: string;
  status: PatientStatus;
  added_at: number;
  called_at: number | null;
  started_at?: number | null;
  completed_at: number | null;
}

export interface HospitalSettings {
  hospital_name: string;
  ambulance_number: string;
  helpdesk_number: string;
  language: string;
}

export interface DoctorStatistics {
  doctor_id: string;
  doctor_name: string;
  waiting_count: number;
  with_count: number;
  done_count: number;
  removed_count: number;
  total_registered: number;
  latest_token: number;
}

export interface QueueStatistics {
  queue_date: string;
  total_registered: number;
  waiting_count: number;
  in_consultation_count: number;
  completed_count: number;
  removed_count: number;
  avg_wait_minutes: number;
  max_wait_minutes: number;
  per_doctor: DoctorStatistics[];
}

export interface AuthSession {
  token: string;
  role: UserRole;
  expires_at: number;
}

export type ConnectionState =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'offline'
  | 'unauthorized';

export interface QueueSnapshot {
  version: number;
  last_updated: number;
  server_time: number;
  queue_date: string;
  doctors: Doctor[];
  patients: Patient[];
  settings: HospitalSettings;
  statistics: QueueStatistics;
}

export interface SyncStatus {
  connectionState: ConnectionState;
  version: number;
  lastUpdated: number | null;
  lastSyncedAt: number | null;
  retryAttempt: number;
  errorMessage: string;
  serverTimeOffsetMs: number;
}

export interface ApiResponseBase {
  status: 'ok' | 'error';
  code: number;
  action?: string;
  error?: string;
  message?: string;
  duplicate?: boolean;
}

export interface GetQueueResponse extends ApiResponseBase {
  unchanged: boolean;
  version: number;
  last_updated: number;
  server_time: number;
  queue_date: string;
  doctors?: Doctor[];
  patients?: Patient[];
  settings?: HospitalSettings;
  statistics?: QueueStatistics;
}

export interface MutationResponse extends ApiResponseBase {
  version: number;
  last_updated: number;
  server_time: number;
  queue_date: string;
  patient?: Patient;
  called_patient?: Patient | null;
  completed_count?: number;
  affected_count?: number;
  patient_id?: string;
}

export interface AuthResponse extends ApiResponseBase {
  session?: AuthSession;
}

export interface TvPairCodeResponse extends ApiResponseBase {
  pair_code?: string;
  expires_in_seconds?: number;
  expires_at?: number;
}
