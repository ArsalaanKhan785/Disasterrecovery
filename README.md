# Disaster Recovery (DR) Prototype

A lightweight Disaster Recovery prototype built with a **React (Vite)** dashboard and a **Node.js + Express** backend using **AWS SDK v3 (`@aws-sdk/client-s3`)** against a local **Floci** S3-compatible endpoint.

All records are synthetic JSON objects stored in S3 buckets `dr-primary` and `dr-backup`.

---

## Architecture & Data Flow

`React Dashboard (Vite)` -> `Express Backend API (/api/*)` -> `Floci S3 (http://localhost:4566)`

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full component and sequence diagrams.

```text
+-------------------+       HTTP /api/*       +------------------------+       AWS SDK v3 S3       +---------------------------+
| React Dashboard   | ----------------------> | Express Backend        | ------------------------> | Floci S3 (:4566)          |
| (Vite :5173)      | <---------------------- | (Node.js :3001)        | <------------------------ | - dr-primary              |
+-------------------+      JSON responses     | Logs every S3 call     |     forcePathStyle: true  | - dr-backup               |
                                              +------------------------+                           +---------------------------+
```

---

## S3 Configuration

Configured in `backend/src/s3Client.js`:
- **Endpoint**: `http://localhost:4566` (override with `S3_ENDPOINT`)
- **Region**: `us-east-1`
- **Credentials**: `accessKeyId: "test"`, `secretAccessKey: "test"`
- **Path Style**: `forcePathStyle: true`
- **Startup Buckets**: `dr-primary` and `dr-backup` are automatically checked/created on startup.
- **Console Logging**: Every S3 SDK call (`HeadBucketCommand`, `CreateBucketCommand`, `ListObjectsV2Command`, `GetObjectCommand`, `PutObjectCommand`, `CopyObjectCommand`, `DeleteObjectCommand`) is logged to the backend console with command name, target bucket/key, latency in ms, and outcome.

---

## Running Locally

### 1. Start Floci
Ensure Floci is running and reachable at `http://localhost:4566`.

For example, using Docker:
```bash
docker run -d -p 4566:4566 --name floci ghcr.io/hectorvent/floci:latest
```
*(Or start your local Floci binary/container on port `4566`.)*

### 2. Install & Start Backend
```bash
cd backend
npm install
npm start
```
The backend creates `dr-primary` and `dr-backup` on startup and listens on `http://localhost:3001`.

### 3. Install & Start Frontend
In a second terminal:
```bash
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173` in your browser. Vite proxies `/api` requests to `http://localhost:3001`.

---

## Features & API Endpoints

| Feature | Method & Path | Behavior |
|---|---|---|
| Dashboard Status | `GET /api/status` | Returns failure state, timestamps, restore report, and contents of `dr-primary` and `dr-backup`. |
| 1. Create Record | `POST /api/records` | Creates a synthetic JSON object (`rec-001.json`, etc.) in `dr-primary`. Returns `503` if in simulated failure. |
| 2. Take Backup | `POST /api/backup` | Copies all objects from `dr-primary` to `dr-backup` and saves the backup timestamp. Returns `503` if in simulated failure or `400` if `dr-primary` is empty. |
| 3. Simulate Failure | `POST /api/simulate-failure` | Remembers existing primary record IDs, deletes all objects in `dr-primary`, and blocks create/backup. |
| 4. Restore | `POST /api/restore` | Copies all objects from `dr-backup` to `dr-primary`. Returns restore duration (ms), downtime since failure (ms), recovered count/IDs, and missing count/IDs. Returns `400` if `dr-backup` is empty. |
| Reset Demo | `POST /api/reset` | Clears both buckets and resets in-memory DR state for clean re-testing. |

---

## Expected Test Walkthrough

1. Click **Reset All** (if needed) to start clean.
2. Click **1. Create Record** **5 times** -> `dr-primary` has `rec-001` through `rec-005` (5 objects).
3. Click **2. Take Backup** -> `dr-backup` receives 5 objects and `Last Backup Timestamp` is updated.
4. Click **1. Create Record** **3 more times** -> `dr-primary` now has 8 objects (`rec-001`..`rec-008`), while `dr-backup` still has 5 (`rec-001`..`rec-005`).
5. Click **3. Simulate Failure** -> `dr-primary` is wiped to 0 objects, status switches to `FAILURE SIMULATED`, downtime timer starts, and attempting **Create Record** or **Take Backup** returns an error (`503`).
6. Click **4. Restore from Backup** -> `dr-primary` is restored from `dr-backup`:
   - **Recovered**: `5` (`rec-001`..`rec-005`)
   - **Missing**: `3` (`rec-006`, `rec-007`, `rec-008`)
   - **Restore Duration** and **Downtime Since Failure** are displayed in the Restore Report.

### Error Cases to Verify
- **Restore without backup**: On a clean state (`dr-backup` empty), clicking **4. Restore from Backup** displays an error (`400`) and does not crash.
- **Create during failure**: While `FAILURE SIMULATED` is active, clicking **1. Create Record** displays an error (`503`) and creates no object.

---

## Automated Verification Test

The backend includes an automated end-to-end test (`backend/test/drScenario.test.js`) using an in-memory path-style S3 HTTP mock server:
```bash
cd backend
npm test
```

Record manual or automated test observations in [test-results-template.csv](./test-results-template.csv).



## Flow of Work
### 1. Restore without a backup
![Error](screenshots/01-error-no-backup.png)
### 2. Create 5 records
![Records](screenshots/02-records-created.png)
### 3. Take backup
![Backup](screenshots/03-backup.png)
### 4. Add 3 more records
![New records](screenshots/04-new-records.png)
### 5. Primary storage fails
![Failure](screenshots/05-failure.png)
### 6. Create is blocked
![Blocked](screenshots/06-create-blocked.png)
### 7. Restore and report data loss
![Restored](screenshots/07-restored.png)
### 8. S3 API call evidence
![Logs](screenshots/08-s3-logs.png)