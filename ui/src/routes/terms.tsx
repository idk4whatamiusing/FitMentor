import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, LegalSection } from "@/components/LegalPage";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/terms")({
  head: () =>
    pageHead({
      title: "Terms of Service — FitMentor",
      description:
        "The terms governing FitMentor accounts, health and AI disclaimers, community content, acceptable use, subscriptions, availability, and liability.",
      path: "/terms",
    }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <LegalPage title="Terms of Service" updated="January 2, 2027">
      <LegalSection heading="Agreement">
        <p>
          These Terms of Service (&ldquo;Terms&rdquo;) are a contract between you and FitMentor
          (&ldquo;FitMentor&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo;) for the website and apps at
          app.fitmentor.gt.tc and related services (the &ldquo;Service&rdquo;). By creating an
          account, signing in, or using the Service, you agree to these Terms and to our Privacy
          Policy. If you do not agree, do not create an account or use the Service.
        </p>
        <p>
          Questions about these Terms:{" "}
          <a href="mailto:support@fitmentor.gt.tc" className="underline underline-offset-2">
            support@fitmentor.gt.tc
          </a>
          . Privacy questions:{" "}
          <a href="mailto:privacy@fitmentor.gt.tc" className="underline underline-offset-2">
            privacy@fitmentor.gt.tc
          </a>
          .
        </p>
      </LegalSection>

      <LegalSection heading="Eligibility and accounts">
        <ul>
          <li>
            You must be 18 years old or older — or the age of majority where you live, if higher —
            and legally able to enter this contract. If you register by confirming your age, you
            represent that statement is true.
          </li>
          <li>
            You must provide accurate account information, keep it up to date, and verify your email
            address where required before using features that need a verified account.
          </li>
          <li>
            You are responsible for activity under your account. Keep your password, authenticator,
            recovery codes, passkeys, devices, and session tokens secure; do not share your account.
          </li>
          <li>
            Tell us promptly at privacy@fitmentor.gt.tc if you believe your account has been
            compromised. Use Settings to change your password, manage two-factor authentication and
            passkeys, sign out sessions, or delete your account.
          </li>
          <li>
            We may require verification, impose limits, suspend, or terminate an account that
            appears false, automated, abusive, under-age, or in violation of these Terms.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="The Service">
        <p>
          FitMentor provides fitness logging, workout and meal planning, habit tracking, community
          features, and AI-assisted coaching and guidance. Features may be free, usage-limited, or
          paid. We may add, change, pause, or remove features, models, providers, limits, or content
          at any time. Some features depend on third-party services such as Google sign-in, Polar
          payments, email delivery, cloud hosting, object storage, and third-party exercise media
          hosts.
        </p>
      </LegalSection>

      <LegalSection heading="Health and fitness disclaimer — read carefully">
        <p>
          <strong>
            FitMentor is not a medical provider, doctor, dietitian, physiotherapist, mental-health
            professional, or emergency service. Nothing in the Service is medical advice, diagnosis,
            treatment, or a substitute for professional care.
          </strong>
        </p>
        <ul>
          <li>
            Consult a qualified health professional before starting or changing exercise, diet,
            supplements, or medication, especially if you are pregnant, breastfeeding, injured in
            pain, recovering from illness or surgery, have a heart, metabolic, respiratory,
            musculoskeletal, eating, or other medical condition, or take medication.
          </li>
          <li>
            Stop exercising and seek appropriate help if you feel pain, dizziness, chest discomfort,
            unusual shortness of breath, nausea, or other warning symptoms. In an emergency, contact
            local emergency services or go to the nearest emergency facility; do not rely on
            FitMentor.
          </li>
          <li>
            Plans, targets, estimates, and form or prescription readings may be wrong, incomplete,
            or unsuited to your body and circumstances. You are responsible for checking movements,
            loads, ingredients, allergy risks, medication interactions, and instructions before
            acting on them.
          </li>
          <li>
            Personalization features use information you provide — including any health conditions
            you choose to share — but they cannot know your full medical history and are not safety
            monitoring.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="AI-generated content and automated tools">
        <ul>
          <li>
            Plans, coach replies, meal estimates, transcripts, form reviews, prescription extracts,
            summaries, and other outputs may be generated by AI and labeled or presented as coach or
            AI content in the Service.
          </li>
          <li>
            AI output can hallucinate, omit important warnings, misread images or documents, and
            produce unsafe or inappropriate suggestions. Verify important information independently.
          </li>
          <li>
            Do not rely on AI output for medical, emergency, medication, allergy, injury
            rehabilitation, or other high-risk decisions. Do not trick the coach or other AI
            features into ignoring safety rules, privacy, or these Terms.
          </li>
          <li>
            You are responsible for your prompts, files, and decisions. Only submit content you have
            the right to share, and do not include another person&apos;s private or medical
            information unless you have permission and a lawful basis to share it.
          </li>
          <li>
            We may log, review, filter, limit, or remove prompts, files, and outputs to operate,
            secure, and improve the Service and to enforce these Terms.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="Acceptable use">
        <p>You agree not to:</p>
        <ul>
          <li>
            Break any law, court order, or third-party right, or use the Service to harm anyone.
          </li>
          <li>
            Harass, bully, threaten, stalk, defraud, impersonate, or misrepresent people or
            organizations, including pretending to be FitMentor staff or a medical professional.
          </li>
          <li>
            Post spam, scams, malware, sexual content involving minors, non-consensual intimate
            imagery, or content that is illegal, hateful, violent, or exploitative.
          </li>
          <li>
            Access another person&apos;s account, private messages, files, or data without
            permission; probe, scan, or test the Service for vulnerabilities without authorization;
            or bypass authentication, rate limits, quota, paywalls, bans, or safety controls.
          </li>
          <li>
            Scrape, crawl, bulk-download, reverse engineer, copy, resell, or use the Service or its
            data to build a competing product, except where law expressly permits it and then only
            to the extent permitted.
          </li>
          <li>
            Upload malware, infringing content, another person&apos;s private information, or
            content you do not have the right to share.
          </li>
          <li>
            Use bots, fake accounts, referral abuse, payment abuse, or repeated account creation to
            evade limits, bans, or charges.
          </li>
          <li>
            Interfere with the Service, overload providers, send unwanted messages, or misuse
            notifications, reports, appeals, or community tools.
          </li>
        </ul>
        <p>
          We may remove content, limit features, suspend or terminate accounts, revoke sessions,
          report illegal activity, and cooperate with lawful requests when we reasonably believe
          these rules or safety require it.
        </p>
      </LegalSection>

      <LegalSection heading="Community and your content">
        <p>
          You keep ownership of content you create, subject to the license below. You are
          responsible for your posts, comments, messages, media, profile, and share cards, and for
          having the rights and permissions needed to share them.
        </p>
        <ul>
          <li>
            <strong>Community license:</strong> by submitting content, you grant FitMentor a
            worldwide, non-exclusive, royalty-free license to host, store, reproduce, display,
            distribute to users for whom the feature is intended, sync, adapt for technical
            delivery, back up, moderate, and use the content to operate, secure, and improve the
            Service. This license ends for content when it is deleted from live systems, except
            copies retained in backups, logs, legal holds, or content other users have lawfully
            reshared or downloaded before deletion.
          </li>
          <li>
            <strong>Visibility:</strong> community material may be visible to other users, and
            people you interact with may copy or reshare what you publish. Do not post private
            medical, financial, or identifying information publicly unless you intend others to see
            it.
          </li>
          <li>
            <strong>Direct messages:</strong> messages are intended for the participants, but they
            pass through our systems and may be reviewed by authorized administrators for safety,
            abuse reports, and troubleshooting.
          </li>
          <li>
            <strong>Moderation:</strong> we are not obligated to monitor everything, but we may
            review, hide, remove, or restrict content and accounts at our discretion. Reporting
            systems do not guarantee action.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="Intellectual property and feedback">
        <p>
          FitMentor, the Service interface, software, branding, and original content we provide are
          owned by us or our licensors and are protected by law. These Terms do not transfer
          ownership to you. You may use the Service only as permitted here.
        </p>
        <p>
          If you send suggestions or feedback, we may use them without restriction or payment.
          Exercise demonstration media and other third-party materials remain subject to their
          respective licenses and attributions.
        </p>
      </LegalSection>

      <LegalSection heading="Paid plans, billing, cancellation, and refunds">
        <ul>
          <li>
            Paid plans are sold and processed by Polar. The price, billing period, taxes where
            applicable, renewal terms, and trial or promotional terms shown at checkout control that
            purchase.
          </li>
          <li>
            Unless a plan states otherwise, a paid subscription renews automatically until
            cancelled. Cancelling stops future renewals through Polar; benefits may continue until
            the end of the paid period. Removing FitMentor from a device does not cancel billing.
          </li>
          <li>
            Deleting your FitMentor account does not automatically cancel an active paid
            subscription. Cancel in Plan &amp; billing / through Polar first if you do not want
            future charges.
          </li>
          <li>
            We may change prices or plan limits with notice in the Service or by email where
            required. A price change applies from the next renewal after notice unless law requires
            otherwise.
          </li>
          <li>
            Refunds, chargebacks, failed payments, and payment disputes are handled under
            Polar&apos;s checkout terms and applicable law. Contact support@fitmentor.gt.tc for help
            identifying a charge. Nothing here removes a refund or consumer right that cannot be
            waived under applicable law.
          </li>
          <li>
            Free-plan and paid-plan AI limits are shown in the Service. Limits may change to manage
            capacity, abuse, and cost; accrued abuse or fraudulent usage may be removed.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="Third-party services and links">
        <p>
          The Service may use or link to third-party services, including Google, Polar, email and
          hosting providers, and exercise-media hosts. We do not control those services and are not
          responsible for their availability, content, privacy practices, or charges, except as
          required by law. Your use of them is governed by their own terms and policies.
        </p>
      </LegalSection>

      <LegalSection heading="Availability, suspension, and termination">
        <ul>
          <li>
            We may change, suspend, or discontinue any part of the Service, and we do not promise
            that it will always be available, uninterrupted, error-free, or compatible with every
            device.
          </li>
          <li>
            You may stop using the Service at any time. You can delete your account in Settings
            &rarr; Privacy &amp; your data. Deletion is permanent as described in the Privacy
            Policy.
          </li>
          <li>
            We may suspend or terminate access, delete content, or close accounts for violations,
            suspected abuse or fraud, security risk, non-payment, legal requirements, or prolonged
            inactivity where permitted by law. Where appropriate, we will try to give notice, but we
            may act immediately to protect users or the Service.
          </li>
          <li>
            Provisions that by their nature should survive termination — including content licenses
            for already-published material, payment obligations, disclaimers, liability limits, and
            governing-law provisions — will survive.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="Disclaimers">
        <p>
          To the maximum extent permitted by applicable law, the Service and all content and AI
          output are provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, without warranties
          of any kind, whether express or implied, including fitness for a particular purpose,
          accuracy, non-infringement, title, availability, and uninterrupted or error-free
          operation. We do not warrant that generated plans or advice are safe, correct, current, or
          suitable for you.
        </p>
        <p>
          Nothing in these Terms excludes or limits liability or consumer rights that cannot be
          limited under applicable law. If you live in a jurisdiction that gives you stronger
          protections, those protections prevail to the extent required.
        </p>
      </LegalSection>

      <LegalSection heading="Limitation of liability and responsibility for misuse">
        <p>
          To the maximum extent permitted by applicable law, FitMentor will not be liable for
          indirect, incidental, special, consequential, punitive, lost-profit, lost-data,
          personal-injury, or property-damage losses arising from use of the Service or reliance on
          content or AI output, even if advised of the possibility. Our total liability arising from
          the Service will not exceed the greater of the amount you paid us for the Service in the
          12 months before the claim or the minimum amount that cannot be limited under applicable
          law.
        </p>
        <p>
          You are responsible for your use of the Service, your content, and compliance with these
          Terms. You agree to reimburse FitMentor for third-party claims and reasonable costs caused
          by your unlawful content, misuse, infringement, or violation of these Terms, to the extent
          permitted by law.
        </p>
      </LegalSection>

      <LegalSection heading="Privacy">
        <p>
          Our Privacy Policy explains how we handle personal information, including health
          information you choose to share and files you submit to AI features. By using the Service,
          you acknowledge that policy. If these Terms and the Privacy Policy conflict, the Privacy
          Policy controls privacy questions and these Terms control service-use questions.
        </p>
      </LegalSection>

      <LegalSection heading="Changes to these Terms">
        <p>
          We may update these Terms as the Service evolves. We will post the revised Terms here with
          a new &ldquo;Last updated&rdquo; date. For material changes, we will make reasonable
          efforts to notify you in the app or by email before they take effect where required.
          Continued use after the effective date constitutes acceptance. If you do not agree to
          revised Terms, stop using the Service and delete your account.
        </p>
      </LegalSection>

      <LegalSection heading="General">
        <ul>
          <li>
            These Terms, together with the Privacy Policy and checkout terms for a paid plan, are
            the entire agreement between you and FitMentor for the Service.
          </li>
          <li>
            If any provision is unenforceable, the rest remains in effect, and the unenforceable
            part will be applied as narrowly as permitted by law.
          </li>
          <li>
            We may assign these Terms in connection with a merger, acquisition, corporate
            reorganization, or sale of assets. You may not assign your account or rights without our
            written consent, except where law prohibits that restriction.
          </li>
          <li>
            Mandatory consumer and privacy rights under the law where you live are preserved.
            Nothing in these Terms chooses a governing law that removes a protection you cannot
            waive.
          </li>
          <li>
            Contact: support@fitmentor.gt.tc for account and terms questions;
            privacy@fitmentor.gt.tc for privacy questions.
          </li>
        </ul>
      </LegalSection>
    </LegalPage>
  );
}
