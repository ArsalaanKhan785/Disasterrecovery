import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

/**
 * Minimal in-memory path-style S3 mock HTTP server used exclusively for automated tests.
 * Allows testing the real AWS SDK v3 S3Client + Express API without requiring Floci running.
 */
function startMockS3Server() {
  const buckets = new Map();

  function escapeXml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const parts = url.pathname.replace(/^\/+/, '').split('/');
    const bucket = parts[0] ? decodeURIComponent(parts[0]) : '';
    const key = parts.slice(1).map(decodeURIComponent).join('/');

    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');

      // Bucket-level operations
      if (!key) {
        if (req.method === 'HEAD') {
          if (!buckets.has(bucket)) {
            res.writeHead(404);
            return res.end();
          }
          res.writeHead(200);
          return res.end();
        }

        if (req.method === 'PUT') {
          if (!buckets.has(bucket)) {
            buckets.set(bucket, new Map());
          }
          res.writeHead(200);
          return res.end();
        }

        if (req.method === 'GET') {
          if (!buckets.has(bucket)) {
            res.writeHead(404, { 'Content-Type': 'application/xml' });
            return res.end('<Error><Code>NoSuchBucket</Code></Error>');
          }
          const store = buckets.get(bucket);
          const contentsXml = Array.from(store.entries())
            .map(
              ([k, obj]) =>
                `<Contents><Key>${escapeXml(k)}</Key><LastModified>${obj.lastModified}</LastModified><Size>${Buffer.byteLength(obj.body)}</Size></Contents>`
            )
            .join('');

          const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <Name>${escapeXml(bucket)}</Name>
  <KeyCount>${store.size}</KeyCount>
  <IsTruncated>false</IsTruncated>
  ${contentsXml}
</ListBucketResult>`;
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          return res.end(xml);
        }
      }

      // Object-level operations
      if (!buckets.has(bucket)) {
        res.writeHead(404, { 'Content-Type': 'application/xml' });
        return res.end('<Error><Code>NoSuchBucket</Code></Error>');
      }
      const store = buckets.get(bucket);

      if (req.method === 'PUT') {
        const copySource = req.headers['x-amz-copy-source'];
        if (copySource) {
          const decoded = decodeURIComponent(String(copySource)).replace(/^\/+/, '');
          const slashIdx = decoded.indexOf('/');
          const srcBucket = decoded.slice(0, slashIdx);
          const srcKey = decoded.slice(slashIdx + 1);
          const srcObj = buckets.get(srcBucket)?.get(srcKey);
          if (!srcObj) {
            res.writeHead(404, { 'Content-Type': 'application/xml' });
            return res.end('<Error><Code>NoSuchKey</Code></Error>');
          }
          const now = new Date().toISOString();
          store.set(key, { body: srcObj.body, lastModified: now });
          res.writeHead(200, { 'Content-Type': 'application/xml' });
          return res.end(
            `<CopyObjectResult><LastModified>${now}</LastModified></CopyObjectResult>`
          );
        }

        store.set(key, {
          body,
          lastModified: new Date().toISOString(),
        });
        res.writeHead(200);
        return res.end();
      }

      if (req.method === 'GET') {
        const obj = store.get(key);
        if (!obj) {
          res.writeHead(404, { 'Content-Type': 'application/xml' });
          return res.end('<Error><Code>NoSuchKey</Code></Error>');
        }
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Last-Modified': new Date(obj.lastModified).toUTCString(),
        });
        return res.end(obj.body);
      }

      if (req.method === 'DELETE') {
        store.delete(key);
        res.writeHead(204);
        return res.end();
      }

      res.writeHead(405);
      res.end();
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, endpoint: `http://127.0.0.1:${port}` });
    });
  });
}

test('Expected DR test: 5 records -> backup -> 3 more -> fail -> restore => 5 recovered, 3 missing', async () => {
  const mockS3 = await startMockS3Server();
  process.env.S3_ENDPOINT = mockS3.endpoint;

  const { ensureBucketsExist } = await import('../src/s3Client.js');
  const { createApp } = await import('../src/server.js');

  await ensureBucketsExist();
  const app = createApp();
  const apiServer = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${apiServer.address().port}`;

  try {
    // Error handling check: restore without backup
    const noBackupRes = await fetch(`${baseUrl}/api/restore`, { method: 'POST' });
    assert.equal(noBackupRes.status, 400);

    // 1. Create 5 synthetic records
    for (let i = 1; i <= 5; i++) {
      const res = await fetch(`${baseUrl}/api/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: `Initial Record ${i}` }),
      });
      assert.equal(res.status, 201);
    }

    // 2. Take backup
    const backupRes = await fetch(`${baseUrl}/api/backup`, { method: 'POST' });
    assert.equal(backupRes.status, 200);
    const backupData = await backupRes.json();
    assert.equal(backupData.backedUpCount, 5);
    assert.ok(backupData.backupTimestamp);

    // 3. Create 3 more records after backup
    for (let i = 6; i <= 8; i++) {
      const res = await fetch(`${baseUrl}/api/records`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: `Post-Backup Record ${i}` }),
      });
      assert.equal(res.status, 201);
    }

    let statusRes = await fetch(`${baseUrl}/api/status`);
    let status = await statusRes.json();
    assert.equal(status.buckets.primary.count, 8);
    assert.equal(status.buckets.backup.count, 5);

    // 4. Simulate failure
    const failRes = await fetch(`${baseUrl}/api/simulate-failure`, {
      method: 'POST',
    });
    assert.equal(failRes.status, 200);
    const failData = await failRes.json();
    assert.equal(failData.failed, true);
    assert.equal(failData.deletedCount, 8);

    // Error handling check: create and backup blocked during failure
    const blockedCreate = await fetch(`${baseUrl}/api/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Should Fail' }),
    });
    assert.equal(blockedCreate.status, 503);

    const blockedBackup = await fetch(`${baseUrl}/api/backup`, {
      method: 'POST',
    });
    assert.equal(blockedBackup.status, 503);

    // 5. Restore from backup
    const restoreRes = await fetch(`${baseUrl}/api/restore`, { method: 'POST' });
    assert.equal(restoreRes.status, 200);
    const report = await restoreRes.json();

    assert.equal(report.recoveredCount, 5);
    assert.equal(report.missingCount, 3);
    assert.deepEqual(report.missingIds, ['rec-006', 'rec-007', 'rec-008']);
    assert.ok(report.restoreDurationMs >= 0);
    assert.ok(report.downtimeMs >= 0);

    // Verify status is healthy again
    statusRes = await fetch(`${baseUrl}/api/status`);
    status = await statusRes.json();
    assert.equal(status.failed, false);
    assert.equal(status.buckets.primary.count, 5);
    assert.equal(status.buckets.backup.count, 5);
  } finally {
    apiServer.close();
    mockS3.server.close();
  }
});
