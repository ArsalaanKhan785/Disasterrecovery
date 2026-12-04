import { useEffect, useState } from 'react';
import {
  fetchStatus,
  createRecord,
  takeBackup,
  simulateFailure,
  restoreFromBackup,
  resetDemo,
} from './api.js';

function formatDuration(ms) {
  if (ms == null) return '-';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s (${ms} ms)`;
}

function formatTime(iso) {
  if (!iso) return 'None';
  return new Date(iso).toLocaleString();
}

export default function App() {
  const [status, setStatus] = useState(null);
  const [labelInput, setLabelInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [liveDowntimeMs, setLiveDowntimeMs] = useState(0);

  async function refreshStatus() {
    try {
      const data = await fetchStatus();
      setStatus(data);
    } catch (err) {
      setErrorMsg(`Failed to load status: ${err.message}`);
    }
  }

  useEffect(() => {
    refreshStatus();
  }, []);

  // Live downtime counter while failure state is active
  useEffect(() => {
    if (!status?.failed || !status?.failureStartedAt) {
      setLiveDowntimeMs(0);
      return;
    }

    const updateTimer = () => {
      const elapsed = Date.now() - new Date(status.failureStartedAt).getTime();
      setLiveDowntimeMs(Math.max(0, elapsed));
    };

    updateTimer();
    const timer = setInterval(updateTimer, 250);
    return () => clearInterval(timer);
  }, [status?.failed, status?.failureStartedAt]);

  async function runAction(actionFn, successFormatter) {
    setLoading(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      const result = await actionFn();
      if (successFormatter) {
        setInfoMsg(successFormatter(result));
      }
      await refreshStatus();
    } catch (err) {
      setErrorMsg(err.message);
      await refreshStatus();
    } finally {
      setLoading(false);
    }
  }

  function handleCreateRecord(e) {
    e.preventDefault();
    const payload = labelInput.trim() ? { label: labelInput.trim() } : {};
    runAction(
      () => createRecord(payload),
      (res) => {
        setLabelInput('');
        return `Created synthetic record "${res.record.id}" in dr-primary.`;
      }
    );
  }

  function handleBackup() {
    runAction(
      () => takeBackup(),
      (res) =>
        `Backup complete: copied ${res.backedUpCount} record(s) to dr-backup at ${formatTime(
          res.backupTimestamp
        )}.`
    );
  }

  function handleSimulateFailure() {
    runAction(
      () => simulateFailure(),
      (res) =>
        `Failure simulated: wiped ${res.deletedCount} record(s) from dr-primary. Create and backup are now blocked.`
    );
  }

  function handleRestore() {
    runAction(
      () => restoreFromBackup(),
      (res) =>
        `Restore complete: recovered ${res.recoveredCount} record(s), missing ${res.missingCount} record(s).`
    );
  }

  function handleReset() {
    runAction(
      () => resetDemo(),
      () => 'Reset complete: cleared both buckets and DR state.'
    );
  }

  const primary = status?.buckets?.primary;
  const backup = status?.buckets?.backup;
  const restoreReport = status?.lastRestoreReport;

  return (
    <div className="page">
      <header className="header">
        <div>
          <h1>Disaster Recovery Prototype</h1>
          <p className="subtitle">
            Dashboard &rarr; Express API &rarr; Floci S3 (<code>dr-primary</code> &amp;{' '}
            <code>dr-backup</code>) — Synthetic Data Only
          </p>
        </div>

        <div className="status-badges">
          <span className={`badge ${status?.failed ? 'badge-danger' : 'badge-ok'}`}>
            {status?.failed ? 'FAILURE SIMULATED' : 'HEALTHY'}
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={refreshStatus}
            disabled={loading}
          >
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleReset}
            disabled={loading}
          >
            Reset All
          </button>
        </div>
      </header>

      {/* Live Failure Details Banner */}
      {status?.failed && (
        <section className="panel panel-danger">
          <h2>Primary Storage Failure Active</h2>
          <p>
            <strong>Failure Started:</strong> {formatTime(status.failureStartedAt)} |{' '}
            <strong>Current Downtime:</strong> {formatDuration(liveDowntimeMs)}
          </p>
          <p>
            <strong>Remembered Pre-Failure IDs ({status.preFailureRecordIds.length}):</strong>{' '}
            {status.preFailureRecordIds.length > 0
              ? status.preFailureRecordIds.join(', ')
              : 'None'}
          </p>
          <p className="hint">
            Create Record and Take Backup are blocked while primary is failed. Click{' '}
            <strong>Restore from Backup</strong> to recover.
          </p>
        </section>
      )}

      {/* Feedback / Error Alerts */}
      {errorMsg && (
        <div className="alert alert-error" role="alert">
          <strong>Error:</strong> {errorMsg}
        </div>
      )}
      {infoMsg && (
        <div className="alert alert-info" role="status">
          {infoMsg}
        </div>
      )}

      {/* Action Controls */}
      <section className="panel">
        <div className="controls-grid">
          <form className="create-form" onSubmit={handleCreateRecord}>
            <input
              type="text"
              placeholder="Optional synthetic label (auto-generated if blank)"
              value={labelInput}
              onChange={(e) => setLabelInput(e.target.value)}
              disabled={loading}
            />
            <button type="submit" className="btn btn-primary" disabled={loading}>
              1. Create Record
            </button>
          </form>

          <div className="action-buttons">
            <button
              type="button"
              className="btn btn-backup"
              onClick={handleBackup}
              disabled={loading}
            >
              2. Take Backup
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={handleSimulateFailure}
              disabled={loading}
            >
              3. Simulate Failure
            </button>
            <button
              type="button"
              className="btn btn-restore"
              onClick={handleRestore}
              disabled={loading}
            >
              4. Restore from Backup
            </button>
          </div>
        </div>

        <div className="meta-row">
          <span>
            <strong>Last Backup Timestamp:</strong> {formatTime(status?.lastBackupAt)}
          </span>
        </div>
      </section>

      {/* Restore Report */}
      {restoreReport && (
        <section className="panel panel-report">
          <h2>Last Restore Report</h2>
          <div className="metrics-grid">
            <div className="metric-card">
              <span className="metric-label">Restore Duration</span>
              <span className="metric-value">
                {formatDuration(restoreReport.restoreDurationMs)}
              </span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Downtime Since Failure</span>
              <span className="metric-value">
                {formatDuration(restoreReport.downtimeMs)}
              </span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Recovered Records</span>
              <span className="metric-value">{restoreReport.recoveredCount}</span>
            </div>
            <div className="metric-card">
              <span className="metric-label">Missing Records (RPO Loss)</span>
              <span
                className={`metric-value ${
                  restoreReport.missingCount > 0 ? 'text-danger' : 'text-ok'
                }`}
              >
                {restoreReport.missingCount}
              </span>
            </div>
          </div>
          <p className="missing-list">
            <strong>Missing Record IDs:</strong>{' '}
            {restoreReport.missingIds.length > 0
              ? restoreReport.missingIds.join(', ')
              : 'None (0 records lost)'}
          </p>
          <p className="missing-list">
            <strong>Recovered Record IDs:</strong>{' '}
            {restoreReport.recoveredIds.join(', ')}
          </p>
        </section>
      )}

      {/* Side-by-Side S3 Bucket Contents */}
      <section className="buckets-grid">
        <BucketPanel
          title="Primary Bucket (dr-primary)"
          bucket={primary}
          emptyText={
            status?.failed
              ? 'Primary bucket wiped due to simulated failure.'
              : 'No records in dr-primary.'
          }
        />
        <BucketPanel
          title="Backup Bucket (dr-backup)"
          bucket={backup}
          emptyText="No backup snapshots stored yet."
        />
      </section>
    </div>
  );
}

function BucketPanel({ title, bucket, emptyText }) {
  const records = bucket?.records || [];

  return (
    <div className="panel bucket-panel">
      <div className="bucket-header">
        <h2>{title}</h2>
        <span className="count-pill">{bucket?.count ?? 0} objects</span>
      </div>

      {records.length === 0 ? (
        <p className="empty-state">{emptyText}</p>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>ID</th>
                <th>Label</th>
                <th>Category</th>
                <th>Value</th>
                <th>Created At</th>
              </tr>
            </thead>
            <tbody>
              {records.map((item) => (
                <tr key={item.key}>
                  <td>
                    <code>{item.data?.id || item.key}</code>
                  </td>
                  <td>{item.data?.label || '-'}</td>
                  <td>{item.data?.category || '-'}</td>
                  <td>{item.data?.value ?? '-'}</td>
                  <td>{item.data?.createdAt ? formatTime(item.data.createdAt) : '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
