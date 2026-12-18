import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import DocumentsPage from '../components/DocumentsPage';
import { expectNoSeriousA11yIssues } from '../test/axe';

const mockGetDocuments = vi.fn();
const mockUploadDocument = vi.fn();
const mockDeleteDocument = vi.fn();
const mockOpenOrDownloadDocument = vi.fn();

vi.mock('../services/api', () => ({
  api: {
    getDocuments: (...args) => mockGetDocuments(...args),
    uploadDocument: (...args) => mockUploadDocument(...args),
    deleteDocument: (...args) => mockDeleteDocument(...args),
    openOrDownloadDocument: (...args) => mockOpenOrDownloadDocument(...args),
  },
}));

describe('DocumentsPage', () => {
  const sampleDocs = [
    {
      id: 'doc-1',
      project_id: 'proj-1',
      name: 'RFI-014 Chilled Water Risers',
      file_name: 'rfi-014.pdf',
      category: 'RFIs',
      uploaded_by: 'Satya Thakur',
      sizeFormatted: '420.0 KB',
      created_at: '2026-12-04T10:00:00Z',
    },
  ];

  const sampleSheets = [
    {
      id: 'sht-1',
      sheet_number: 'A-101',
      building_name: 'Engineering Building',
      floor_level: 'Ground Floor',
      version: 'Rev 1',
      page_count: 1,
      created_at: '2026-12-04T09:00:00Z',
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDocuments.mockResolvedValue(sampleDocs);
    mockUploadDocument.mockResolvedValue({
      id: 'doc-2',
      project_id: 'proj-1',
      name: 'Spec Section 23',
      file_name: 'spec23.pdf',
      category: 'Specifications',
      uploaded_by: 'Satya Thakur',
      sizeFormatted: '1.0 KB',
      created_at: '2026-12-04T11:00:00Z',
    });
    mockDeleteDocument.mockResolvedValue({ id: 'doc-1' });
    mockOpenOrDownloadDocument.mockResolvedValue(undefined);
  });

  it('loads project-scoped docs, displays linked blueprint sheets in Drawing Sets, and handles open/download/delete without native alerts', async () => {
    const onNavigateBlueprintWithSheet = vi.fn();
    render(
      <DocumentsPage
        projectId="proj-1"
        sheets={sampleSheets}
        canManageDocuments
        onNavigateBlueprintWithSheet={onNavigateBlueprintWithSheet}
        onUploadBlueprint={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(mockGetDocuments).toHaveBeenCalledWith({ project_id: 'proj-1' });
    });

    expect(screen.getByText('RFI-014 Chilled Water Risers')).toBeInTheDocument();
    expect(screen.getByText('A-101 Engineering Building, Ground Floor')).toBeInTheDocument();
    expect(screen.getAllByText('RFIs').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Submittals').length).toBeGreaterThan(0);

    // Navigate to Blueprint Viewer from Drawing Sets row
    fireEvent.click(screen.getByRole('button', { name: /Open Sheet/i }));
    expect(onNavigateBlueprintWithSheet).toHaveBeenCalledWith(sampleSheets[0]);

    // Authenticated open & download
    fireEvent.click(screen.getByRole('button', { name: /Open RFI-014 Chilled Water Risers/i }));
    await waitFor(() => {
      expect(mockOpenOrDownloadDocument).toHaveBeenCalledWith(expect.objectContaining({ id: 'doc-1' }), { download: false });
    });

    fireEvent.click(screen.getByRole('button', { name: /Download RFI-014 Chilled Water Risers/i }));
    await waitFor(() => {
      expect(mockOpenOrDownloadDocument).toHaveBeenCalledWith(expect.objectContaining({ id: 'doc-1' }), { download: true });
    });

    // Inline delete confirmation (no window.confirm)
    fireEvent.click(screen.getByRole('button', { name: /Delete RFI-014 Chilled Water Risers/i }));
    fireEvent.click(screen.getByRole('button', { name: /^Confirm$/i }));
    await waitFor(() => {
      expect(mockDeleteDocument).toHaveBeenCalledWith('doc-1');
    });
    await waitFor(() => {
      expect(screen.queryByText('RFI-014 Chilled Water Risers')).not.toBeInTheDocument();
    });
  });

  it('hides upload and delete controls for read-only roles', async () => {
    render(
      <DocumentsPage
        projectId="proj-1"
        sheets={sampleSheets}
        canManageDocuments={false}
      />
    );

    await waitFor(() => {
      expect(screen.getByText('RFI-014 Chilled Water Risers')).toBeInTheDocument();
    });

    expect(screen.queryByRole('button', { name: /Upload Document/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete RFI-014 Chilled Water Risers/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Open RFI-014 Chilled Water Risers/i })).toBeInTheDocument();
  });

  it('sends project_id inside FormData when uploading via the accessible modal', async () => {
    const { container } = render(
      <DocumentsPage
        projectId="proj-1"
        sheets={[]}
        canManageDocuments
        onUploadBlueprint={vi.fn()}
      />
    );

    await waitFor(() => expect(mockGetDocuments).toHaveBeenCalled());

    const fileInput = container.querySelector('input[type="file"]');
    const file = new File(['hello pdf'], 'spec23.pdf', { type: 'application/pdf' });
    fireEvent.change(fileInput, { target: { files: [file] } });

    const dialog = screen.getByRole('dialog');
    expect(dialog).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Category/i), { target: { value: 'Specifications' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Upload document$/i }));

    await waitFor(() => {
      expect(mockUploadDocument).toHaveBeenCalledTimes(1);
    });
    const sentForm = mockUploadDocument.mock.calls[0][0];
    expect(sentForm.get('project_id')).toBe('proj-1');
    expect(sentForm.get('category')).toBe('Specifications');
    expect(sentForm.get('file')).toBe(file);
  });

  it('filters by folder tab and search query with one-click filter reset in empty state', async () => {
    render(
      <DocumentsPage
        projectId="proj-1"
        sheets={sampleSheets}
        canManageDocuments
      />
    );

    await waitFor(() => {
      expect(screen.getByText('RFI-014 Chilled Water Risers')).toBeInTheDocument();
    });

    // Folder tab filters rows cleanly
    fireEvent.click(screen.getByRole('button', { name: /Drawing Sets/i }));
    expect(screen.getByText('A-101 Engineering Building, Ground Floor')).toBeInTheDocument();
    expect(screen.queryByText('RFI-014 Chilled Water Risers')).not.toBeInTheDocument();

    // Non-matching search reveals recovery empty state and resets cleanly
    const searchInput = screen.getByLabelText(/Search documents by title or uploader/i);
    fireEvent.change(searchInput, { target: { value: 'nonexistent-spec-999' } });
    expect(screen.getByText(/No documents match “nonexistent-spec-999”/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Clear Filters/i }));
    expect(screen.getByText('RFI-014 Chilled Water Risers')).toBeInTheDocument();
    expect(screen.getByText('A-101 Engineering Building, Ground Floor')).toBeInTheDocument();
  });

  it('resolves uploaded_by_name and avoids leaking raw uploader UUIDs on sheet rows', async () => {
    mockGetDocuments.mockResolvedValueOnce([]);
    const uuidSheets = [
      {
        id: 'sht-named',
        sheet_number: 'A-101',
        building_name: 'Engineering Building',
        uploaded_by: '00000000-0000-0000-0000-000000000001',
        uploaded_by_name: 'Satya Thakur',
        created_at: '2026-12-04T09:00:00Z',
      },
      {
        id: 'sht-anon',
        sheet_number: 'A-102',
        building_name: 'ILSB',
        uploaded_by: '11111111-1111-1111-1111-111111111111',
        created_at: '2026-12-04T09:00:00Z',
      },
    ];

    render(<DocumentsPage projectId="proj-1" sheets={uuidSheets} canManageDocuments={false} />);

    await waitFor(() => {
      expect(screen.getByText('A-101 Engineering Building')).toBeInTheDocument();
    });

    expect(screen.getAllByText(/Satya Thakur/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText(/CAD Team/i).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText(/00000000-0000-0000-0000-000000000001/)).not.toBeInTheDocument();
    expect(screen.queryByText(/11111111-1111-1111-1111-111111111111/)).not.toBeInTheDocument();
  });

  it('has no serious accessibility issues', async () => {
    const { container } = render(
      <DocumentsPage projectId="proj-1" sheets={sampleSheets} canManageDocuments onNavigateBlueprintWithSheet={vi.fn()} onUploadBlueprint={vi.fn()} />
    );
    await screen.findAllByText(/./);
    await expectNoSeriousA11yIssues(container);
  });
});
