export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  OWNER_EMAIL?: string;
  OWNER_GITHUB_ID?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GITHUB_ORG?: string;
  GITHUB_APP_ID?: string;
  GITHUB_APP_INSTALLATION_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  OAUTH_STATE_SIGNING_KEY?: string;
  APP_ORIGIN?: string;
  PROVIDER_CREDENTIAL_ENCRYPTION_KEY?: string;
  AI_PROVIDER_EXECUTION_ENABLED?: string;
  AI_PROVIDER_KILL_SWITCH?: string;
  AI_PROVIDER_ALLOW_PAID?: string;
  TASK_EXECUTION_ENABLED?: string;
  TASK_MAINTENANCE_ENABLED?: string;
  AUTOMATION_SCHEDULER_ENABLED?: string;
  AUTOMATION_RUN_RECOVERY_ENABLED?: string;
  DATA_RETENTION_ENABLED?: string;
}

export interface AuthenticatedMember {
  id: string;
  email: string;
  displayName: string | null;
  organizationId: string;
  organizationName: string;
  role: "owner" | "admin" | "manager" | "member" | "viewer";
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    requestId: string;
  };
}
