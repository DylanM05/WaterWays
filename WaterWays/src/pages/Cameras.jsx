import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronLeftIcon } from '../components/icons/Icons';
import { PROVINCES } from '../components/utility/names';
import useResource from '../components/utility/useResource';
import CameraMap from '../components/cameras/CameraMap';
import CameraLink from '../components/cameras/CameraLink';
import { cameraTitle } from '../components/cameras/cameraLabels';
import Spinner from '../components/spinners/Spinner';
import './styling/cameras.css';

const Cameras = () => {
  const { data, error } = useResource(`${import.meta.env.VITE_API_BASE_URL}/details/cameras`);
  const [province, setProvince] = useState('');
  const cameras = useMemo(() => Array.isArray(data) ? data
    .filter(site => !province || site.province === province)
    .sort((a, b) => cameraTitle(a).localeCompare(cameraTitle(b))) : [], [data, province]);

  return (
    <div className="page cameras">
      <Link to="/" className="cameras__back"><ChevronLeftIcon />Explore</Link>
      <h1 className="disp">River &amp; fish cameras</h1>
      {error ? <p role="alert">Couldn’t load the cameras. Try refreshing the page.</p>
        : !data ? <Spinner />
          : cameras.length === 0 ? <p>No cameras available.</p> : (
            <>
              <div className="cameras__tools">
                <select className="ww-btn" aria-label="Province or territory" value={province} onChange={event => setProvince(event.target.value)}>
                  <option value="">All of Canada</option>
                  {PROVINCES.filter(place => data.some(site => site.province === place.code)).map(place => (
                    <option key={place.code} value={place.code}>{place.name}</option>
                  ))}
                </select>
                <span role="status">{cameras.length} {cameras.length === 1 ? 'camera' : 'cameras'}</span>
              </div>
              <div className="ww-card cameras__map">
                <CameraMap cameras={cameras} />
              </div>
              <div className="cameras__list">
                {cameras.map(camera => <CameraLink key={camera.url} camera={camera} inDirectory />)}
              </div>
            </>
          )}
    </div>
  );
};

export default Cameras;
