export interface Env {
  FIREBASE_PROJECT_ID: string;
  FIREBASE_SERVICE_ACCOUNT: string;
  ALLOWED_ORIGINS?: string;
  ENVIRONMENT?: string;
  REDIS_REST_URL?: string;
  REDIS_REST_TOKEN?: string;
  REDIS_KEY_PREFIX?: string;
}
