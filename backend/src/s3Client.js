import {
  S3Client,
  HeadBucketCommand,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';

export const PRIMARY_BUCKET = 'dr-primary';
export const BACKUP_BUCKET = 'dr-backup';

// Configure AWS SDK v3 S3 client for local Floci S3-compatible endpoint
export const s3Client = new S3Client({
  endpoint: process.env.S3_ENDPOINT || 'http://localhost:4566',
  region: process.env.AWS_REGION || 'us-east-1',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'test',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'test',
  },
  forcePathStyle: true,
});

/**
 * Sends an S3 command and logs every S3 call in the backend console.
 * @param {import('@aws-sdk/client-s3').Command} command - AWS SDK v3 S3 command
 * @param {string} [details] - Human-readable context for the console log
 * @returns {Promise<any>} S3 response
 */
export async function sendS3(command, details = '') {
  const commandName = command.constructor.name;
  const start = Date.now();
  const suffix = details ? ` | ${details}` : '';

  console.log(`[S3 CALL] -> ${commandName}${suffix}`);
  try {
    const response = await s3Client.send(command);
    const elapsedMs = Date.now() - start;
    console.log(`[S3 OK]   <- ${commandName} (${elapsedMs} ms)${suffix}`);
    return response;
  } catch (error) {
    const elapsedMs = Date.now() - start;
    console.error(
      `[S3 ERR]  <- ${commandName} (${elapsedMs} ms)${suffix} | ${error.name}: ${error.message}`
    );
    throw error;
  }
}

/**
 * Ensures a single S3 bucket exists; creates it if missing.
 * @param {string} bucketName
 */
async function ensureBucket(bucketName) {
  try {
    await sendS3(
      new HeadBucketCommand({ Bucket: bucketName }),
      `Bucket=${bucketName}`
    );
  } catch (error) {
    const statusCode = error?.$metadata?.httpStatusCode;
    const isMissing =
      statusCode === 404 ||
      error.name === 'NotFound' ||
      error.name === 'NoSuchBucket';

    if (!isMissing) {
      throw error;
    }

    try {
      await sendS3(
        new CreateBucketCommand({ Bucket: bucketName }),
        `Bucket=${bucketName}`
      );
    } catch (createError) {
      // Ignore if bucket was concurrently created or already owned
      if (
        createError.name !== 'BucketAlreadyOwnedByYou' &&
        createError.name !== 'BucketAlreadyExists'
      ) {
        throw createError;
      }
    }
  }
}

/**
 * Creates dr-primary and dr-backup buckets on backend startup.
 */
export async function ensureBucketsExist() {
  await ensureBucket(PRIMARY_BUCKET);
  await ensureBucket(BACKUP_BUCKET);
}
