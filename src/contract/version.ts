/** A SillyTavern version entry exposed by the launcher. */
export interface VersionItem {
  version: string;
  commit: string;
  date: string;
  isLatest?: boolean;
}

/** Local git tag record backing a version entry. */
export interface VersionTagRecord {
  commit: string;
  date: string;
  tag_name: string;
}
