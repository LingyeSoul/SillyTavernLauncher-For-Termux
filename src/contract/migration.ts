/** Full SillyTavern installation record found by the migration scanner. */
export interface STInstallation {
  path: string;
  version: string;
  size: number;
  hasGit: boolean;
  gitBranch: string;
  gitCommit: string;
  hasData: boolean;
  dataSize: number;
  hasConfig: boolean;
  isValid: boolean;
  installType: string;
  lastModified: number;
}
