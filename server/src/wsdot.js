// WSDOT Traveler Information API: open highway incidents near Seattle, and the
// cameras closest to any call. Needs an access code, which WSDOT sends by
// email; it stays on this server and never reaches the app.
// Reuse terms: https://wsdot.wa.gov/about/policies/use-travel-information

import sources from './sources.cjs';

export const WSDOT_ID_PREFIX = 'wsdot|';
const API = 'https://wsdot.wa.gov/Traffic/api';
const CAMERA_REFRESH_MS = 6 * 3600e3;
const CAMERA_RETRY_MS = 10 * 60e3;

export class Wsdot {
  constructor({ accessCode, fetchImpl = fetch, timeoutMs = 20000, now = Date.now, log = console }) {
    Object.assign(this, { accessCode, fetchImpl, timeoutMs, now, log });
    this.cameras = [];
    this.nextCameras = 0;
  }

  async get(path) {
    const url = `${API}/${path}?${new URLSearchParams({ AccessCode: this.accessCode })}`;
    const res = await this.fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(this.timeoutMs) });
    if (res.status === 401) throw new Error('WSDOT rejected WSDOT_ACCESS_CODE');
    if (!res.ok) throw new Error(`WSDOT HTTP ${res.status}`);
    return res.json();
  }

  // Cameras rarely move, so the list is refreshed a few times a day. Losing it
  // costs pictures, not alerts.
  async refreshCameras() {
    if (this.now() < this.nextCameras) return;
    this.nextCameras = this.now() + CAMERA_REFRESH_MS;
    try {
      this.cameras = sources.normalizeCameras(await this.get('HighwayCameras/HighwayCamerasREST.svc/GetCamerasAsJson'));
    } catch (e) {
      this.nextCameras = this.now() + CAMERA_RETRY_MS;
      this.log.error?.('[wsdot] cameras unavailable:', e.message);
    }
  }

  async alerts() {
    const [raw] = await Promise.all([
      this.get('HighwayAlerts/HighwayAlertsREST.svc/GetAlertsAsJson'),
      this.refreshCameras()
    ]);
    return sources.normalizeWSDOT(raw);
  }
}
