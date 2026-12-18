export const cameraTitle = camera => {
  if (camera.river && !camera.name.includes(camera.river)) return `${camera.river} · ${camera.name}`;
  return camera.name;
};

export const cameraCaption = (camera, inDirectory) => {
  const parts = [camera.kind === 'river' ? 'River cam' : 'Fish cam', camera.format];
  if (inDirectory && camera.province) parts.push(camera.province);
  if (camera.approximate) parts.push('Approximate location');
  else if (camera.distanceKm === 0) parts.push('At station');
  else if (Number.isFinite(camera.distanceKm)) parts.push(`≈${camera.distanceKm} km from station`);
  return parts.join(' · ');
};
