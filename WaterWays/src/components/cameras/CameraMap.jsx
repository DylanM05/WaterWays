import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import 'leaflet.markercluster';
import 'leaflet.markercluster/dist/MarkerCluster.css';
import { VideoIcon } from '../icons/Icons';
import { displayTitle } from '../utility/names';
import { cameraCaption, cameraTitle } from './cameraLabels';
import './cameraMap.css';

// Leaflet treats string popup content as HTML. Use text nodes for all catalogue fields.
function cameraPopup(camera, captionText) {
  const link = document.createElement('a');
  link.href = camera.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const title = document.createElement('strong');
  title.textContent = cameraTitle(camera);
  const caption = document.createElement('span');
  caption.textContent = captionText;
  link.append(title, caption, 'Open camera ↗');
  return link;
}

const CameraMap = ({ station, cameras }) => {
  const container = useRef(null);
  const video = useRef(null);

  useEffect(() => {
    const map = L.map(container.current, { scrollWheelZoom: false, minZoom: 2, maxZoom: 19 });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19
    }).addTo(map);

    const bounds = L.latLngBounds([]);
    if (station) {
      const location = L.latLng(station.latitude, station.longitude);
      const label = document.createElement('strong');
      label.textContent = displayTitle(station.stationName || station.station_id);
      L.marker(location, {
        title: label.textContent,
        icon: L.divIcon({ className: 'gauge-dot', iconSize: [18, 18] })
      }).bindPopup(label).addTo(map);
      bounds.extend(location);
    }

    const cameraIcon = count => {
      const glyph = video.current.firstElementChild.cloneNode(true);
      const content = document.createElement('span');
      content.append(glyph);
      if (count) {
        content.append(String(count));
        content.setAttribute('aria-label', `Zoom in to ${count} cameras`);
      }
      return L.divIcon({
        className: count ? 'camera-cluster' : 'camera-pin',
        html: content,
        iconSize: count ? [56, 38] : [44, 44],
        // Keep a gauge visible under a camera at the same location.
        iconAnchor: count ? [28, 19] : [22, 52],
        popupAnchor: [0, -47]
      });
    };
    const pins = L.markerClusterGroup({
      maxClusterRadius: 48, showCoverageOnHover: false,
      iconCreateFunction: cluster => cameraIcon(cluster.getChildCount())
    });
    for (const camera of cameras || []) {
      if (!camera.url?.startsWith('https://') || !Number.isFinite(camera.latitude) || !Number.isFinite(camera.longitude)) continue;
      const location = L.latLng(camera.latitude, camera.longitude);
      const caption = cameraCaption(camera, !station);
      const marker = L.marker(location, {
        title: `${cameraTitle(camera)} · ${caption}`,
        icon: cameraIcon(), riseOnHover: true
      }).bindPopup(cameraPopup(camera, caption), { maxWidth: 230 });
      pins.addLayer(marker);
      bounds.extend(location);
    }
    if (bounds.isValid()) {
      map.fitBounds(bounds, { paddingTopLeft: [44, 68], paddingBottomRight: [44, 36], maxZoom: pins.getLayers().length ? 14 : 13 });
    } else {
      map.setView([55, -97], 3);
    }
    pins.addTo(map);

    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(container.current);
    return () => {
      observer.disconnect();
      map.remove();
    };
  }, [station, cameras]);

  return (
    <>
      <span hidden ref={video}><VideoIcon /></span>
      <div className="camera-map" role="region" aria-label={station ? 'Station location map' : 'Camera locations'} ref={container} />
    </>
  );
};

export default CameraMap;
