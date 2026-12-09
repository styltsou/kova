// Mirrors src-tauri/src/dto/cloud.rs. No tokens ever reach the webview.

export type CloudProviderKind = "dropbox";

export interface CloudAccount {
  /** `<provider>:<provider account id>`. */
  id: string;
  provider: CloudProviderKind;
  displayName: string;
  email: string;
}

export interface CloudProvider {
  kind: CloudProviderKind;
  /** False in a build without an app key for this provider. */
  configured: boolean;
}

export interface CloudStatus {
  providers: CloudProvider[];
  accounts: CloudAccount[];
  signingIn: boolean;
}

export interface DisconnectOutcome {
  /** False when the provider couldn't be reached to revoke the sign-in. */
  revoked: boolean;
}
