import React, { useEffect, useState } from 'react';
import { ChevronDown, HardHat, Lock, MapPin, ScrollText, WifiOff } from 'lucide-react';
import { Button, StatusChip, TradeBadge } from '../ui';
import './LandingPage.css';

/* Sample punch items for the hero sheet. Positions are percentages of the drawing. */
const SAMPLE_PINS = [
  { id: 101, x: 22, y: 30, trade: 'EL', status: 'open', title: 'Conduit junction box left open', room: 'Electrical room 102, grid A-2' },
  { id: 104, x: 57, y: 62, trade: 'MP', status: 'in progress', title: 'Damper actuator missing', room: 'Mechanical shaft, grid B-3' },
  { id: 109, x: 81, y: 26, trade: 'AC', status: 'in review', title: 'Fire door closer rubs the frame', room: 'Office suite A, grid D-1' },
  { id: 88, x: 36, y: 76, trade: 'FP', status: 'resolved', title: 'Sprinkler head blocked by duct', room: 'Corridor 110, grid B-4' },
];

const STEPS = [
  { title: 'Upload the drawings', body: 'Add PDF or image sheets and file them by building and floor.' },
  { title: 'Drop a pin on the defect', body: 'Tap the spot on the sheet, add a photo, pick the trade and a due date.', status: 'open' },
  { title: 'The trade fixes it', body: 'The subcontractor sees the item, does the work and sends photos for review.', status: 'in review' },
  { title: 'The GC signs it off', body: 'Only a general contractor or admin can close the item. Each step is logged.', status: 'resolved' },
];

const FEATURES = [
  { Icon: MapPin, title: 'Pins stay on the spot', body: 'Pins are stored as a position on the sheet, not on the screen, so they stay put at any zoom and on any device.' },
  { Icon: WifiOff, title: 'Works without signal', body: 'Saved sheets open offline. Changes wait on the device and sync when you reconnect.' },
  { Icon: Lock, title: 'Only the GC closes items', body: 'Subcontractors can start work and send it for review. Closing an item needs a general contractor or admin.' },
  { Icon: ScrollText, title: 'Every change is recorded', body: 'Status changes, photos and comments are kept in an activity log with who did what and when.' },
];

const FAQS = [
  {
    q: 'Does it work in basements and concrete cores?',
    a: 'Yes. Sheets you have opened are saved on the device. You can view them and add pins and photos offline, and the changes sync when signal returns.',
  },
  {
    q: 'Can a subcontractor close their own item?',
    a: 'No. A subcontractor can mark an item in progress and send it for review with photos. A general contractor or admin approves it or sends it back.',
  },
  {
    q: 'Which drawing files can I upload?',
    a: 'PDF sheets (including multi-page sets) and images: PNG, JPEG and WebP.',
  },
  {
    q: 'How do people get an account?',
    a: 'There is no public sign-up. An admin invites each person and chooses their role, and an admin approves new accounts before they can see a project.',
  },
  {
    q: 'Do we need to install anything?',
    a: 'No. It runs in the browser on tablets, phones and desktops.',
  },
];

function SheetHero() {
  const [selectedId, setSelectedId] = useState(SAMPLE_PINS[0].id);
  const selected = SAMPLE_PINS.find((p) => p.id === selectedId) || SAMPLE_PINS[0];
  const calloutLeft = selected.x > 55;

  return (
    <figure className="lp-sheet" aria-label="Sample drawing sheet with punch items">
      <div className="lp-sheet__stage">
      <div className="lp-sheet__drawing">
        <svg className="lp-sheet__svg" viewBox="0 0 1000 560" aria-hidden="true" focusable="false">
          <g className="lp-sheet__grid">
            {[120, 360, 620, 880].map((x, i) => (
              <g key={x}>
                <line x1={x} y1="24" x2={x} y2="536" />
                <circle cx={x} cy="24" r="14" />
                <text x={x} y="29">{'ABCD'[i]}</text>
              </g>
            ))}
            {[130, 280, 430].map((y, i) => (
              <g key={y}>
                <line x1="28" y1={y} x2="972" y2={y} />
                <circle cx="28" cy={y} r="14" />
                <text x="28" y={y + 5}>{i + 1}</text>
              </g>
            ))}
          </g>
          <g className="lp-sheet__walls">
            <rect x="80" y="70" width="840" height="420" />
            <line x1="360" y1="70" x2="360" y2="490" />
            <line x1="680" y1="70" x2="680" y2="250" />
            <line x1="680" y1="330" x2="680" y2="490" />
            <line x1="80" y1="300" x2="300" y2="300" />
            <line x1="680" y1="250" x2="920" y2="250" />
            <rect x="440" y="200" width="160" height="150" />
          </g>
          <g className="lp-sheet__doors">
            <path d="M300 300 A60 60 0 0 1 360 240" />
            <path d="M680 330 A60 60 0 0 0 620 270" />
          </g>
          <g className="lp-sheet__labels">
            <text x="220" y="190">Electrical 102</text>
            <text x="220" y="400">Corridor 110</text>
            <text x="520" y="280">Shaft</text>
            <text x="800" y="160">Office suite A</text>
            <text x="800" y="380">Concourse</text>
          </g>
        </svg>

        {SAMPLE_PINS.map((pin) => {
          const isSelected = pin.id === selectedId;
          const closed = pin.status === 'resolved';
          return (
            <button
              key={pin.id}
              type="button"
              className={`lp-pin${isSelected ? ' is-selected' : ''}${closed ? ' is-closed' : ''}`}
              style={{ left: `${pin.x}%`, top: `${pin.y}%` }}
              aria-pressed={isSelected}
              aria-label={`Item ${pin.id}: ${pin.title}`}
              onClick={() => setSelectedId(pin.id)}
            >
              <span className="lp-pin__head type-condensed">{pin.id}</span>
            </button>
          );
        })}

        <div className="lp-sheet__titleblock">
          <span className="type-condensed">A-101</span>
          <span>Ground floor plan, rev 2</span>
        </div>
      </div>
        <div
          className={`lp-callout${calloutLeft ? ' lp-callout--left' : ''}`}
          style={{ '--pin-x': `${selected.x}%`, '--pin-y': `${selected.y}%` }}
          aria-live="polite"
        >
          <div className="lp-callout__head">
            <TradeBadge trade={selected.trade} />
            <span className="lp-callout__num type-condensed">#{selected.id}</span>
            <StatusChip kind="punch" status={selected.status} />
          </div>
          <p className="lp-callout__title">{selected.title}</p>
          <p className="lp-callout__room">{selected.room}</p>
        </div>

      </div>
      <figcaption className="lp-sheet__caption">Tap a pin to see the item.</figcaption>
    </figure>
  );
}

export default function LandingPage({ onLaunchWorkspace, onOpenLogin, onLegalPage }) {
  const [openFaq, setOpenFaq] = useState(0);
  const [demoAvailable, setDemoAvailable] = useState(false);

  useEffect(() => {
    let active = true;
    import('../services/api')
      .then(({ api }) => (typeof api.getDemoStatus === 'function' ? api.getDemoStatus() : false))
      .then((enabled) => { if (active) setDemoAvailable(Boolean(enabled)); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  return (
    <div className="lp-page">
      <header className="lp-nav">
        <a href="#top" className="lp-nav__brand">
          <span className="lp-nav__logo" aria-hidden="true"><HardHat size={16} /></span>
          <span>PunchList Pro</span>
        </a>
        <nav aria-label="Page sections" className="lp-nav__links">
          <a href="#how-it-works">How it works</a>
          <a href="#features">Features</a>
          <a href="#questions">Questions</a>
        </nav>
        <div className="lp-nav__actions">
          <Button variant="secondary" size="sm" onClick={onOpenLogin}>Sign in</Button>
        </div>
      </header>

      <main id="top">
        <section className="lp-hero" aria-labelledby="lp-hero-title">
          <div className="lp-hero__text">
            <h1 id="lp-hero-title" className="lp-hero__title type-condensed">
              Mark defects on the drawing. Track every fix to sign-off.
            </h1>
            <p className="lp-hero__lede">
              PunchList Pro puts each punch item on the sheet where it was found, with photos,
              the trade responsible and who signed it off. It works on site, even without signal.
            </p>
            <div className="lp-hero__actions">
              <Button variant="primary" size="lg" onClick={onOpenLogin}>Sign in</Button>
              {demoAvailable && (
                <Button variant="ghost" size="lg" onClick={onLaunchWorkspace}>Try the demo</Button>
              )}
            </div>
            <p className="lp-hero__note">Accounts are created by your project admin.</p>
          </div>
          <SheetHero />
        </section>

        <section className="lp-section" id="how-it-works" aria-labelledby="lp-steps-title">
          <h2 id="lp-steps-title" className="lp-section__title">How it works</h2>
          <ol className="lp-steps">
            {STEPS.map((step, i) => (
              <li key={step.title} className="lp-step">
                <span className="lp-step__num type-condensed" aria-hidden="true">{i + 1}</span>
                <h3 className="lp-step__title">{step.title}</h3>
                <p className="lp-step__body">{step.body}</p>
                {step.status && <StatusChip kind="punch" status={step.status} />}
              </li>
            ))}
          </ol>
        </section>

        <section className="lp-section" id="features" aria-labelledby="lp-features-title">
          <h2 id="lp-features-title" className="lp-section__title">Built for the site, not the office</h2>
          <ul className="lp-features">
            {FEATURES.map(({ Icon, title, body }) => (
              <li key={title} className="lp-feature">
                <Icon size={20} aria-hidden="true" className="lp-feature__icon" />
                <h3 className="lp-feature__title">{title}</h3>
                <p className="lp-feature__body">{body}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="lp-section" id="questions" aria-labelledby="lp-faq-title">
          <h2 id="lp-faq-title" className="lp-section__title">Questions</h2>
          <div className="lp-faq">
            {FAQS.map((faq, idx) => {
              const isOpen = openFaq === idx;
              const panelId = `lp-faq-${idx}`;
              return (
                <div key={faq.q} className={`lp-faq__item${isOpen ? ' is-open' : ''}`}>
                  <h3 className="lp-faq__q">
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      onClick={() => setOpenFaq(isOpen ? null : idx)}
                    >
                      <span>{faq.q}</span>
                      <ChevronDown size={18} aria-hidden="true" className="lp-faq__chevron" />
                    </button>
                  </h3>
                  <div id={panelId} className="lp-faq__a" hidden={!isOpen}>
                    <p>{faq.a}</p>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="lp-closing" aria-label="Sign in">
          <p>Already on a project? Sign in to see your items.</p>
          <Button variant="secondary" onClick={onOpenLogin}>Sign in</Button>
        </section>
      </main>

      <footer className="lp-footer">
        <span>© 2026 PunchList Pro</span>
        <ul className="lp-footer__links">
          <li><button type="button" onClick={() => onLegalPage('privacy')}>Privacy policy</button></li>
          <li><button type="button" onClick={() => onLegalPage('terms')}>Terms and conditions</button></li>
          <li><a href="https://github.com/SdThakur/CMSC-447-Project" target="_blank" rel="noreferrer">Source code</a></li>
        </ul>
      </footer>
    </div>
  );
}
