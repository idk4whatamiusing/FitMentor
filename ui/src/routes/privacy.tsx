import { createFileRoute } from "@tanstack/react-router";
import { LegalPage, LegalSection } from "@/components/LegalPage";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/privacy")({
  head: () =>
    pageHead({
      title: "Privacy Policy — FitMentor",
      description:
        "How FitMentor collects, uses, shares, retains, and protects your account, fitness, health, community, payment, and technical data — and the controls available to you.",
      path: "/privacy",
    }),
  component: PrivacyPage,
});

function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="January 2, 2027">
      <LegalSection heading="Who we are and who this policy covers">
        <p>
          This Privacy Policy explains how FitMentor (&ldquo;FitMentor&rdquo;, &ldquo;we&rdquo;,
          &ldquo;us&rdquo;) collects, uses, shares, retains, and protects personal information when
          you use our website and apps at app.fitmentor.gt.tc (the &ldquo;Service&rdquo;). It
          applies to visitors, registered users, and mobile app users.
        </p>
        <p>
          For questions, corrections, deletion requests, consent withdrawal, or complaints, contact
          us at{" "}
          <a href="mailto:privacy@fitmentor.gt.tc" className="underline underline-offset-2">
            privacy@fitmentor.gt.tc
          </a>
          . For general account help, contact{" "}
          <a href="mailto:support@fitmentor.gt.tc" className="underline underline-offset-2">
            support@fitmentor.gt.tc
          </a>
          .
        </p>
      </LegalSection>

      <LegalSection heading="Information at a glance">
        <ul>
          <li>
            <strong>We collect what you give us.</strong> That includes your account details,
            profile and fitness information, health conditions you choose to share, logs, meals,
            workouts, coach conversations, community content, payment status, and uploaded files.
          </li>
          <li>
            <strong>Health information is optional.</strong> You choose whether to tell us about a
            health condition. We ask for explicit consent during onboarding before we store the
            conditions you select, and you can remove them later in Settings.
          </li>
          <li>
            <strong>AI processing is part of the Service.</strong> When you use the coach or an AI
            tool, relevant profile, log, plan, message, and attachment information may be sent to
            inference services we operate on AWS to generate a response.
          </li>
          <li>
            <strong>Community content is visible by design.</strong> Posts, comments, reactions,
            profiles, and other community activity may be visible to other FitMentor users. Direct
            messages are shared with the participants and handled by our systems for delivery and
            safety.
          </li>
          <li>
            <strong>We do not sell your personal information.</strong> We share information only as
            needed to run the Service, with people and providers you interact with, for security and
            legal reasons, or with your consent.
          </li>
          <li>
            <strong>You control export and deletion.</strong> Signed-in users can export their data
            and delete their account from Settings &rarr; Privacy &amp; your data.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="Information we collect">
        <ul>
          <li>
            <strong>Account information:</strong> your name, email address, account identifiers, and
            whether your email is verified. If you sign up with Google, Google provides your Google
            account identifier, email address, and name after you authorize sign-in. If you sign up
            with email and password, we store a salted, hashed password — never the password itself.
            We also store your signup source or referral code if you provide one.
          </li>
          <li>
            <strong>Security information:</strong> email verification state; hashed password-reset
            and verification tokens; passkey metadata (credential identifiers, names, creation and
            last-used dates — not usable private keys); whether two-factor authentication is
            enabled; encrypted two-factor secrets and hashed recovery codes; sign-in attempt
            counters used for rate limiting; ban status and appeal messages; and limited
            administrator audit records describing administrative actions.
          </li>
          <li>
            <strong>Profile and fitness information:</strong> the details you enter during setup or
            in Settings, including age, gender, height, weight, goal, training place, experience,
            diet, training days, food budget, notification preferences, avatar choice, and health
            conditions you choose to share.
          </li>
          <li>
            <strong>Activity and generated content:</strong> daily water, sleep, steps, protein,
            workout, and weight logs; meal entries; workout completions; streaks and milestones;
            generated meal plans, workout plans, BMI advice, sleep advice, injury advice, and form
            advice; and your subscription and AI-usage counters.
          </li>
          <li>
            <strong>Coach and AI-tool information:</strong> coach sessions and messages; facts and
            summaries derived from your conversations to personalize future responses; and files you
            submit to AI tools, such as meal photos, exercise-form videos or frames, prescription
            photos or PDFs, voice notes, images, audio recordings, and PDFs. Some files are
            processed transiently for one AI request, after which the original upload is deleted as
            described under &ldquo;Retention&rdquo;.
          </li>
          <li>
            <strong>Community information:</strong> communities you create or join, posts, comments,
            thread replies, likes, votes and poll choices, follows, blocks, reports, notifications,
            direct messages, uploaded media, share cards, and profile information you make visible
            in the community.
          </li>
          <li>
            <strong>Payment information:</strong> if you buy a paid plan, Polar processes checkout
            and may provide us your subscription tier and status, customer and subscription
            identifiers, product or price identifiers, renewal dates, and webhook event information.
            We do not receive or store your full card number.
          </li>
          <li>
            <strong>Technical and device information:</strong> information needed to deliver and
            secure the Service, such as IP address, browser or app platform, device and request
            metadata in server and security logs, and timestamped request identifiers. Our providers
            generate some of these logs automatically when you visit or use the Service.
          </li>
          <li>
            <strong>Local device storage:</strong> on web and in the mobile app, we store limited
            information on your device to remember preferences and cached account data — for example
            theme choice, cached habits and logs, notification and broadcast dismissal choices,
            subscription display state, selected plan intent, referral source, security-prompt
            acknowledgement, and biometric-unlock preference. On mobile, your session token is kept
            in secure storage when available. You can clear browser or app storage through your
            device settings.
          </li>
          <li>
            <strong>Aggregate usage information:</strong> we record aggregate counts for things such
            as landing-page visits and referral sources, logins by platform, feature usage, quota
            denials, passkey and two-factor adoption, messages sent, and AI usage. These counters
            are used for operations, abuse prevention, capacity planning, and product improvement.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="Where information comes from">
        <ul>
          <li>
            Directly from you, when you sign up, complete onboarding, use features, or contact us.
          </li>
          <li>
            From Google, when you choose Google sign-in and authorize FitMentor to receive your
            basic account details.
          </li>
          <li>
            From Polar, when checkout or subscription webhooks tell us a plan purchase, renewal,
            cancellation, or payment status changed.
          </li>
          <li>
            From other users, when they interact with you in community features — for example,
            followers, replies, reactions, direct messages, reports, blocks, or community
            memberships.
          </li>
          <li>
            Automatically from your browser or device and our hosting providers, when you access the
            Service.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="How we use information">
        <p>We use personal information to:</p>
        <ul>
          <li>Create, verify, secure, and administer your account and sessions.</li>
          <li>
            Authenticate you and prevent account takeover, fraud, abuse, and unauthorized access.
          </li>
          <li>Personalize workouts, meal plans, targets, reminders, and coach responses.</li>
          <li>
            Process files and requests you send to AI features and generate, save, or deliver the
            resulting plans, estimates, transcripts, reviews, or advice.
          </li>
          <li>
            Operate community features, deliver notifications and messages, and moderate content.
          </li>
          <li>
            Provide paid plans, enforce usage limits, process legitimate payment events, and prevent
            duplicate entitlements.
          </li>
          <li>
            Send transactional email, such as email verification, password resets, and security
            notices.
          </li>
          <li>
            Debug failures, monitor reliability and security, enforce rate limits and bans, and
            improve the Service.
          </li>
          <li>Understand aggregate usage and decide what features to build or improve.</li>
          <li>Comply with legal obligations and protect users, the Service, and our rights.</li>
        </ul>
        <p>
          Depending on where you live, we rely on your consent, the contract needed to provide the
          Service, our legitimate interests in operating and securing FitMentor, and legal
          obligations as the applicable basis for processing.
        </p>
      </LegalSection>

      <LegalSection heading="Health information and explicit consent">
        <p>
          Health and fitness information can be sensitive. During onboarding, the
          &ldquo;Health&rdquo; step is optional: you may select what applies, select &ldquo;None —
          I&apos;m healthy&rdquo;, or leave every option unselected. If you select any option, we
          ask you to confirm your consent before continuing. That consent permits us to store and
          use the selected information to personalize and safety-check workouts, meal plans, tool
          advice, and coach guidance.
        </p>
        <ul>
          <li>
            <strong>Do not share more than you need to.</strong> Never upload another person&apos;s
            medical records, prescription, image, voice recording, or other private files unless you
            have the right to share them. Remove information you do not want processed before
            attaching it to the coach or an AI tool.
          </li>
          <li>
            <strong>Withdraw consent.</strong> You can remove or change health conditions in
            Settings &rarr; Personal details, stop using AI attachments, or delete your account.
            Withdrawal stops future use of that information for personalization, but it does not
            undo processing or sharing already completed, visible community content already
            published, or retention required for security, backups, or legal reasons.
          </li>
          <li>
            <strong>Not medical care.</strong> Health information you provide helps tailor general
            fitness content; it does not turn FitMentor into a medical provider and the Service does
            not diagnose, treat, or monitor a medical condition.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="AI processing">
        <p>
          FitMentor&apos;s coach and AI tools produce plans, estimates, reviews, transcripts, and
          other generated output. To generate a response, we may send bounded context to inference
          services we operate on AWS, including relevant parts of your profile, targets, recent
          logs, selected plan information, conversation history, stored coach facts or summaries,
          and the text or media extracted from a file you submit.
        </p>
        <p>
          Generated output may be inaccurate, incomplete, outdated, or unsuitable for you. It is
          AI-generated content, not advice from a doctor, dietitian, physiotherapist, or other
          licensed professional. Review it using your own judgment and qualified professional
          guidance before acting on it.
        </p>
      </LegalSection>

      <LegalSection heading="How information is shared">
        <p>We share personal information in these situations:</p>
        <ul>
          <li>
            <strong>With other users, as the feature intends.</strong> Community posts, comments,
            reactions, profiles, leaderboard information you contribute to, follows, and community
            memberships may be visible to other users. Direct messages are available to the
            participants and to our systems and authorized administrators when needed for delivery,
            safety, abuse prevention, or troubleshooting.
          </li>
          <li>
            <strong>With service providers.</strong> We use providers only to operate the Service:
            Cloudflare for hosting, content delivery, and edge security; Amazon Web Services for
            Lambda, DynamoDB, S3 media storage, and our inference services; Google for sign-in;
            Resend for transactional email; Polar for hosted checkout, subscriptions, and payment
            webhooks. These providers process information under their own terms and our
            instructions.
          </li>
          <li>
            <strong>When you open third-party content.</strong> Some exercise demonstration media is
            loaded from third-party hosts. If you open or play it, that host receives the technical
            information needed to deliver the media, such as your IP address and browser details.
          </li>
          <li>
            <strong>For security and legal reasons.</strong> We may disclose information if required
            by law or valid legal process, or when reasonably necessary to investigate abuse or
            fraud, protect users and the Service, enforce our Terms, or respond to an emergency.
          </li>
          <li>
            <strong>With your consent.</strong> We may share information for a purpose you clearly
            approve.
          </li>
        </ul>
        <p>
          We do not sell personal information and we do not share it for third-party advertising.
        </p>
      </LegalSection>

      <LegalSection heading="Cookies and similar storage">
        <ul>
          <li>
            <strong>Strictly necessary session cookie:</strong> after sign-in, we set an HttpOnly,
            Secure, SameSite=Strict session cookie so the web app can recognize you. The cookie
            itself is set for 7 days; the API session token inside it expires sooner if it is
            revoked and may otherwise remain valid for the token lifetime configured by the API
            (currently up to 30 days).
          </li>
          <li>
            <strong>Admin cookie:</strong> administrators receive a separate short-lived HttpOnly
            cookie (currently set for 2 hours) after the admin unlock flow.
          </li>
          <li>
            <strong>Local storage:</strong> preferences and cached feature data described above are
            stored on your device so the app can remember choices and work efficiently between
            visits.
          </li>
          <li>
            <strong>No advertising trackers:</strong> as of the effective date of this policy, we do
            not use advertising cookies, Meta Pixel, or Google Analytics in FitMentor. If we add
            non-essential analytics or marketing trackers, we will update this policy and, where
            required, obtain consent before they run.
          </li>
        </ul>
        <p>
          Blocking strictly necessary cookies or clearing storage may sign you out or break features
          that depend on saved preferences or cached logs.
        </p>
      </LegalSection>

      <LegalSection heading="Retention">
        <ul>
          <li>
            <strong>Account and profile data:</strong> kept while your account is active and as
            needed thereafter for security, dispute resolution, backups, and legal obligations. You
            can delete it sooner by deleting your account.
          </li>
          <li>
            <strong>Verification and reset links:</strong> email-verification tokens expire after 24
            hours; password-reset tokens expire after 1 hour. Both are single-use.
          </li>
          <li>
            <strong>Security challenges and sign-in attempts:</strong> two-factor challenges expire
            after 5 minutes. Hourly sign-in attempt counters are used for rate limiting and expire
            after about 2 hours.
          </li>
          <li>
            <strong>AI-upload files:</strong> files submitted only for transient AI processing are
            deleted after processing. As a backstop, unused transient AI uploads expire under a
            1-day lifecycle rule. Files you choose to save as account or community media — such as
            avatars, post media, and saved meal previews — remain until you remove them, the service
            deletes them, or your account is deleted.
          </li>
          <li>
            <strong>Analytics counters:</strong> daily landing, login-platform, feature, and usage
            counters expire after 90 days.
          </li>
          <li>
            <strong>Backups and versions:</strong> DynamoDB point-in-time backups cover a 35-day
            recovery window. S3 object versions from the versioned media bucket expire after 90 days
            (1 day for transient AI uploads), subject to earlier deletion.
          </li>
          <li>
            <strong>Account deletion tombstone:</strong> when an account is permanently deleted, we
            keep a short-lived tombstone keyed by account subject for 30 days so a stale session
            cannot accidentally recreate the account. It stores no profile, content, or credentials.
          </li>
          <li>
            <strong>Administrator audit records:</strong> limited records of administrative actions
            (who acted, when, on which account ID, and what action was taken) are retained for
            security and accountability and legal obligations.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="Your choices and rights">
        <p>Depending on your location and applicable law, you may have rights to:</p>
        <ul>
          <li>Know what personal information we hold and request a copy of it.</li>
          <li>Correct inaccurate or incomplete information.</li>
          <li>Delete information or your account.</li>
          <li>
            Withdraw consent for consent-based processing, including health-data personalization.
          </li>
          <li>Receive certain information in a portable format.</li>
          <li>Object to, restrict, or ask us to explain certain processing.</li>
          <li>Complain to your competent privacy or data-protection authority.</li>
        </ul>
        <p>Here is how to exercise common controls today:</p>
        <ul>
          <li>
            <strong>Export your data:</strong> go to Settings &rarr; Privacy &amp; your data &rarr;
            Download data. The export is a JSON file containing your profile, logs, meals, plans,
            workout completions, coach sessions and messages, coach facts and summaries,
            subscriptions, community content and messages, appeals, and links to your uploaded
            media. Password hashes, two-factor secrets, recovery codes, and passkey private material
            are never included. Media download links in an export are short-lived.
          </li>
          <li>
            <strong>Edit your information:</strong> update your name, body details, health
            conditions, preferences, password, two-factor settings, passkeys, and blocked accounts
            in Settings.
          </li>
          <li>
            <strong>Delete your account:</strong> go to Settings &rarr; Privacy &amp; your data
            &rarr; Delete account and confirm. Deletion permanently removes your account record,
            profile, logs, meals, plans, coach history and memory, community content and messages,
            uploaded media, auth and security records, and subscription records held by FitMentor.
            Backup and versioned copies expire under the retention periods above. Deleting your
            FitMentor account does not itself cancel a paid subscription with Polar; cancel first if
            needed.
          </li>
          <li>
            <strong>Sign out and revoke sessions:</strong> signing out ends this device/session;
            password changes and resets revoke other sessions for the account.
          </li>
          <li>
            <strong>Contact us:</strong> email privacy@fitmentor.gt.tc. We may need to verify your
            identity before acting on a request and will respond within the timeframe required by
            the law that applies to you.
          </li>
        </ul>
      </LegalSection>

      <LegalSection heading="Email and notifications">
        <p>
          We send only account and security email needed to operate FitMentor — for example, email
          verification, password resets, and security notices. As of the effective date of this
          policy, we do not send marketing email. In-app notification preferences control community
          notifications such as replies, reshares, and new followers; they do not control essential
          account-security email.
        </p>
      </LegalSection>

      <LegalSection heading="Security">
        <p>
          We use HTTPS, HttpOnly Secure SameSite=Strict session cookies, hashed passwords, encrypted
          two-factor secrets, short-lived signed session tokens with server-side revocation, access
          controls, rate limiting, encrypted storage, database backup and deletion protections, and
          private object storage with signed media URLs. No system is completely secure, and we
          cannot guarantee absolute security. Protect your password, authenticator, recovery codes,
          and devices, and contact us promptly if you suspect unauthorized access.
        </p>
      </LegalSection>

      <LegalSection heading="International transfers">
        <p>
          FitMentor currently stores application data and media with AWS in the Asia Pacific
          (Mumbai) region. Cloudflare delivery and security services may process requests globally.
          Google, Resend, and Polar may process information in their own locations. If you use
          FitMentor from outside India, your information may be transferred to and processed in
          India or another country where we or our providers operate. By using the Service, you
          understand that your information may be transferred as described in this policy.
        </p>
      </LegalSection>

      <LegalSection heading="Age limit">
        <p>
          FitMentor is intended for adults. You must be 18 years old or older — or the age of
          majority where you live, if higher — to create an account. We do not knowingly allow
          children to use the Service. If you believe a child has provided personal information to
          us, contact privacy@fitmentor.gt.tc so we can review and delete it.
        </p>
      </LegalSection>

      <LegalSection heading="Changes to this policy">
        <p>
          We may update this policy when the Service, our providers, or legal requirements change.
          We will post the revised policy on this page with a new &ldquo;Last updated&rdquo; date.
          For material changes, we will make reasonable efforts to notify you in the app or by email
          before the change takes effect where required by law. Continued use after the effective
          date means the revised policy applies to your use of the Service.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
