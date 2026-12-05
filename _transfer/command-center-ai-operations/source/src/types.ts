export interface Env {
  DB: D1Database;
  APP_NAME?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Base64url-encoded 32-byte AES-256 key stored only as a Worker secret. */
  PROVIDER_CREDENTIAL_ENCRYPTION_KEY?: string;
  /** GitHub App credentials; configure only as Worker secrets after owner approval. */
  GITHUB_APP_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  /** GitHub App slug used to construct the owner-authorized installation URL. */
  GITHUB_APP_SLUG?: string;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  notes: string;
  icon: string;
  color: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  kind: 'business' | 'project' | 'system';
  parent_id: string | null;
  status: 'active' | 'paused' | 'archived';
  shortcuts?: Shortcut[];
}

export interface Shortcut {
  id: string;
  project_id: string;
  title: string;
  url: string;
  category: string;
  description: string;
  environment: 'production' | 'staging' | 'development' | 'administration' | 'documentation' | 'other';
  provider: string;
  favorite: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface AccessIdentity {
  sub: string;
  email?: string;
  name?: string;
}
