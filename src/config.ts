// All settings come from environment variables (set in docker-compose.yml).
function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export const config = {
  redisUrl: need("REDIS_URL"),
  databaseUrl: need("DATABASE_URL"),
  s3InternalUrl: need("S3_INTERNAL_URL"), // how containers reach storage
  s3PublicUrl: need("S3_PUBLIC_URL"),     // how your browser reaches storage
  s3AccessKey: need("S3_ACCESS_KEY"),
  s3SecretKey: need("S3_SECRET_KEY"),
  bucket: need("S3_BUCKET"),
  maxFileBytes: 5 * 1024 * 1024,
  uploadsPerMinute: Number(process.env.UPLOAD_RATE_LIMIT ?? 30), // API limit, per client address
  jobsPerSecond: Number(process.env.JOBS_PER_SECOND ?? 10),      // worker limit
  failRate: Number(process.env.FAIL_RATE ?? 0),                  // testing only: 0 to 1
  processDelayMs: Number(process.env.PROCESS_DELAY_MS ?? 0),     // testing only
  recoveryAfterSeconds: Number(process.env.RECOVERY_AFTER_SECONDS ?? 60),
};
