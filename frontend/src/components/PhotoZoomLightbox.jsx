import React, { useEffect } from 'react';
import {
  X,
  ZoomIn,
  ZoomOut,
  Maximize2,
  RotateCcw,
  Download,
  Image as ImageIcon
} from 'lucide-react';
import { usePinchZoom } from '../hooks/usePinchZoom';
import './PhotoZoomLightbox.css';

export default function PhotoZoomLightbox({
  imageUrl,
  title = 'Inspection Photo',
  caption = '',
  uploadedBy = '',
  createdAt = '',
  onClose
}) {
  const zoom = usePinchZoom({ min: 1, max: 8 });
  const scale = zoom.view.scale;

  // Close on Escape
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const handleZoomIn = () => zoom.zoomBy(1.25);
  const handleZoomOut = () => zoom.zoomBy(0.8);
  const handleReset = zoom.reset;

  const handleDownload = async (e) => {
    e.stopPropagation();
    try {
      const res = await fetch(imageUrl);
      const blob = await res.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      const ext = imageUrl.split('.').pop().split('?')[0] || 'jpg';
      a.download = `blueprint-inspection-${Date.now()}.${ext}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(blobUrl);
    } catch (err) {
      // Fallback
      const a = document.createElement('a');
      a.href = imageUrl;
      a.download = 'inspection-photo.jpg';
      a.target = '_blank';
      a.click();
    }
  };

  return (
    <div className="photo-lightbox-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div className="photo-lightbox-modal" onClick={(e) => e.stopPropagation()}>
        {/* Header HUD */}
        <div className="photo-lightbox-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="photo-lightbox-badge">
              <ImageIcon size={15} color="var(--amber)" />
            </div>
            <div>
              <h3 className="photo-lightbox-title">{title}</h3>
              {caption && <p className="photo-lightbox-caption">{caption}</p>}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {/* Download Button */}
            <button
              className="photo-lightbox-btn primary"
              onClick={handleDownload}
              title="Download full quality photo"
            >
              <Download size={14} />
              <span>Download</span>
            </button>

            {/* Close Button */}
            <button
              type="button"
              className="photo-lightbox-btn ghost"
              onClick={onClose}
              aria-label="Close photo"
              title="Close (Esc)"
            >
              <X size={17} />
            </button>
          </div>
        </div>

        {/* Zoom & Pan Viewport */}
        <div className="photo-lightbox-viewport" {...zoom.bind}>
          <img
            src={imageUrl}
            alt={title}
            className="photo-lightbox-img"
            draggable={false}
            style={zoom.style}
          />
        </div>

        {/* Floating Zoom HUD Controls */}
        <div className="photo-lightbox-hud">
          <button type="button" className="photo-hud-btn" onClick={handleZoomOut} aria-label="Zoom out" title="Zoom out">
            <ZoomOut size={15} />
          </button>
          <span className="photo-hud-zoom-text">{Math.round(scale * 100)}%</span>
          <button type="button" className="photo-hud-btn" onClick={handleZoomIn} aria-label="Zoom in" title="Zoom in">
            <ZoomIn size={15} />
          </button>
          <div className="photo-hud-divider" />
          <button type="button" className="photo-hud-btn" onClick={handleReset} aria-label="Fit photo" title="Fit photo">
            <RotateCcw size={15} />
          </button>
          {uploadedBy && (
            <>
              <div className="photo-hud-divider" />
              <span className="photo-hud-meta">By {uploadedBy}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
