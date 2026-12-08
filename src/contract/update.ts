/** Launcher update check result. */
export interface UpdateInfo {
  has_error: boolean;
  error_message: string | null;
  current_version: string;
  latest_version: string | null;
  has_update: boolean;
  is_dev_version: boolean;
}
