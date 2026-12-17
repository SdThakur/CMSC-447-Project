import React from 'react';
import LegalPage from './LegalPage';

const SECTIONS = [
  {
    title: "Acceptance of Terms",
    body: `By accessing or using PunchList Pro you agree to be bound by these Terms of Service. If you do not agree, do not use the platform. These Terms apply to all users including administrators, general contractors, sub-contractors, and inspectors.`
  },
  {
    title: "Use of the Service",
    body: `PunchList Pro is licensed for professional construction field management. You may not use the service for any unlawful purpose, to harass other users, to upload malicious files, or to reverse-engineer proprietary features. You are responsible for all activity under your account.`
  },
  {
    title: "Account Responsibilities",
    body: `You must provide accurate registration information and keep credentials confidential. You are responsible for all actions taken under your account. Notify us immediately of any unauthorized access at security@punchlistpro.com.`
  },
  {
    title: "Limitation of Liability",
    body: `PunchList Pro is provided "as is." To the maximum extent permitted by law we disclaim all warranties. We are not liable for any indirect, incidental, or consequential damages arising from use of the platform, including data loss or project delays. Our total liability shall not exceed the fees paid in the 3 months prior to the claim.`
  },
  {
    title: "Intellectual Property",
    body: `PunchList Pro and all its components are the intellectual property of PunchList Pro LLC. Your project data — blueprints, punch items, photos, and reports — remains your property. You grant us a limited license to store and process it solely to provide the service.`
  },
  {
    title: "Changes to Terms",
    body: `We may update these Terms with 14 days' notice via email or in-app notification. Continued use after the effective date constitutes acceptance of the updated Terms.`
  },
];

export default function TermsAndConditions({ onBack }) {
  return (
    <LegalPage
      title="Terms and conditions"
      effective="Effective October 1, 2026. Last updated October 1, 2026."
      intro={'Please read these Terms of Service carefully before using PunchList Pro. These Terms govern your access to and use of our enterprise construction field management platform.'}
      sections={SECTIONS}
      onBack={onBack}
    />
  );
}
