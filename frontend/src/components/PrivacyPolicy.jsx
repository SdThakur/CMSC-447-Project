import React from 'react';
import LegalPage from './LegalPage';

const SECTIONS = [
  {
    title: "Information We Collect",
    body: `We collect information you provide directly: name, work email, company name, and role when you register. We also collect project data you create — blueprints, punch pins, photos, field reports, and comments — solely to provide the PunchList Pro service. Usage data (page views, feature interactions, browser type, device class) is collected anonymously for product improvement.`
  },
  {
    title: "How We Use Your Information",
    body: `Your data is used exclusively to operate, maintain, and improve PunchList Pro. We do not sell, rent, or share your personal information with third parties for marketing. We may share data with service providers acting on our behalf (cloud hosting, error monitoring) under strict confidentiality agreements.`
  },
  {
    title: "Data Security",
    body: `All data is transmitted over TLS 1.2+. Passwords are hashed with bcrypt (never stored in plain text). Access tokens use short-lived JWTs. We enforce connection pooling and rate limiting at the API layer. Sensitive credentials are managed via environment secrets and never committed to source control.`
  },
  {
    title: "Cookies & Local Storage",
    body: `PunchList Pro uses browser localStorage and sessionStorage to cache project data for offline-first operation. We do not use third-party advertising cookies. Analytics, if enabled, use privacy-preserving aggregation with no cross-site tracking.`
  },
  {
    title: "Your Rights",
    body: `You may request access to, correction of, or deletion of your personal data at any time. Account deletion removes all personal information and associated project records within 30 days. To exercise these rights, contact privacy@punchlistpro.com.`
  },
  {
    title: "Contact",
    body: `Questions about this policy? Contact our privacy team at privacy@punchlistpro.com. For general support, use the in-app feedback button or email support@punchlistpro.com.`
  },
];

export default function PrivacyPolicy({ onBack }) {
  return (
    <LegalPage
      title="Privacy policy"
      effective="Effective October 1, 2026. Last updated October 1, 2026."
      intro={'PunchList Pro ("we", "us") takes your privacy seriously. This policy explains what data we collect, how we use it, and your rights as a user of our construction field management platform.'}
      sections={SECTIONS}
      onBack={onBack}
    />
  );
}
