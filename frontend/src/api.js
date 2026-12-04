/**
 * Thin API client talking only to the Express backend (/api/*).
 * Flow: Dashboard -> Backend API -> Floci S3.
 */
async function request(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `Request failed with status ${response.status}`);
  }
  return data;
}

export function fetchStatus() {
  return request('/api/status');
}

export function createRecord(payload = {}) {
  return request('/api/records', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function takeBackup() {
  return request('/api/backup', { method: 'POST' });
}

export function simulateFailure() {
  return request('/api/simulate-failure', { method: 'POST' });
}

export function restoreFromBackup() {
  return request('/api/restore', { method: 'POST' });
}

export function resetDemo() {
  return request('/api/reset', { method: 'POST' });
}
