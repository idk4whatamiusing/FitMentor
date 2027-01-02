import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, LegalSection } from "@/components/LegalPage";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/privacy")({
  head: () =>
    pageHead({
      title: "Privacy Policy — FitMentor",
      description:
        "How FitMentor collects, uses, stores, and protects your account, fitness, and community data — and the controls available to you.",
      path: "/privacy",
    }),
  component: PrivacyPage,
});

function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="January 2, 2027">
      <LegalSection heading="Overview">
        <p>
          This policy describes what information FitMentor collects, how it is used, and the
          controls available to you. It reflects the data the application currently stores rather
          than a finalized legal position.
        </p>
      </LegalSection>

      <LegalSection heading="Information we collect">
        <ul>
          <li>
            <strong>Account information:</strong> your name, email address, sign-in method (Google or
            email and password), email verification state, and security settings such as two-factor
            authentication status and passkey metadata. We store a hash of your password, not the
            password itself, and protect two-factor secrets and recovery codes.
          </li>
          <li>
            <strong>Profile and fitness information:</strong> details you enter such as age, gender,
            height, weight, goals, dietary preferences, experience, training location or equipment,
            and any health conditions you choose to share, along with daily water, sleep, steps,
            protein, workout, and weight logs.
          </li>
          <li>
            <strong>Plans and tool advice:</strong> generated meal plans, workout plans, BMI, sleep,
            injury, and form advice saved to your account.
          </li>
          <li>
            <strong>AI coach data:</strong> coach chat sessions and messages, plus facts or
            summaries derived from your conversations to personalize future responses. Coach
            requests are processed by third-party AI model providers.
          </li>
          <li>
            <strong>Community and messages:</strong> posts, comments, votes, follows, blocks,
            community memberships, notifications, reports, direct messages, and uploaded media.
            Community posts and profile details you choose to show are visible to other users;
            direct messages are visible to the participants.
          </li>
          <li>
            <strong>Payments:</strong> if you upgrade, checkout is hosted by our payment provider
            (Polar). We store subscription tier, status, customer, and subscription identifiers. We
            do not store full card details.
          </li>
          <li>
            <strong>Technical data:</strong> a strictly necessary session cookie, local storage on
            your device for preferences and offline logs, and operational logs and usage counters
            used for security, rate limiting, and aggregate landing-page analytics.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="How we use information">
        <ul>
          <li>Provide, sync, and secure your account across web and mobile.</li>
          <li>Generate personalized plans, tool advice, and AI coach responses.</li>
          <li>Operate community features, notifications, and content moderation tools.</li>
          <li>Process subscriptions, entitlements, and payment-provider webhooks.</li>
          <li>Prevent abuse, enforce rate limits, debug failures, and understand aggregate usage.</li>
        </ul>
      </LegalSection>

      <LegalSection heading="How information is shared">
        <p>
          We use service providers to run FitMentor, including cloud hosting, database, storage,
          email delivery, Google sign-in, AI model providers for plan and coach features, and Polar
          for payments. Those providers process information to deliver their services to us.
          Community content you publish is visible to other users as designed. We do not sell your
          personal information.
        </p>
      </LegalSection>

      <LegalSection heading="Retention and deletion">
        <p>
          Account and personal data are kept while your account is active. You can delete your
          account in Settings &rarr; Privacy &amp; your data. Deletion removes your account record,
          profile, logs, plans, coach history, community content and messages, uploaded media, and
          sign-in and security records. Backup copies and versioned storage copies expire
          automatically under limited recovery windows. Limited administrative audit records
          (which admin acted, when, and on which account ID, without profile content) are kept for
          security and accountability.
        </p>
      </LegalSection>

      <LegalSection heading="Your controls">
        <ul>
          <li>
            Export a full JSON copy of your data from Settings &rarr; Privacy &amp; your data.
          </li>
          <li>Delete your account and associated personal data from the same screen.</li>
          <li>
            Update your profile, notification preferences, password, two-factor authentication,
            passkeys, and blocked accounts in Settings.
          </li>
          <li>Sign out to revoke your active sessions.</li>
        </ul>
        <p>
          Depending on where you live, you may have additional rights under applicable law. Final
          jurisdiction-specific rights and contact details will be added following legal review.
        </p>
      </LegalSection>

      <LegalSection heading="Security">
        <p>
          We use encrypted connections, hashed passwords, encrypted two-factor secrets, short-lived
          sessions, and access controls. No method of transmission or storage is completely secure,
          so we cannot guarantee absolute security.
        </p>
      </LegalSection>

      <LegalSection heading="Children">
        <p>
          FitMentor is not directed to children. Final age requirements will be specified after
          legal review.
        </p>
      </LegalSection>

      <LegalSection heading="Changes">
        <p>
          We may update this policy as the service changes. Material updates will be reflected on
          this page with a new updated date.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
