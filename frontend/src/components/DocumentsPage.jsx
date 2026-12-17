import { formatBytes, fileKind, sheetDisplayName, sheetSizeLabel } from '../utils/documentFormat';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  FileText,
  FileSpreadsheet,
  FileImage,
  FileCode,
  Search,
  Download,
  Eye,
  Layers,
  FileCheck,
  Clock,
  Upload,
  Trash2,
  Loader2,
  ExternalLink,
  X,
  AlertCircle,
  FolderOpen,
} from 'lucide-react';
import { api } from '../services/api';
import './DocumentsPage.css';

const FOLDERS = [
  'All',
  'Drawing Sets',
  'RFIs',
  'Submittals',
  'Specifications',
  'Closeout',
  'General',
];

const CATEGORY_BADGE_MAP = {
  'Drawing Sets': 'documents-category-badge--drawing-sets',
  RFIs: 'documents-category-badge--rfis',
  Submittals: 'documents-category-badge--submittals',
  Specifications: 'documents-category-badge--specifications',
  Closeout: 'documents-category-badge--closeout',
};

const DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

function formatSheetSubtitle(sheet) {
  const file = String(sheet.file_name || sheet.file_path || '').split(/[\/]/).pop();
  return [file, sheet.version].filter(Boolean).join(' · ') || 'Drawing sheet';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatUploaderName(rawUploader, explicitName, fallback = 'Field User') {
  const cleanExplicit = String(explicitName || '').trim();
  if (cleanExplicit) return cleanExplicit;
  const cleanRaw = String(rawUploader || '').trim();
  if (!cleanRaw || UUID_RE.test(cleanRaw)) return fallback;
  return cleanRaw;
}

function formatDocumentDate(value) {
  if (!value) return 'Recent';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Recent';
  return DATE_FORMATTER.format(parsed);
}

const KIND_VISUAL = {
  pdf: { Icon: FileText, badgeClass: 'documents-file-badge--pdf', label: 'PDF' },
  image: { Icon: FileImage, badgeClass: 'documents-file-badge--image', label: 'Image' },
  spreadsheet: { Icon: FileSpreadsheet, badgeClass: 'documents-file-badge--sheet-data', label: 'Spreadsheet' },
  cad: { Icon: FileCode, badgeClass: 'documents-file-badge--cad', label: 'CAD file' },
  other: { Icon: FileText, badgeClass: '', label: 'File' },
};

/** Icon follows the real file type, for documents and drawing sheets alike. */
function getFileVisual(doc) {
  const source = doc._kind === 'sheet'
    ? (doc._sheet?.file_name || doc._sheet?.file_path)
    : (doc.file_name || doc.name || doc.file_type);
  let kind = fileKind(source);
  if (kind === 'other' && doc.file_type) kind = fileKind(doc.file_type);
  if (kind === 'other' && doc._kind === 'sheet') kind = 'pdf';
  return KIND_VISUAL[kind];
}

export default function DocumentsPage({
  projectId = '',
  documents: propDocuments = null,
  sheets = [],
  onDocumentsChange,
  canManageDocuments,
  onNavigateBlueprintWithSheet,
  onUploadBlueprint,
}) {
  const canEdit = canManageDocuments !== undefined ? Boolean(canManageDocuments) : Boolean(onUploadBlueprint);

  const [documents, setDocuments] = useState(() => (Array.isArray(propDocuments) ? propDocuments : []));
  const [isLoading, setIsLoading] = useState(!Array.isArray(propDocuments));
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [activeFolder, setActiveFolder] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [docName, setDocName] = useState('');
  const [docCategory, setDocCategory] = useState('Drawing Sets');
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [busyDocId, setBusyDocId] = useState(null);

  const fileInputRef = useRef(null);
  const titleInputRef = useRef(null);

  useEffect(() => {
    if (Array.isArray(propDocuments)) {
      setDocuments(propDocuments);
    }
  }, [propDocuments]);

  // Close upload modal on Escape and move initial focus into title input
  useEffect(() => {
    if (!isUploadModalOpen) return undefined;
    const rafId = window.requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !isUploading) {
        setIsUploadModalOpen(false);
        setSelectedFile(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isUploadModalOpen, isUploading]);

  const updateDocList = (updater) => {
    setDocuments((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      if (onDocumentsChange) {
        queueMicrotask(() => onDocumentsChange(next));
      }
      return next;
    });
  };

  // Load project-scoped documents from backend database
  useEffect(() => {
    if (!projectId) {
      setDocuments([]);
      setIsLoading(false);
      return undefined;
    }
    let active = true;
    async function loadDocuments() {
      setIsLoading(true);
      try {
        const data = await api.getDocuments({ project_id: projectId });
        if (!active) return;
        if (Array.isArray(data)) {
          updateDocList(data);
        }
      } catch (err) {
        if (active) console.warn('Could not load documents from backend database:', err);
      } finally {
        if (active) setIsLoading(false);
      }
    }
    loadDocuments();
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const closeUploadModal = () => {
    if (isUploading) return;
    setIsUploadModalOpen(false);
    setSelectedFile(null);
    setUploadError('');
  };

  const handleFileSelected = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedFile(file);
    setDocName(file.name.replace(/\.[^.]+$/, ''));
    setUploadError('');
    setIsUploadModalOpen(true);
    e.target.value = '';
  };

  const handleUploadSubmit = async (e) => {
    e.preventDefault();
    if (!selectedFile) return;
    if (!projectId) {
      setUploadError('Select a project before uploading a document.');
      return;
    }

    setIsUploading(true);
    setUploadError('');
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('name', docName.trim() || selectedFile.name);
      formData.append('category', docCategory);
      formData.append('project_id', projectId);

      const created = await api.uploadDocument(formData);
      updateDocList((prev) => [created, ...prev.filter((d) => d.id !== created?.id)]);
      setIsUploadModalOpen(false);
      setSelectedFile(null);
      setDocName('');
    } catch (err) {
      setUploadError(err.message || 'Failed to upload document');
    } finally {
      setIsUploading(false);
    }
  };

  const handleConfirmDelete = async (docId) => {
    setActionError('');
    setBusyDocId(docId);
    try {
      await api.deleteDocument(docId);
      updateDocList((prev) => prev.filter((d) => d.id !== docId));
      setConfirmDeleteId(null);
    } catch (err) {
      setActionError(err.message || 'Failed to delete document');
    } finally {
      setBusyDocId(null);
    }
  };

  const handleFileAction = async (doc, download) => {
    setActionError('');
    setBusyDocId(doc.id);
    try {
      await api.openOrDownloadDocument(doc, { download });
    } catch (err) {
      setActionError(err.message || 'Could not retrieve document file');
    } finally {
      setBusyDocId(null);
    }
  };

  // Merge uploaded project Drawing Sheets alongside Documents so Drawing Sets stay connected
  const combinedItems = useMemo(() => {
    const docItems = documents.map((d) => ({
      ...d,
      _kind: 'document',
      uploaderLabel: formatUploaderName(d.uploaded_by, d.uploaded_by_name, 'Field User'),
    }));
    const sheetItems = (sheets || []).map((s) => ({
      id: `sheet-${s.id}`,
      _sheet: s,
      _kind: 'sheet',
      name: sheetDisplayName(s),
      file_name: formatSheetSubtitle(s),
      category: 'Drawing Sets',
      uploaded_by: formatUploaderName(s.uploaded_by, s.uploaded_by_name, 'CAD Team'),
      uploaderLabel: formatUploaderName(s.uploaded_by, s.uploaded_by_name, 'CAD Team'),
      created_at: s.created_at,
      sizeLabel: sheetSizeLabel(s),
    }));
    return [...docItems, ...sheetItems];
  }, [documents, sheets]);

  const folderCounts = useMemo(() => {
    const counts = { All: combinedItems.length };
    for (const item of combinedItems) {
      const cat = item.category || 'General';
      counts[cat] = (counts[cat] || 0) + 1;
    }
    return counts;
  }, [combinedItems]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return combinedItems.filter((item) => {
      if (activeFolder !== 'All' && (item.category || 'General') !== activeFolder) return false;
      if (q) {
        return (
          (item.name || '').toLowerCase().includes(q) ||
          (item.file_name || '').toLowerCase().includes(q) ||
          (item.uploaderLabel || item.uploaded_by || '').toLowerCase().includes(q) ||
          (item.category || '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [combinedItems, activeFolder, searchQuery]);

  const isFiltered = activeFolder !== 'All' || searchQuery.trim().length > 0;
  const totalDocsCount = combinedItems.length;
  const rfisCount = documents.filter((d) => d.category === 'RFIs').length;
  const submittalsCount = documents.filter((d) => d.category === 'Submittals').length;
  const drawingSetsCount = combinedItems.filter((d) => d.category === 'Drawing Sets').length;

  const ledgerStats = [
    { label: 'Total Documents', value: totalDocsCount, Icon: FileText, dotClass: 'documents-ledger__dot--amber' },
    { label: 'RFIs Filed', value: rfisCount, Icon: Clock, dotClass: 'documents-ledger__dot--review' },
    { label: 'Submittals Filed', value: submittalsCount, Icon: FileCheck, dotClass: 'documents-ledger__dot--resolved' },
    { label: 'Drawing Sets', value: drawingSetsCount, Icon: Layers, dotClass: 'documents-ledger__dot--info' },
  ];

  const handleResetFilters = () => {
    setActiveFolder('All');
    setSearchQuery('');
  };

  return (
    <div className="page-container documents-page">
      {canEdit && (
        <input
          type="file"
          ref={fileInputRef}
          style={{ display: 'none' }}
          onChange={handleFileSelected}
        />
      )}

      {/* Header & Actions */}
      <div className="page-header documents-header">
        <div className="documents-header__title-group">
          <h1 className="page-title documents-title">Project Documents &amp; Sets</h1>
          <p className="documents-subtitle">
            Centralized drawing sets, RFIs, submittals, specifications, and closeout packages.
          </p>
        </div>

        {(canEdit || onUploadBlueprint) && (
          <div className="documents-header-actions">
            {canEdit && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="btn btn-primary documents-btn-primary"
              >
                <Upload size={16} strokeWidth={2} aria-hidden="true" />
                <span>Upload Document</span>
              </button>
            )}
            {onUploadBlueprint && (
              <button
                type="button"
                onClick={onUploadBlueprint}
                className="btn btn-secondary documents-btn-secondary"
              >
                <Layers size={16} strokeWidth={2} className="documents-btn-secondary__icon" aria-hidden="true" />
                <span>Upload Drawing Set</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Architectural Inventory Ledger Strip */}
      <dl className="documents-ledger" aria-label="Document inventory summary">
        {ledgerStats.map(({ label, value, Icon, dotClass }) => (
          <div key={label} className="documents-ledger__cell">
            <dt className="documents-ledger__label">
              <span className={`documents-ledger__dot ${dotClass}`} aria-hidden="true" />
              <span>{label}</span>
            </dt>
            <dd className="documents-ledger__value-row">
              <span className="documents-ledger__value">{value}</span>
              <Icon size={16} strokeWidth={1.75} className="documents-ledger__icon" aria-hidden="true" />
            </dd>
          </div>
        ))}
      </dl>

      {/* Vault Card */}
      <div className="documents-vault">
        {actionError && (
          <div role="alert" className="documents-alert">
            <div className="documents-alert__body">
              <AlertCircle size={16} aria-hidden="true" />
              <span>{actionError}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionError('')}
              className="documents-alert__dismiss"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Controls Bar */}
        <div className="documents-toolbar">
          <div
            className="documents-filter-pills"
            role="group"
            aria-label="Folder filters"
          >
            {FOLDERS.map((folder) => {
              const isActive = activeFolder === folder;
              const count = folderCounts[folder] || 0;
              return (
                <button
                  key={folder}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setActiveFolder(folder)}
                  className={`documents-filter-tab${isActive ? ' is-active' : ''}`}
                >
                  <span>{folder}</span>
                  <span className="documents-filter-count">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="documents-search-box">
            <Search size={15} className="documents-search-icon" aria-hidden="true" />
            <input
              id="documents-search-input"
              name="documentsSearch"
              aria-label="Search documents by title or uploader"
              type="text"
              placeholder="Search documents by title or uploader..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="documents-search-input"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="documents-search-clear"
                aria-label="Clear document search"
                title="Clear search"
              >
                <X size={14} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Active Filter Readout */}
        {isFiltered && !isLoading && (
          <div className="documents-status-strip">
            <span className="documents-status-strip__count">
              Showing <strong>{filteredItems.length}</strong> of <strong>{totalDocsCount}</strong>{' '}
              {totalDocsCount === 1 ? 'record' : 'records'}
              {activeFolder !== 'All' ? ` in ${activeFolder}` : ''}
            </span>
            <button
              type="button"
              onClick={handleResetFilters}
              className="documents-status-strip__reset"
            >
              Reset filters
            </button>
          </div>
        )}

        {/* Documents Table */}
        <div className="documents-table-scroll">
          <table className="documents-table">
            <thead>
              <tr>
                <th className="documents-col-name">Document Name</th>
                <th className="documents-col-category">Category</th>
                <th className="documents-col-uploader">Uploader</th>
                <th className="documents-col-date">Date Uploaded</th>
                <th className="documents-col-size">Size</th>
                <th className="documents-th-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredItems.map((doc) => {
                const isSheet = doc._kind === 'sheet';
                const isBusy = busyDocId === doc.id;
                const { Icon, badgeClass, label } = getFileVisual(doc);
                const categoryName = doc.category || 'General';
                const categoryModifier = CATEGORY_BADGE_MAP[categoryName] || '';
                const sizeLabel = isSheet
                  ? doc.sizeLabel
                  : (Number(doc.file_size_bytes ?? doc.size) > 0
                    ? formatBytes(doc.file_size_bytes ?? doc.size)
                    : (doc.sizeFormatted && doc.sizeFormatted !== '0 B' ? doc.sizeFormatted : '—'));
                const dateLabel = formatDocumentDate(doc.created_at);

                return (
                  <tr key={doc.id} className={isSheet ? 'is-sheet-row' : undefined}>
                    <td className="documents-col-name">
                      <div className="documents-file-cell">
                        <div className={`documents-file-badge ${badgeClass}`} role="img" aria-label={label} title={label}>
                          <Icon size={17} strokeWidth={1.85} aria-hidden="true" />
                        </div>
                        <div className="documents-file-meta">
                          <div className="documents-file-name">{doc.name}</div>
                          <div className="documents-file-sub">
                            <span>{doc.file_name}</span>
                            <span className="documents-tablet-meta">
                              {' · '}{doc.uploaderLabel}{' · '}{sizeLabel}
                            </span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="documents-col-category">
                      <span className={`documents-category-badge ${categoryModifier}`}>
                        {categoryName}
                      </span>
                    </td>
                    <td className="documents-col-uploader">
                      <span className="documents-uploader">
                        {doc.uploaderLabel}
                      </span>
                    </td>
                    <td className="documents-col-date">
                      <span
                        className="documents-date"
                        title={doc.created_at || undefined}
                      >
                        {dateLabel}
                      </span>
                    </td>
                    <td className="documents-col-size">
                      <span className="documents-size">
                        {sizeLabel}
                      </span>
                    </td>
                    <td className="documents-td-actions">
                      {isSheet ? (
                        <button
                          type="button"
                          onClick={() => onNavigateBlueprintWithSheet && onNavigateBlueprintWithSheet(doc._sheet)}
                          className="btn btn-secondary documents-open-sheet-btn"
                          title="Open Drawing in Blueprint Viewer"
                        >
                          <ExternalLink size={13} aria-hidden="true" />
                          <span>Open Sheet</span>
                        </button>
                      ) : confirmDeleteId === doc.id ? (
                        <div className="documents-confirm-delete">
                          <button
                            type="button"
                            onClick={() => handleConfirmDelete(doc.id)}
                            disabled={isBusy}
                            className="documents-confirm-btn"
                          >
                            {isBusy ? 'Deleting…' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            disabled={isBusy}
                            className="documents-cancel-btn"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="documents-row-actions">
                          <button
                            type="button"
                            onClick={() => handleFileAction(doc, false)}
                            disabled={isBusy}
                            className="documents-action-btn"
                            title="Open Document"
                            aria-label={`Open ${doc.name}`}
                          >
                            {isBusy ? <Loader2 size={15} className="animate-spin" /> : <Eye size={16} />}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleFileAction(doc, true)}
                            disabled={isBusy}
                            className="documents-action-btn"
                            title="Download Document"
                            aria-label={`Download ${doc.name}`}
                          >
                            <Download size={16} />
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(doc.id)}
                              disabled={isBusy}
                              className="documents-action-btn documents-action-btn--danger"
                              title="Delete Document"
                              aria-label={`Delete ${doc.name}`}
                            >
                              <Trash2 size={15} />
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}

              {filteredItems.length === 0 && !isLoading && (
                <tr>
                  <td colSpan={6} className="documents-empty-cell">
                    <div className="documents-empty-state">
                      <div className="documents-empty-icon" aria-hidden="true">
                        {isFiltered ? <Search size={20} /> : <FolderOpen size={20} />}
                      </div>
                      <h3 className="documents-empty-title">
                        {searchQuery.trim()
                          ? `No documents found matching "${searchQuery.trim()}"`
                          : activeFolder !== 'All'
                            ? `No documents in ${activeFolder}`
                            : 'No documents stored for this project yet'}
                      </h3>
                      <p className="documents-empty-desc">
                        {isFiltered
                          ? 'Clear the search term or switch back to All folders to view every project record.'
                          : 'Upload contract specifications, RFIs, submittals, closeout packages, or drawing sets for this project.'}
                      </p>
                      {isFiltered ? (
                        <button
                          type="button"
                          onClick={handleResetFilters}
                          className="btn btn-secondary documents-empty-cta"
                        >
                          Clear Filters
                        </button>
                      ) : canEdit ? (
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="btn btn-primary documents-btn-primary documents-empty-cta"
                        >
                          <Upload size={15} aria-hidden="true" />
                          <span>Upload First Document</span>
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              )}

              {isLoading && filteredItems.length === 0 && (
                <>
                  {[0, 1, 2].map((rowIdx) => (
                    <tr key={`skeleton-${rowIdx}`} aria-hidden="true">
                      <td className="documents-col-name">
                        <div className="documents-file-cell">
                          <span className="documents-skeleton-bar documents-skeleton-bar--icon" />
                          <div className="documents-file-meta">
                            <span className="documents-skeleton-bar documents-skeleton-bar--title" />
                            <span className="documents-skeleton-bar documents-skeleton-bar--sub" />
                          </div>
                        </div>
                      </td>
                      <td className="documents-col-category"><span className="documents-skeleton-bar documents-skeleton-bar--sm" /></td>
                      <td className="documents-col-uploader"><span className="documents-skeleton-bar documents-skeleton-bar--sm" /></td>
                      <td className="documents-col-date"><span className="documents-skeleton-bar documents-skeleton-bar--sm" /></td>
                      <td className="documents-col-size"><span className="documents-skeleton-bar documents-skeleton-bar--xs" /></td>
                      <td className="documents-td-actions">
                        <span className="documents-skeleton-bar documents-skeleton-bar--xs" />
                      </td>
                    </tr>
                  ))}
                  <tr className="documents-sr-only">
                    <td colSpan={6}>Loading project documents...</td>
                  </tr>
                </>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Accessible Upload Confirmation Modal */}
      {isUploadModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="doc-upload-modal-title"
          onClick={closeUploadModal}
          className="documents-modal-overlay"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="documents-modal-card"
          >
            <div className="documents-modal-header">
              <h3 id="doc-upload-modal-title" className="documents-modal-title">
                Save Project Document
              </h3>
              <button
                type="button"
                onClick={closeUploadModal}
                disabled={isUploading}
                className="documents-modal-close"
                aria-label="Close upload dialog"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <form onSubmit={handleUploadSubmit} className="documents-modal-form">
              {uploadError && (
                <div role="alert" className="documents-modal-error">
                  {uploadError}
                </div>
              )}

              <div>
                <label htmlFor="doc-title-input" className="documents-field-label">
                  Document Title
                  <span className="required-asterisk" aria-hidden="true">*</span>
                </label>
                <input
                  ref={titleInputRef}
                  id="doc-title-input"
                  type="text"
                  value={docName}
                  onChange={(e) => setDocName(e.target.value)}
                  placeholder="e.g. Life Safety Spec 08-2026"
                  required
                  className="input-field documents-modal-input"
                />
              </div>

              <div>
                <label htmlFor="doc-category-select" className="documents-field-label">
                  Category
                </label>
                <select
                  id="doc-category-select"
                  value={docCategory}
                  onChange={(e) => setDocCategory(e.target.value)}
                  className="select-field"
                >
                  <option value="Drawing Sets">Drawing Sets</option>
                  <option value="RFIs">RFIs</option>
                  <option value="Submittals">Submittals</option>
                  <option value="Specifications">Specifications</option>
                  <option value="Closeout">Closeout</option>
                  <option value="General">General</option>
                </select>
              </div>

              <div className="documents-file-summary">
                <div className="documents-file-summary__info">
                  <FileText size={16} className="documents-file-summary__icon" aria-hidden="true" />
                  <div className="documents-file-summary__text">
                    <span className="documents-file-summary__name">{selectedFile?.name}</span>
                    <span className="documents-file-summary__size">
                      {formatBytes(selectedFile?.size)}
                    </span>
                  </div>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isUploading}
                    className="documents-file-replace"
                  >
                    Replace file
                  </button>
                )}
              </div>

              <div className="documents-modal-footer">
                <button
                  type="button"
                  onClick={closeUploadModal}
                  className="btn btn-ghost"
                  disabled={isUploading}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary documents-btn-primary"
                  disabled={isUploading}
                >
                  {isUploading ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
                  <span>{isUploading ? 'Uploading...' : 'Save Document'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
