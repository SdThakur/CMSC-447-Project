import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Download,
  FileText,
  FileSpreadsheet,
  Loader2,
  AlertCircle
} from 'lucide-react';
import { api } from '../services/api';
import { sheetMatchesBuildingAndFloor } from '../data/umbcBuildings';
import { useFocusTrap } from '../hooks/useFocusTrap';
import './ExportModal.css';

const EXPORT_OPTIONS = [
  {
    id: 'punch-report',
    title: 'PDF',
    ext: '.pdf',
    description: 'Summary report',
    icon: FileText,
    iconBg: 'var(--amber)',
    iconColor: '#FFFFFF',
  },
  {
    id: 'csv',
    title: 'CSV',
    ext: '.csv',
    description: 'Spreadsheet data',
    icon: FileSpreadsheet,
    iconBg: 'var(--ink)',
    iconColor: '#FFFFFF',
  },
];

export default function ExportModal({
  project,
  sheets = [],
  activeSheet = null,
  selectedBuildingId = null,
  selectedFloorId = null,
  onClose
}) {
  const resolveDefaultSheetId = () => {
    if (activeSheet?.id && sheets.some((s) => s.id === activeSheet.id)) {
      return activeSheet.id;
    }
    if (selectedBuildingId || selectedFloorId) {
      const matched = sheets.find((s) =>
        sheetMatchesBuildingAndFloor(s, selectedBuildingId, selectedFloorId)
      );
      if (matched?.id) return matched.id;
    }
    return sheets[0]?.id || 'all';
  };

  const [selectedSheetId, setSelectedSheetId] = useState(resolveDefaultSheetId);
  const [exportType, setExportType] = useState('punch-report');
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState(null);

  useEffect(() => {
    setSelectedSheetId(resolveDefaultSheetId());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSheet?.id, selectedBuildingId, selectedFloorId, sheets.length]);

  const panelRef = useRef(null);
  useFocusTrap(panelRef, true, { onEscape: () => { if (!isExporting) onClose(); } });

  const selectedOption = EXPORT_OPTIONS.find((opt) => opt.id === exportType) || EXPORT_OPTIONS[0];

  const handleTriggerExport = async () => {
    if (!project?.id) {
      setExportError('Choose a project before exporting.');
      return;
    }

    setIsExporting(true);
    setExportError(null);

    try {
      await api.exportProjectDeliverable({
        projectId: project.id,
        projectCode: project.code || 'PRJ',
        format: exportType,
        sheetId: selectedSheetId,
      });
      onClose();
    } catch (err) {
      setExportError(err.message || 'Couldn’t build the export. Check your connection and try again.');
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Export project deliverables"
      onClick={(e) => e.target === e.currentTarget && !isExporting && onClose()}
    >
      <div className="modal-card export-modal-card" ref={panelRef}>
        <div className="export-modal-header">
          <div className="export-modal-title-group">
            <div className="export-modal-badge">
              <Download size={16} aria-hidden="true" />
            </div>
            <div style={{ minWidth: 0 }}>
              <h3 className="export-modal-title">Export</h3>
              <div className="export-modal-subtitle">
                Current project: {project?.name || 'Active Project'} ({project?.code || 'PRJ'})
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isExporting}
            className="btn-icon export-modal-close"
            aria-label="Close export modal"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="export-modal-body">
          <div>
            <div className="export-section-label">Format</div>
            <div className="export-format-grid">
              {EXPORT_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const isSelected = exportType === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setExportType(opt.id)}
                    aria-pressed={isSelected}
                    className={`export-format-card ${isSelected ? 'is-selected' : ''}`}
                  >
                    <div className="export-format-card-top">
                      <div
                        className="export-format-icon"
                        style={{ backgroundColor: opt.iconBg, color: opt.iconColor }}
                      >
                        <Icon size={16} aria-hidden="true" />
                      </div>
                      <span className="export-format-ext">{opt.ext}</span>
                    </div>
                    <div>
                      <div className="export-format-title">{opt.title}</div>
                      <div className="export-format-desc">{opt.description}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {sheets.length > 0 && (
            <div>
              <label htmlFor="export-sheet-scope" className="export-section-label">
                Scope
              </label>
              <select
                id="export-sheet-scope"
                name="exportSheetScope"
                value={selectedSheetId}
                onChange={(e) => setSelectedSheetId(e.target.value)}
                className="input-field export-scope-select"
              >
                {sheets.map((s) => {
                  const floorLabel = [s.building_name, s.floor_level].filter(Boolean).join(' — ');
                  const isCurrent =
                    s.id === activeSheet?.id ||
                    ((selectedBuildingId || selectedFloorId) &&
                      sheetMatchesBuildingAndFloor(s, selectedBuildingId, selectedFloorId));
                  return (
                    <option key={s.id} value={s.id}>
                      {floorLabel || s.name || s.title}{isCurrent ? ' (Current)' : ''}
                    </option>
                  );
                })}
                <option value="all">
                  Current project · All sheets ({sheets.length})
                </option>
              </select>
            </div>
          )}

          {exportError && (
            <div role="alert" className="export-error-banner">
              <AlertCircle size={16} aria-hidden="true" />
              <span>{exportError}</span>
            </div>
          )}

          <button
            type="button"
            onClick={handleTriggerExport}
            disabled={isExporting}
            className="btn btn-primary export-submit-btn"
          >
            {isExporting ? (
              <>
                <Loader2 size={16} className="export-spinner" aria-hidden="true" />
                <span>Exporting…</span>
              </>
            ) : (
              <>
                <Download size={16} aria-hidden="true" />
                <span>Download {selectedOption.ext}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
