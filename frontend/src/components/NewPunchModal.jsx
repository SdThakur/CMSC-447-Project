import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Camera, Image as ImageIcon, MapPinPlus, Trash2, Upload, X } from 'lucide-react';
import { TRADES, TRADE_PARTNERS } from '../data/constants';
import {
  umbcBuildings,
  getBuildingById,
  getFloorsForBuilding,
  sheetMatchesBuildingAndFloor,
} from '../data/umbcBuildings';
import { computeGridLocation } from '../utils/blueprintCoords';
import { fetchAssignablePartners } from '../utils/pinNormalize';
import { pinIsOnSheet } from '../utils/tradeInfo';
import { api } from '../services/api';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { useCoarsePointer } from '../hooks/useCoarsePointer';
import { Button, Field, IconButton, Input, Notice, Select, Spinner, Textarea } from '../ui';
import SheetPicker, { sheetSource } from './viewer/SheetPicker';
import './NewPunchModal.css';

const PRIORITIES = [
  { value: 'Critical', label: 'Critical', hint: 'Safety or code issue' },
  { value: 'High', label: 'High' },
  { value: 'Medium', label: 'Medium' },
  { value: 'Low', label: 'Low' },
];

// Short trade names for the chips; the full name is the tooltip
const SHORT_TRADE = {
  MP: 'Mechanical', AC: 'Architectural', EL: 'Electrical', FP: 'Fire protection',
  ST: 'Structural', GL: 'Glazing', DW: 'Drywall', FL: 'Flooring',
};
const shortTradeName = (code, name) => SHORT_TRADE[code] || String(name).split(/\s+[/&]\s+/)[0];

const defaultDeadline = () => new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

const hasDrawing = (s) => {
  const src = sheetSource(s);
  return Boolean(src.imageUrl || src.pdfUrl);
};

/** "a title and the pin on the drawing" */
const joinWords = (parts) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/**
 * New punch item: where it is, then what it is.
 *
 * Every way into it (the New punch buttons, the viewer's "New punch here") goes
 * through App's startPunch and lands here. `start.location` is set when the spot was
 * already picked on the full viewer; otherwise the form starts on the location.
 *
 * Wide screens (1024px and up) show the drawing and the details side by side. Smaller
 * screens show two steps, Location and Details, with the actions in a sticky footer.
 */
export default function NewPunchModal({
  isOpen,
  onClose,
  onSubmit,
  start = null,
  sheets = [],
  pins = [],
  activeSheet = null,
  selectedBuildingId = '',
  selectedFloorId = '',
  initialDraft = null,
  onRequestBlueprintUpload,
}) {
  const isTouch = useCoarsePointer();
  const draft = initialDraft || {};
  const startSheet = useMemo(
    () => sheets.find((s) => s.id === (draft.selectedSheetId || start?.sheetId)) || activeSheet || null,
    // Only the sheet the form opened with; later sheet changes are the user's choice
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [trade, setTrade] = useState(draft.trade || 'AC');
  const [title, setTitle] = useState(draft.title || '');
  const [description, setDescription] = useState(draft.description || '');
  const [priority, setPriority] = useState(draft.priority || 'High');
  const [room, setRoom] = useState(draft.room || '');
  const [deadline, setDeadline] = useState(draft.deadline || defaultDeadline());
  const [partners, setPartners] = useState(TRADE_PARTNERS);
  const [selectedPartnerId, setSelectedPartnerId] = useState(draft.selectedPartnerId || '');
  const [buildingId, setBuildingId] = useState(() => draft.buildingId || startSheet?.building_id || selectedBuildingId || '');
  const [floorLevel, setFloorLevel] = useState(() => {
    if (draft.floorLevel) return draft.floorLevel;
    if (startSheet?.floor_level) return startSheet.floor_level;
    const b = startSheet?.building_id || selectedBuildingId;
    return selectedFloorId || (b ? getFloorsForBuilding(b)[0] : '') || '';
  });
  const [selectedSheetId, setSelectedSheetId] = useState(draft.selectedSheetId || startSheet?.id || '');
  const [pinCoords, setPinCoords] = useState(() => start?.location || draft.pinCoords || null);
  const [photo, setPhoto] = useState(null); // { file, url }
  const [step, setStep] = useState(() => (start?.location || draft.pinCoords ? 'details' : 'location'));
  const [mapExpanded, setMapExpanded] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  const titleRef = useRef(null);
  const panelRef = useRef(null);
  const headingId = useId();

  useEffect(() => {
    if (!isOpen) return undefined;
    let active = true;
    fetchAssignablePartners(api)
      .then((list) => {
        if (!active || list.length === 0) return;
        setPartners(list);
        const defaultSub = list.find((p) => p.role === 'sub_contractor') || list[0];
        setSelectedPartnerId((prev) => prev || defaultSub.id);
      })
      .catch((err) => console.warn('Could not load project team members:', err));
    return () => { active = false; };
  }, [isOpen]);

  useEffect(() => () => { if (photo?.url) URL.revokeObjectURL(photo.url); }, [photo]);

  const building = useMemo(() => (buildingId ? getBuildingById(buildingId) : null), [buildingId]);
  const floors = useMemo(() => (buildingId ? getFloorsForBuilding(buildingId) : []), [buildingId]);
  const matchingSheets = useMemo(() => {
    if (!buildingId || !floorLevel) return [];
    return sheets.filter((s) => sheetMatchesBuildingAndFloor(s, buildingId, floorLevel) && hasDrawing(s));
  }, [sheets, buildingId, floorLevel]);
  // The sheet the form was started on stays chosen until building or floor change,
  // even when it isn't filed under a campus building.
  const chosenSheet = sheets.find((s) => s.id === selectedSheetId && hasDrawing(s));
  const sheet = (chosenSheet && (!buildingId || !floorLevel || sheetMatchesBuildingAndFloor(chosenSheet, buildingId, floorLevel)))
    ? chosenSheet
    : matchingSheets[0] || null;
  const sheetPins = useMemo(() => (sheet ? pins.filter((p) => pinIsOnSheet(p, sheet)) : []), [pins, sheet]);

  const formIsDirty = Boolean(title.trim() || description.trim() || room.trim() || photo || (pinCoords && !start?.location));
  const close = () => { if (!isSubmitting) onClose(); };

  useFocusTrap(panelRef, isOpen, {
    onEscape: () => {
      if (mapExpanded) setMapExpanded(false);
      else close();
    },
  });

  if (!isOpen) return null;

  // What still stops the save, in plain words
  const locationProblem = sheet
    ? (pinCoords ? null : 'Place the pin on the drawing.')
    : (!buildingId || !floorLevel ? 'Choose a building and floor.' : 'This floor has no drawing yet. Upload one to place the pin.');
  const titleProblem = title.trim() ? null : 'Add a title.';
  const stillNeeded = [
    titleProblem && 'a title',
    locationProblem && (sheet ? 'the pin on the drawing' : buildingId && floorLevel ? 'a drawing for this floor' : 'a building and floor'),
  ].filter(Boolean);

  const currentPartner = partners.find((p) => p.id === selectedPartnerId) || null;

  const buildDraft = () => ({
    trade, title, description, priority, room, deadline, selectedPartnerId,
    buildingId, floorLevel, selectedSheetId: sheet?.id || selectedSheetId || '', pinCoords,
  });

  const resetLocation = () => { setSelectedSheetId(''); setPinCoords(null); };
  const handleBuildingChange = (next) => {
    setBuildingId(next);
    const nextFloors = next ? getFloorsForBuilding(next) : [];
    setFloorLevel((prev) => (nextFloors.includes(prev) ? prev : nextFloors[0] || ''));
    resetLocation();
  };

  const focusProblem = (problemStep) => {
    setStep(problemStep);
    requestAnimationFrame(() => {
      if (problemStep === 'details') titleRef.current?.focus();
      else panelRef.current?.querySelector('.sheet-picker__viewport, #new-punch-building')?.focus();
    });
  };

  const goToDetails = () => {
    if (locationProblem) { setShowErrors(true); focusProblem('location'); return; }
    setStep('details');
  };

  const handlePhoto = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (photo?.url) URL.revokeObjectURL(photo.url);
    setPhoto({ file, url: URL.createObjectURL(file) });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (locationProblem || titleProblem) {
      setShowErrors(true);
      focusProblem(locationProblem ? 'location' : 'details');
      return;
    }
    setSubmitError('');
    setIsSubmitting(true);

    const tr = TRADES[trade] || TRADES.AC;
    const resolvedRoom = room.trim() || floorLevel || sheet.floor_level || 'Site';
    const personName = currentPartner?.name || '';
    const company = currentPartner?.company || '';
    const isGc = currentPartner?.role === 'general_contractor';

    const newPunch = {
      id: `PL-${Math.floor(1000 + Math.random() * 9000)}`,
      sheetId: sheet.id,
      sheetNumber: sheet.number || sheet.sheet_number || 'A-101',
      buildingId,
      buildingName: building?.name || sheet.building_name || '',
      floorLevel: floorLevel || sheet.floor_level || '',
      title: title.trim(),
      description: description.trim(),
      trade,
      discipline: (tr?.name || 'Architectural').toLowerCase(),
      stamp_initials: trade,
      priority,
      status: 'Open',
      x_pct: pinCoords.x_pct,
      y_pct: pinCoords.y_pct,
      gridLocation: pinCoords.gridLocation || computeGridLocation(pinCoords.x_pct, pinCoords.y_pct),
      room: resolvedRoom,
      room_location: resolvedRoom,
      assignee: personName || company || 'Unassigned',
      assigned_to_user_id: currentPartner?.userId || null,
      assigned_to_name: personName || null,
      assigned_subcontractor_id: isGc ? null : (currentPartner?.companyId || null),
      assigned_contractor_id: isGc ? (currentPartner?.companyId || null) : null,
      assigned_subcontractor_name: isGc ? null : (company || null),
      assigned_contractor_name: isGc ? (company || null) : null,
      assigned_to_company: company,
      assigneeRole: 'Trade Subcontractor',
      company,
      dueDate: deadline || null,
      due_date: deadline || null,
      createdAt: new Date().toISOString(),
      photos: [],
      comments: [],
      photoFile: photo?.file || null,
    };

    try {
      await onSubmit(newPunch);
      onClose();
    } catch (err) {
      console.warn('Could not create the punch item:', err);
      setSubmitError('Couldn’t create the punch item. Check your connection and try again; everything you entered is still here.');
      setIsSubmitting(false);
    }
  };

  const contextLabel = [building?.name || sheet?.building_name, floorLevel || sheet?.floor_level, sheet?.sheet_number || sheet?.number]
    .filter(Boolean).join(' · ');
  const tradeKeys = Object.keys(TRADES);
  const onTradeKey = (e, index) => {
    const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!delta) return;
    e.preventDefault();
    const next = tradeKeys[(index + delta + tradeKeys.length) % tradeKeys.length];
    setTrade(next);
    e.currentTarget.parentElement.querySelector(`[data-trade="${next}"]`)?.focus();
  };
  const onPriorityKey = (e, index) => {
    const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!delta) return;
    e.preventDefault();
    const next = PRIORITIES[(index + delta + PRIORITIES.length) % PRIORITIES.length].value;
    setPriority(next);
    e.currentTarget.parentElement.querySelector(`[data-priority="${next}"]`)?.focus();
  };

  const pinReadout = pinCoords
    ? `Grid ${pinCoords.gridLocation} (${pinCoords.x_pct}%, ${pinCoords.y_pct}%)`
    : null;

  return (
    <div
      className="np-overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !formIsDirty) close(); }}
    >
      <div
        ref={panelRef}
        className={`np-dialog${mapExpanded ? ' is-map-expanded' : ''}`}
        data-step={step}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <header className="np-header">
          <span className="np-header__icon" aria-hidden="true"><MapPinPlus size={20} /></span>
          <div className="np-header__text">
            <h2 id={headingId} className="np-header__title">New punch item</h2>
            <p className="np-header__context">{contextLabel || 'Choose where it is, then describe it'}</p>
          </div>
          <IconButton label="Close" onClick={close} disabled={isSubmitting}><X size={18} aria-hidden="true" /></IconButton>
        </header>

        <nav className="np-steps" aria-label="Steps">
          {[['location', 'Location'], ['details', 'Details']].map(([key, label], i) => (
            <button
              key={key}
              type="button"
              className="np-steps__step"
              aria-current={step === key ? 'step' : undefined}
              onClick={() => (key === 'details' ? goToDetails() : setStep('location'))}
            >
              <span className="np-steps__num" aria-hidden="true">{i + 1}</span>
              {label}
              {key === 'location' && pinCoords && <span className="sr-only"> (done)</span>}
            </button>
          ))}
        </nav>

        <form className="np-form" onSubmit={handleSubmit} noValidate>
          {/* ── Location ─────────────────────────────────────────── */}
          <section className="np-pane np-pane--location" aria-label="Location">
            <div className="np-where">
              <Field label="Building" required className="np-where__building">
                <Select id="new-punch-building" value={buildingId} onChange={(e) => handleBuildingChange(e.target.value)}>
                  <option value="">Choose a building</option>
                  {umbcBuildings.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </Select>
              </Field>
              <Field label="Floor" required>
                <Select
                  id="new-punch-floor"
                  value={floorLevel}
                  disabled={!buildingId}
                  onChange={(e) => { setFloorLevel(e.target.value); resetLocation(); }}
                >
                  <option value="">Choose a floor</option>
                  {floors.map((fl) => <option key={fl} value={fl}>{fl}</option>)}
                </Select>
              </Field>
              {matchingSheets.length > 1 && (
                <Field label="Sheet" className="np-where__sheet">
                  <Select value={sheet?.id || ''} onChange={(e) => { setSelectedSheetId(e.target.value); setPinCoords(null); }}>
                    {matchingSheets.map((s) => (
                      <option key={s.id} value={s.id}>{[s.sheet_number || s.number, s.name].filter(Boolean).join(' ')}</option>
                    ))}
                  </Select>
                </Field>
              )}
            </div>

            {sheet ? (
              <>
                <SheetPicker
                  sheet={sheet}
                  buildingName={building?.name}
                  pins={sheetPins}
                  placed={pinCoords}
                  trade={trade}
                  onPlace={(spot) => { setPinCoords(spot); setSubmitError(''); }}
                  expanded={mapExpanded}
                  onToggleExpand={() => setMapExpanded((v) => !v)}
                />
                <div className="np-pin-status" aria-live="polite">
                  {pinReadout ? (
                    <>
                      <span className="np-pin-status__value">
                        <strong>Pin placed</strong> {pinReadout}
                      </span>
                      <Button variant="link" size="sm" onClick={() => setPinCoords(null)}>Clear</Button>
                    </>
                  ) : (
                    <span className={showErrors ? 'np-error-text' : 'np-pin-status__hint'}>
                      {showErrors ? 'Place the pin on the drawing.' : 'Click the drawing where the item is. Drag to move around, scroll to zoom.'}
                    </span>
                  )}
                  {mapExpanded && (
                    <Button variant="dark" size="sm" className="np-pin-status__done" onClick={() => setMapExpanded(false)}>
                      Done
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <div className="np-no-sheet">
                {buildingId && floorLevel ? (
                  <>
                    <p className="np-no-sheet__title">No drawing for {building?.name}, {floorLevel} yet</p>
                    <p className="np-no-sheet__body">Punch items are placed on a drawing. Upload this floor’s plan and you’ll come straight back here.</p>
                    {onRequestBlueprintUpload && (
                      <Button
                        variant="primary"
                        icon={<Upload size={16} aria-hidden="true" />}
                        onClick={() => onRequestBlueprintUpload({ buildingId, buildingName: building?.name || '', floorLevel, draft: buildDraft() })}
                      >
                        Upload a drawing
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    <p className="np-no-sheet__title">Choose a building and floor</p>
                    <p className="np-no-sheet__body">Its drawing opens here so you can place the pin.</p>
                    {showErrors && <p className="np-error-text">Choose a building and floor.</p>}
                  </>
                )}
              </div>
            )}
          </section>

          {/* ── Details ──────────────────────────────────────────── */}
          <section className="np-pane np-pane--details" aria-label="Details">
            {pinReadout && (
              <div className="np-placed">
                <span>
                  <strong>Pin placed</strong> {pinReadout}{sheet ? ` on ${sheet.sheet_number || sheet.number || sheet.name}` : ''}
                </span>
                <Button variant="link" size="sm" onClick={() => setStep('location')}>Move pin</Button>
              </div>
            )}

            <Field label="Title" required error={showErrors ? titleProblem : null}>
              <Input
                ref={titleRef}
                id="new-punch-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Fire door closer arm loose"
                autoComplete="off"
              />
            </Field>

            <fieldset className="np-group">
              <legend className="np-group__legend">Trade</legend>
              <div className="np-trades" role="radiogroup" aria-label="Trade">
                {tradeKeys.map((k, i) => {
                  const t = TRADES[k];
                  const checked = trade === k;
                  return (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      data-trade={k}
                      className="np-trade"
                      title={t.name}
                      style={{ '--trade': t.color }}
                      onClick={() => setTrade(k)}
                      onKeyDown={(e) => onTradeKey(e, i)}
                    >
                      <span className="np-trade__code" aria-hidden="true">{k}</span>
                      <span className="np-trade__name">{shortTradeName(k, t.name)}</span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <fieldset className="np-group">
              <legend className="np-group__legend">Priority</legend>
              <div className="np-priority" role="radiogroup" aria-label="Priority">
                {PRIORITIES.map((p, i) => {
                  const checked = priority === p.value;
                  return (
                    <button
                      key={p.value}
                      type="button"
                      role="radio"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      data-priority={p.value}
                      className={`np-priority__option np-priority__option--${p.value.toLowerCase()}`}
                      title={p.hint}
                      onClick={() => setPriority(p.value)}
                      onKeyDown={(e) => onPriorityKey(e, i)}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
              {priority === 'Critical' && <p className="np-group__hint">Use for safety or code issues.</p>}
            </fieldset>

            <Field label="Room or area">
              <Input id="new-punch-room" value={room} onChange={(e) => setRoom(e.target.value)} placeholder="e.g. Room 204" />
            </Field>

            <div className="np-row">
              <Field label="Assign to">
                <Select id="new-punch-assignee" value={selectedPartnerId} onChange={(e) => setSelectedPartnerId(e.target.value)}>
                  <option value="">Unassigned</option>
                  {partners.map((tp) => {
                    const who = tp.name ? `${tp.name}${tp.company && tp.company !== tp.name ? `, ${tp.company}` : ''}` : tp.company;
                    return <option key={tp.id} value={tp.id}>{who}{tp.trade ? ` (${tp.trade})` : ''}</option>;
                  })}
                </Select>
              </Field>
              <Field label="Due">
                <Input id="new-punch-deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
              </Field>
            </div>

            <Field label="Description">
              <Textarea
                id="new-punch-description"
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What’s wrong and what needs doing"
              />
            </Field>

            <div className="np-photo">
              <span className="np-group__legend">Photo</span>
              {photo ? (
                <div className="np-photo__preview">
                  <img src={photo.url} alt="Photo to attach" />
                  <span className="np-photo__name">{photo.file.name}</span>
                  <IconButton label="Remove photo" onClick={() => setPhoto(null)}><Trash2 size={16} aria-hidden="true" /></IconButton>
                </div>
              ) : (
                <div className="np-photo__choices">
                  {isTouch && (
                    <label className="np-photo__add">
                      <Camera size={18} aria-hidden="true" />
                      <span>Take photo</span>
                      <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={handlePhoto} />
                    </label>
                  )}
                  <label className="np-photo__add">
                    <ImageIcon size={18} aria-hidden="true" />
                    <span>{isTouch ? 'Choose photo' : 'Add photo'}</span>
                    <input type="file" accept="image/*" className="sr-only" onChange={handlePhoto} />
                  </label>
                </div>
              )}
            </div>
          </section>

          <footer className="np-footer">
            {submitError ? (
              <Notice tone="danger" className="np-footer__message" role="alert">{submitError}</Notice>
            ) : stillNeeded.length > 0 && showErrors ? (
              <p className="np-footer__message np-error-text" role="status">Still needed: {joinWords(stillNeeded)}.</p>
            ) : stillNeeded.length > 0 ? (
              <p className="np-footer__message np-footer__muted">Still needed: {joinWords(stillNeeded)}.</p>
            ) : (
              <p className="np-footer__message np-footer__muted">Ready to create.</p>
            )}

            <div className="np-footer__actions">
              {/* Small screens: step buttons */}
              {step === 'location' ? (
                <>
                  <Button variant="ghost" className="np-only-steps" onClick={close} disabled={isSubmitting}>Cancel</Button>
                  <Button variant="primary" className="np-only-steps" onClick={goToDetails}>Next: details</Button>
                </>
              ) : (
                <Button variant="ghost" className="np-only-steps" onClick={() => setStep('location')} disabled={isSubmitting}>Back</Button>
              )}
              <Button variant="ghost" className="np-only-wide" onClick={close} disabled={isSubmitting}>Cancel</Button>
              <Button
                type="submit"
                variant="primary"
                className={step === 'location' ? 'np-only-wide' : undefined}
                disabled={isSubmitting}
                icon={isSubmitting ? <Spinner size={14} label="Creating" /> : null}
              >
                {isSubmitting ? 'Creating…' : 'Create punch item'}
              </Button>
            </div>
          </footer>
        </form>
      </div>
    </div>
  );
}
