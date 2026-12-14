export const WORKER_HEARTBEAT_COLLECTION = "serviceHeartbeats";
export const WORKER_HEARTBEAT_ID = "worker";
export const WORKER_POLL_INTERVAL_MS = 4_000;
export const WORKER_HEARTBEAT_TIMEOUT_MS = 20_000;

export interface WorkerHeartbeat {
  _id: typeof WORKER_HEARTBEAT_ID;
  lastHeartbeatAt: Date;
  lastPollFailed: boolean;
}
