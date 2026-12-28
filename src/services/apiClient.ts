import type {
  ApiResponseBase,
  AuthResponse,
  Doctor,
  GetQueueResponse,
  MutationResponse,
  PatientStatus,
  QueueStatistics,
  TvPairCodeResponse,
  UserRole,
} from '../types/queue';

export class ApiError extends Error {
  readonly code: number;
  readonly errorCode: string;
  readonly isNetworkError: boolean;
  readonly isAuthError: boolean;

  constructor(
    message: string,
    opts: {
      code?: number;
      errorCode?: string;
      isNetworkError?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'ApiError';
    this.code = opts.code ?? 500;
    this.errorCode = opts.errorCode ?? 'API_ERROR';
    this.isNetworkError = Boolean(opts.isNetworkError);
    this.isAuthError = this.code === 401 || this.code === 403;
  }
}

export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit
) => Promise<Response>;

export interface ApiClientConfig {
  scriptUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export function generateRequestId(prefix = 'req'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

export class QueueApiClient {
  private readonly scriptUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(config: ApiClientConfig = {}) {
    const envUrl =
      typeof import.meta !== 'undefined' && import.meta.env
        ? (import.meta.env.VITE_GOOGLE_SCRIPT_URL as string | undefined)
        : undefined;
    this.scriptUrl = (config.scriptUrl ?? envUrl ?? '').trim();
    this.fetchImpl =
      config.fetchImpl ??
      ((input: RequestInfo | URL, init?: RequestInit) =>
        globalThis.fetch(input, init));
    this.timeoutMs = config.timeoutMs ?? 12000;
  }

  isConfigured(): boolean {
    return (
      this.scriptUrl.length > 0 &&
      !this.scriptUrl.includes('YOUR_DEPLOYMENT_ID')
    );
  }

  getScriptUrl(): string {
    return this.scriptUrl;
  }

  private assertConfigured(): void {
    if (!this.isConfigured()) {
      throw new ApiError(
        'VITE_GOOGLE_SCRIPT_URL configured nahi hai. Deployment guide dekhein.',
        { code: 500, errorCode: 'NOT_CONFIGURED' }
      );
    }
  }

  private async requestJson<T extends { status?: string; code?: number; error?: string; message?: string }>(
    url: string,
    init: RequestInit,
    externalSignal?: AbortSignal
  ): Promise<T> {
    this.assertConfigured();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        clearTimeout(timer);
        throw new ApiError('Request aborted', {
          code: 0,
          errorCode: 'ABORTED',
          isNetworkError: true,
        });
      }
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    try {
      const response = await new Promise<Response>((resolve, reject) => {
        if (controller.signal.aborted) {
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
        this.fetchImpl(url, {
          ...init,
          signal: controller.signal,
          cache: 'no-store',
        }).then(
          (res) => {
            controller.signal.removeEventListener('abort', onAbort);
            resolve(res);
          },
          (err) => {
            controller.signal.removeEventListener('abort', onAbort);
            reject(err);
          }
        );
      });

      const text = await response.text();
      let data: T;
      try {
        data = JSON.parse(text) as T;
      } catch {
        throw new ApiError('Server se invalid response mila.', {
          code: response.status || 502,
          errorCode: 'INVALID_RESPONSE',
          isNetworkError: !response.ok,
        });
      }

      if (!response.ok || data.status === 'error') {
        throw new ApiError(
          data.message || 'Request failed.',
          {
            code: data.code ?? (response.status || 500),
            errorCode: data.error ?? 'API_ERROR',
          }
        );
      }

      return data;
    } catch (err) {
      if (err instanceof ApiError) {
        throw err;
      }
      const isAbort =
        err instanceof Error && err.name === 'AbortError';
      throw new ApiError(
        isAbort
          ? 'Server response timeout ho gaya. Internet check karein.'
          : 'Computer ya server se connection nahi ho raha. Internet check karein.',
        {
          code: 0,
          errorCode: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
          isNetworkError: true,
        }
      );
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  }

  async getQueue(params: {
    token: string;
    since?: number | null;
    full?: boolean;
    queueDate?: string;
    signal?: AbortSignal;
  }): Promise<GetQueueResponse> {
    const query = new URLSearchParams();
    query.set('action', 'getQueue');
    query.set('token', params.token);
    if (params.queueDate) {
      query.set('queue_date', params.queueDate);
    }
    if (params.full) {
      query.set('full', '1');
    } else if (params.since !== undefined && params.since !== null) {
      query.set('since', String(params.since));
    }
    query.set('_t', String(Date.now()));

    const sep = this.scriptUrl.includes('?') ? '&' : '?';
    return this.requestJson<GetQueueResponse>(
      `${this.scriptUrl}${sep}${query.toString()}`,
      { method: 'GET' },
      params.signal
    );
  }

  async getDoctors(params: {
    token: string;
    signal?: AbortSignal;
  }): Promise<ApiResponseBase & { doctors: Doctor[]; version: number; server_time: number }> {
    const query = new URLSearchParams({
      action: 'getDoctors',
      token: params.token,
      _t: String(Date.now()),
    });
    const sep = this.scriptUrl.includes('?') ? '&' : '?';
    return this.requestJson<ApiResponseBase & { doctors: Doctor[]; version: number; server_time: number }>(
      `${this.scriptUrl}${sep}${query.toString()}`,
      { method: 'GET' },
      params.signal
    );
  }

  async getStatistics(params: {
    token: string;
    queueDate?: string;
    signal?: AbortSignal;
  }): Promise<ApiResponseBase & { statistics: QueueStatistics; version: number; server_time: number }> {
    const query = new URLSearchParams({
      action: 'getStatistics',
      token: params.token,
      _t: String(Date.now()),
    });
    if (params.queueDate) {
      query.set('queue_date', params.queueDate);
    }
    const sep = this.scriptUrl.includes('?') ? '&' : '?';
    return this.requestJson<ApiResponseBase & { statistics: QueueStatistics; version: number; server_time: number }>(
      `${this.scriptUrl}${sep}${query.toString()}`,
      { method: 'GET' },
      params.signal
    );
  }

  private async postAction<T extends { status?: string; code?: number; error?: string; message?: string }>(
    action: string,
    payload: Record<string, unknown>
  ): Promise<T> {
    // Use text/plain to avoid CORS preflight OPTIONS requests on Google Apps Script Web Apps
    return this.requestJson<T>(this.scriptUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        action,
        ...payload,
      }),
    });
  }

  async login(passcode: string, role: UserRole): Promise<AuthResponse> {
    return this.postAction<AuthResponse>('login', { passcode, role });
  }

  async pairTv(pairCode: string): Promise<AuthResponse> {
    return this.postAction<AuthResponse>('pairTv', { pair_code: pairCode });
  }

  async verifySession(token: string): Promise<{
    status: 'ok';
    role: UserRole;
    expires_at: number;
    server_time: number;
  }> {
    return this.postAction('verifySession', { token });
  }

  async logout(token: string): Promise<void> {
    await this.postAction('logout', { token });
  }

  async createTvPairCode(token: string): Promise<TvPairCodeResponse> {
    return this.postAction<TvPairCodeResponse>('createTvPairCode', { token });
  }

  async addPatient(params: {
    token: string;
    patientName: string;
    doctorId: string;
    clientRequestId?: string;
  }): Promise<MutationResponse> {
    return this.postAction<MutationResponse>('addPatient', {
      token: params.token,
      patient_name: params.patientName,
      doctor_id: params.doctorId,
      client_request_id: params.clientRequestId ?? generateRequestId('add'),
    });
  }

  async updatePatient(params: {
    token: string;
    patientId: string;
    patientName?: string;
    doctorId?: string;
    status?: PatientStatus;
    clientRequestId?: string;
  }): Promise<MutationResponse> {
    return this.postAction<MutationResponse>('updatePatient', {
      token: params.token,
      patient_id: params.patientId,
      patient_name: params.patientName,
      doctor_id: params.doctorId,
      status: params.status,
      client_request_id: params.clientRequestId ?? generateRequestId('upd'),
    });
  }

  async callNext(params: {
    token: string;
    doctorId: string;
    patientId?: string;
    expectedCurrentId?: string | null;
    expectedNextId?: string | null;
    clientRequestId?: string;
  }): Promise<MutationResponse> {
    return this.postAction<MutationResponse>('callNext', {
      token: params.token,
      doctor_id: params.doctorId,
      patient_id: params.patientId,
      expected_current_id: params.expectedCurrentId,
      expected_next_id: params.expectedNextId,
      client_request_id: params.clientRequestId ?? generateRequestId('next'),
    });
  }

  async recallPatient(params: {
    token: string;
    doctorId: string;
    patientId?: string;
    clientRequestId?: string;
  }): Promise<MutationResponse> {
    return this.postAction<MutationResponse>('recallPatient', {
      token: params.token,
      doctor_id: params.doctorId,
      patient_id: params.patientId,
      client_request_id: params.clientRequestId ?? generateRequestId('rec'),
    });
  }

  async removePatient(params: {
    token: string;
    patientId: string;
    clientRequestId?: string;
  }): Promise<MutationResponse> {
    return this.postAction<MutationResponse>('removePatient', {
      token: params.token,
      patient_id: params.patientId,
      client_request_id: params.clientRequestId ?? generateRequestId('rem'),
    });
  }

  async resetQueue(params: {
    token: string;
    doctorId?: string;
    mode?: 'clear_active' | 'reset_all_today';
    clientRequestId?: string;
  }): Promise<MutationResponse> {
    return this.postAction<MutationResponse>('resetQueue', {
      token: params.token,
      doctor_id: params.doctorId,
      mode: params.mode ?? 'clear_active',
      client_request_id: params.clientRequestId ?? generateRequestId('rst'),
    });
  }
}
