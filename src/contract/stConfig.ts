/** Full state read from SillyTavern config.yaml. */
export interface StConfigState {
  listen: boolean;
  port: number;
  hostWhitelistEnabled: boolean;
  hostWhitelistScan: boolean;
  hostWhitelistHosts: string[];
  whitelistMode: boolean;
  enableForwardedWhitelist: boolean;
  whitelistIps: string[];
  unifiedWhitelist: boolean;
}
