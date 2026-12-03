export interface WorkerConfig {
  supabaseUrl: string;
  serviceRoleKey: string;
  workerId: string;
  pollIntervalMs: number;
  leaseSeconds: number;
}

export interface AutopilotJob {
  job_id: string;
  job_type: string;
  payload: Record<string, unknown>;
}

export declare function readWorkerConfig(
  env?: Readonly<Record<string, string | undefined>>,
): WorkerConfig;

export declare function createRpcClient(options: {
  supabaseUrl: string;
  serviceRoleKey: string;
  fetchImpl?: typeof fetch;
}): (functionName: string, body: Record<string, unknown>) => Promise<unknown>;

export declare function createJobHandler(): (job: AutopilotJob) => Promise<Record<string, string>>;

export declare function parseClaimResponse(value: unknown): AutopilotJob | null;

export declare function runWorker(
  config: WorkerConfig,
  options?: { fetchImpl?: typeof fetch; signal?: AbortSignal },
): Promise<void>;
