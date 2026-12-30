// What GET /feed.json returns. Fire calls go out as open-data style rows, so
// the app reads them with the same rules (sources.js) as the city's own feed.

import sources from './sources.cjs';

export function feedBody(latest, cameras = []) {
  if (!latest.sfd && !latest.wsdot) return null;
  const near = p => sources.camerasNear(p, cameras).map(({ title, image, owner }) => ({ title, image, owner }));
  const withCameras = (item, point) => {
    const found = near(point);
    return found.length ? { ...item, cameras: found } : item;
  };
  return {
    sfd: latest.sfd && {
      at: latest.sfd.at,
      livePage: !!latest.sfd.livePage,
      rows: latest.sfd.rows.map(r => withCameras({
        incident_number: r.incident_number, type: r.type, address: r.address, datetime: r.datetime,
        latitude: r.latitude, longitude: r.longitude, units: r.units, active: r.active
      }, Number(r.latitude) ? { lat: Number(r.latitude), lng: Number(r.longitude) } : null))
    },
    wsdot: latest.wsdot && {
      at: latest.wsdot.at,
      incidents: latest.wsdot.incidents.map(i => withCameras(i, i))
    }
  };
}
