import React from 'react';
import { ExternalLinkIcon, VideoIcon } from '../icons/Icons';
import { cameraTitle, cameraCaption } from './cameraLabels';
import './cameraLink.css';

const CameraLink = ({ camera, inDirectory = false }) => {
  if (!camera.url?.startsWith('https://')) return null;
  return (
    <a className="ww-card st-camera" href={camera.url} target="_blank" rel="noopener noreferrer">
      <VideoIcon />
      <span className="st-camera__text">
        <b>{inDirectory ? cameraTitle(camera) : camera.name}</b>
        <span>{cameraCaption(camera, inDirectory)}</span>
      </span>
      <ExternalLinkIcon />
      <span className="visually-hidden">Opens the camera provider’s website in a new tab</span>
    </a>
  );
};

export default CameraLink;
