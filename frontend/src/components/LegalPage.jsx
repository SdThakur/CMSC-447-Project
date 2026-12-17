import React, { useEffect } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '../ui';
import './LegalPage.css';

/** Shared layout for Privacy and Terms: one readable column, 72 characters wide. */
export default function LegalPage({ title, effective, intro, sections, onBack }) {
  useEffect(() => {
    window.scrollTo?.(0, 0);
  }, []);

  return (
    <div className="legal-page">
      <article className="legal-page__column">
        {onBack && (
          <Button variant="link" size="sm" icon={<ArrowLeft size={16} aria-hidden="true" />} onClick={onBack} className="legal-page__back">
            Back
          </Button>
        )}
        <h1 className="legal-page__title">{title}</h1>
        <p className="legal-page__meta">{effective}</p>
        <p className="legal-page__intro">{intro}</p>
        {sections.map(({ title: heading, body }) => (
          <section key={heading} className="legal-page__section">
            <h2>{heading}</h2>
            <p>{body}</p>
          </section>
        ))}
      </article>
    </div>
  );
}
