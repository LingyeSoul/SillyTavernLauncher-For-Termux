/** Runtime state of the data sync server. */
export interface SyncStatus {
  running: boolean;
  configEnabled: boolean;
  consistent: boolean;
  port: number;
  host: string;
  external: boolean;
  shareUrl?: string;
  localShareUrl?: string;
}
