# Architecture Diagram

## Component Architecture

```mermaid
flowchart LR
    User["User Browser"] --> UI["React Dashboard (Vite :5173)"]
    UI -->|"/api/* (Vite Proxy)"| API["Express Server (:3001)"]
    API --> Service["DR Service (drService.js)"]
    Service --> State["In-Memory DR State (drState.js)"]
    Service --> S3Wrap["Logged S3 Wrapper (s3Client.js)"]
    S3Wrap -->|"Console Logs Every S3 Call"| Console["Backend Console"]
    S3Wrap -->|"AWS SDK v3 (forcePathStyle: true)"| Floci["Floci S3 Endpoint (:4566)"]
    Floci --> Primary[("Bucket: dr-primary")]
    Floci --> Backup[("Bucket: dr-backup")]
```

## Disaster Recovery Test Sequence (5 -> Backup -> 3 -> Fail -> Restore)

```mermaid
sequenceDiagram
    actor User
    participant Dashboard as React Dashboard
    participant Backend as Express Backend
    participant Primary as S3: dr-primary
    participant Backup as S3: dr-backup

    User->>Dashboard: Create 5 synthetic records
    Dashboard->>Backend: POST /api/records (x5)
    Backend->>Primary: PutObject rec-001..rec-005

    User->>Dashboard: Take Backup
    Dashboard->>Backend: POST /api/backup
    Backend->>Primary: ListObjectsV2
    Backend->>Backup: CopyObject rec-001..rec-005
    Note over Backend: Saves lastBackupAt timestamp

    User->>Dashboard: Create 3 more records
    Dashboard->>Backend: POST /api/records (x3)
    Backend->>Primary: PutObject rec-006..rec-008

    User->>Dashboard: Simulate Failure
    Dashboard->>Backend: POST /api/simulate-failure
    Backend->>Primary: ListObjectsV2 (remembers rec-001..rec-008)
    Backend->>Primary: DeleteObject rec-001..rec-008
    Note over Backend: failed=true, blocks Create & Backup (HTTP 503)

    User->>Dashboard: Restore from Backup
    Dashboard->>Backend: POST /api/restore
    Backend->>Backup: ListObjectsV2 (finds rec-001..rec-005)
    Backend->>Primary: CopyObject rec-001..rec-005
    Backend-->>Dashboard: 5 recovered, 3 missing (rec-006..rec-008), duration & downtime
```
