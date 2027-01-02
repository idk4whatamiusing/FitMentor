import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, LegalSection } from "@/components/LegalPage";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/terms")({
  head: () =>
    pageHead({
      title: "Terms of Service — FitMentor",
      description:
        "The rules for using FitMentor, including accounts, health disclaimers, community content, AI-generated guidance, and subscriptions.",
      path: "/terms",
    }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <LegalPage title="Terms of Service" updated="January 2, 2027">
      <LegalSection heading="Overview">
        <p>
          These terms describe the rules for using FitMentor. By creating an account or using the
          app, you agree to them. Final jurisdiction-specific terms, governing law, and contact
          details still require legal review.
        </p>
      </LegalSection>

      <LegalSection heading="Accounts and security">
        <ul>
          <li>Provide accurate information and keep it up to date.</li>
          <li>
            Keep your password, authenticator, recovery codes, and passkeys secure. You are
            responsible for activity performed through your account.
          </li>
          <li>
            Notify us promptly if you believe your account is compromised, and use Settings to
            change your password or sign out sessions.
          </li>
          <li>You must be able to form a binding contract where you live to use the service.</li>
        </ul>
      </LegalSection>

      <LegalSection heading="Health and fitness disclaimer">
        <p>
          FitMentor provides general fitness, nutrition, and habit information and AI-generated
          suggestions. It is not a medical provider and does not provide medical advice, diagnosis,
          or treatment. Generated plans and coach replies can be inaccurate or incomplete. Consult a
          qualified health professional before starting or changing a diet, supplement, or exercise
          program, especially if you are pregnant, injured, have a medical condition, or take
          medication. Stop exercising if you feel pain, dizziness, or discomfort.
        </p>
      </LegalSection>

      <LegalSection heading="Acceptable use">
        <ul>
          <li>Do not break the law, harass or threaten others, impersonate people, or post spam.</li>
          <li>
            Do not upload malware, infringing content, or content that violates others&apos; privacy.
          </li>
          <li>
            Do not scrape, reverse engineer, overload, or interfere with the service or other users.
          </li>
          <li>
            We may remove content, limit features, or suspend accounts that violate these rules or
            create safety or security risk.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="Your content and community">
        <p>
          You keep ownership of the content you create. You grant FitMentor a limited license to
          host, display, sync, and process that content to operate the service. You are responsible
          for what you post and for having the rights to share it. Community posts and profile
          details you make visible can be seen by other users.
        </p>
      </LegalSection>

      <LegalSection heading="AI-generated content">
        <p>
          Plans, tool advice, and coach replies are generated automatically and may be inaccurate.
          Use your judgment and professional guidance before acting on them. Do not rely on the
          service for emergency or medical decisions.
        </p>
      </LegalSection>

      <LegalSection heading="Payments and subscriptions">
        <p>
          Paid plans are sold through our payment provider (Polar). Prices, billing cadence,
          renewal, and cancellation mechanics are shown at checkout. Deleting your FitMentor account
          does not automatically cancel an active subscription; cancel it in Plan &amp; billing
          first.
        </p>
      </LegalSection>

      <LegalSection heading="Ending use and account deletion">
        <p>
          You can stop using FitMentor at any time and delete your account in Settings &rarr;
          Privacy &amp; your data. Deletion is permanent and removes your personal data and media as
          described in the Privacy Policy. We may suspend or terminate accounts for violations,
          legal requirements, or security risk.
        </p>
      </LegalSection>

      <LegalSection heading="Availability and disclaimers">
        <p>
          The service is provided &ldquo;as is&rdquo; and may change, pause, or have errors. To the
          extent permitted by applicable law, we disclaim implied warranties and are not liable for
          indirect or consequential losses arising from use of the service. Nothing in these terms
          limits rights that cannot be limited under applicable law. Final liability wording will
          be completed with counsel.
        </p>
      </LegalSection>

      <LegalSection heading="Changes">
        <p>
          We may update these terms as the service evolves. Material changes will be reflected on
          this page with a new updated date. Continued use after an update means you accept the
          revised terms.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
