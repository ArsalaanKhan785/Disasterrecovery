import {
  ListObjectsV2Command,
  GetObjectCommand,
  PutObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3';
import { PRIMARY_BUCKET, BACKUP_BUCKET, sendS3 } from './s3Client.js';
import { drState, resetDrState } from './drState.js';

let recordCounter = 0;

/**
 * Custom error with an HTTP status code for clean API error responses.
 */
export class AppError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
  }
}

/**
 * Lists all object metadata entries in a bucket (supports pagination).
 * @param {string} bucket
 */
async function listBucketObjects(bucket) {
  const objects = [];
  let continuationToken;

  do {
    const response = await sendS3(
      new ListObjectsV2Command({
        Bucket: bucket,
        ContinuationToken: continuationToken,
      }),
      `Bucket=${bucket}`
    );
    if (response.Contents) {
      objects.push(...response.Contents);
    }
    continuationToken = response.IsTruncated
      ? response.NextContinuationToken
      : undefined;
  } while (continuationToken);

  return objects;
}

/**
 * Fetches and parses all JSON records stored in a bucket.
 * @param {string} bucket
 */
export async function getBucketContents(bucket) {
  const objects = await listBucketObjects(bucket);
  const records = [];

  for (const obj of objects) {
    const res = await sendS3(
      new GetObjectCommand({ Bucket: bucket, Key: obj.Key }),
      `Bucket=${bucket}, Key=${obj.Key}`
    );
    const bodyText = await res.Body.transformToString();
    let data;
    try {
      data = JSON.parse(bodyText);
    } catch {
      data = { raw: bodyText };
    }
    records.push({
      key: obj.Key,
      size: obj.Size,
      lastModified: obj.LastModified ? obj.LastModified.toISOString() : null,
      data,
    });
  }

  // Sort consistently by record key
  records.sort((a, b) => a.key.localeCompare(b.key));
  return records;
}

/**
 * Computes the next synthetic record ID (e.g. rec-001, rec-002, ...).
 */
async function nextRecordId() {
  const [primaryObjs, backupObjs] = await Promise.all([
    listBucketObjects(PRIMARY_BUCKET),
    listBucketObjects(BACKUP_BUCKET),
  ]);

  const allIds = [
    ...primaryObjs.map((o) => o.Key.replace(/\.json$/, '')),
    ...backupObjs.map((o) => o.Key.replace(/\.json$/, '')),
    ...drState.preFailureRecordIds,
  ];

  let maxNum = recordCounter;
  for (const id of allIds) {
    const match = /^rec-(\d+)$/.exec(id);
    if (match) {
      maxNum = Math.max(maxNum, Number(match[1]));
    }
  }
  recordCounter = maxNum + 1;
  return `rec-${String(recordCounter).padStart(3, '0')}`;
}

/**
 * Returns full dashboard status: both buckets, failure state, timestamps, and last restore report.
 */
export async function getStatus() {
  const [primaryRecords, backupRecords] = await Promise.all([
    getBucketContents(PRIMARY_BUCKET),
    getBucketContents(BACKUP_BUCKET),
  ]);

  // If server restarted after a backup existed, infer lastBackupAt from newest backup object
  if (!drState.lastBackupAt && backupRecords.length > 0) {
    const latest = backupRecords
      .map((r) => r.lastModified)
      .filter(Boolean)
      .sort()
      .pop();
    if (latest) {
      drState.lastBackupAt = latest;
    }
  }

  const downtimeSoFarMs =
    drState.failed && drState.failureStartedAt
      ? Date.now() - new Date(drState.failureStartedAt).getTime()
      : 0;

  return {
    failed: drState.failed,
    failureStartedAt: drState.failureStartedAt,
    downtimeSoFarMs,
    lastBackupAt: drState.lastBackupAt,
    preFailureRecordIds: drState.preFailureRecordIds,
    lastRestoreReport: drState.lastRestoreReport,
    buckets: {
      primary: {
        name: PRIMARY_BUCKET,
        count: primaryRecords.length,
        records: primaryRecords,
      },
      backup: {
        name: BACKUP_BUCKET,
        count: backupRecords.length,
        records: backupRecords,
      },
    },
  };
}

/**
 * Feature 1: Create a synthetic JSON record in dr-primary.
 * Blocked when primary storage is in simulated failure state.
 * @param {object} [payload]
 */
export async function createRecord(payload = {}) {
  if (drState.failed) {
    throw new AppError(
      'Cannot create record while primary storage is in simulated failure state. Restore from backup first.',
      503
    );
  }

  const id = payload.id?.trim() || (await nextRecordId());
  const key = `${id}.json`;

  const syntheticCategories = ['Ledger', 'Inventory', 'Telemetry', 'Order', 'Audit'];
  const index = Number(id.replace(/\D/g, '')) || 1;

  const record = {
    id,
    label: payload.label?.trim() || `Synthetic Record ${id}`,
    category:
      payload.category?.trim() ||
      syntheticCategories[(index - 1) % syntheticCategories.length],
    value:
      typeof payload.value === 'number' && !Number.isNaN(payload.value)
        ? payload.value
        : index * 100,
    synthetic: true,
    createdAt: new Date().toISOString(),
  };

  await sendS3(
    new PutObjectCommand({
      Bucket: PRIMARY_BUCKET,
      Key: key,
      Body: JSON.stringify(record, null, 2),
      ContentType: 'application/json',
    }),
    `Bucket=${PRIMARY_BUCKET}, Key=${key}`
  );

  return record;
}

/**
 * Feature 2: Take backup by copying all records from dr-primary to dr-backup
 * and saving the backup timestamp. Blocked during failure.
 */
export async function takeBackup() {
  if (drState.failed) {
    throw new AppError(
      'Cannot take backup while primary storage is in simulated failure state.',
      503
    );
  }

  const primaryObjects = await listBucketObjects(PRIMARY_BUCKET);
  if (primaryObjects.length === 0) {
    throw new AppError(
      'Cannot take backup: dr-primary is empty. Create at least one record first.',
      400
    );
  }

  // Remove stale backup objects that no longer exist in primary
  const primaryKeySet = new Set(primaryObjects.map((o) => o.Key));
  const existingBackupObjects = await listBucketObjects(BACKUP_BUCKET);
  for (const obj of existingBackupObjects) {
    if (!primaryKeySet.has(obj.Key)) {
      await sendS3(
        new DeleteObjectCommand({ Bucket: BACKUP_BUCKET, Key: obj.Key }),
        `Bucket=${BACKUP_BUCKET}, Key=${obj.Key} (prune stale)`
      );
    }
  }

  // Copy every primary object to dr-backup
  for (const obj of primaryObjects) {
    await sendS3(
      new CopyObjectCommand({
        Bucket: BACKUP_BUCKET,
        Key: obj.Key,
        CopySource: `${PRIMARY_BUCKET}/${encodeURIComponent(obj.Key)}`,
      }),
      `From=${PRIMARY_BUCKET}/${obj.Key} -> To=${BACKUP_BUCKET}/${obj.Key}`
    );
  }

  drState.lastBackupAt = new Date().toISOString();

  return {
    backupTimestamp: drState.lastBackupAt,
    backedUpCount: primaryObjects.length,
    backedUpIds: primaryObjects
      .map((o) => o.Key.replace(/\.json$/, ''))
      .sort(),
  };
}

/**
 * Feature 3: Simulate failure by remembering existing primary record IDs,
 * deleting all objects in dr-primary, and blocking create & backup.
 */
export async function simulateFailure() {
  if (drState.failed) {
    throw new AppError('System is already in simulated failure state.', 409);
  }

  const primaryObjects = await listBucketObjects(PRIMARY_BUCKET);
  const preFailureIds = primaryObjects
    .map((o) => o.Key.replace(/\.json$/, ''))
    .sort();

  // Wipe all objects in dr-primary to simulate primary storage loss
  for (const obj of primaryObjects) {
    await sendS3(
      new DeleteObjectCommand({ Bucket: PRIMARY_BUCKET, Key: obj.Key }),
      `Bucket=${PRIMARY_BUCKET}, Key=${obj.Key}`
    );
  }

  drState.failed = true;
  drState.failureStartedAt = new Date().toISOString();
  drState.preFailureRecordIds = preFailureIds;
  drState.lastRestoreReport = null;

  return {
    failed: true,
    failureStartedAt: drState.failureStartedAt,
    deletedCount: preFailureIds.length,
    rememberedRecordIds: preFailureIds,
  };
}

/**
 * Feature 4: Restore from dr-backup to dr-primary.
 * Reports restore duration, downtime since failure, and count & IDs of missing records.
 */
export async function restoreFromBackup() {
  const backupObjects = await listBucketObjects(BACKUP_BUCKET);
  if (backupObjects.length === 0) {
    throw new AppError(
      'Cannot restore: no backup found in dr-backup. Take a backup first.',
      400
    );
  }

  const restoreStartMs = Date.now();

  // Copy all backed-up objects back into dr-primary
  for (const obj of backupObjects) {
    await sendS3(
      new CopyObjectCommand({
        Bucket: PRIMARY_BUCKET,
        Key: obj.Key,
        CopySource: `${BACKUP_BUCKET}/${encodeURIComponent(obj.Key)}`,
      }),
      `From=${BACKUP_BUCKET}/${obj.Key} -> To=${PRIMARY_BUCKET}/${obj.Key}`
    );
  }

  const restoreEndMs = Date.now();
  const restoreDurationMs = restoreEndMs - restoreStartMs;
  const downtimeMs = drState.failureStartedAt
    ? restoreEndMs - new Date(drState.failureStartedAt).getTime()
    : 0;

  const recoveredIds = backupObjects
    .map((o) => o.Key.replace(/\.json$/, ''))
    .sort();
  const recoveredSet = new Set(recoveredIds);

  // Compare recovered IDs against IDs remembered right before failure
  const missingIds = drState.preFailureRecordIds
    .filter((id) => !recoveredSet.has(id))
    .sort();

  const report = {
    restoredAt: new Date(restoreEndMs).toISOString(),
    restoreDurationMs,
    downtimeMs,
    recoveredCount: recoveredIds.length,
    recoveredIds,
    missingCount: missingIds.length,
    missingIds,
  };

  // Clear failure state now that primary has been restored
  drState.failed = false;
  drState.failureStartedAt = null;
  drState.preFailureRecordIds = [];
  drState.lastRestoreReport = report;

  return report;
}

/**
 * Helper endpoint: deletes all objects from both buckets and resets state
 * so test scenarios can be re-run cleanly.
 */
export async function resetDemo() {
  const [primaryObjs, backupObjs] = await Promise.all([
    listBucketObjects(PRIMARY_BUCKET),
    listBucketObjects(BACKUP_BUCKET),
  ]);

  for (const obj of primaryObjs) {
    await sendS3(
      new DeleteObjectCommand({ Bucket: PRIMARY_BUCKET, Key: obj.Key }),
      `Bucket=${PRIMARY_BUCKET}, Key=${obj.Key}`
    );
  }

  for (const obj of backupObjs) {
    await sendS3(
      new DeleteObjectCommand({ Bucket: BACKUP_BUCKET, Key: obj.Key }),
      `Bucket=${BACKUP_BUCKET}, Key=${obj.Key}`
    );
  }

  recordCounter = 0;
  resetDrState();

  return { reset: true };
}
