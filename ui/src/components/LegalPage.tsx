import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/editorial";

/**
 * Shared layout for the public legal pages. The page copy is maintained with
 * the product so it matches the data the app actually collects and the
 * consent controls it presents.
 */
export function LegalPage({
  title,
  updated,
  children,
}: {
  title: string;
  updated: string;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-4 px-5">
          <Wordmark href="/" />
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back home
          </Link>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="mx-auto max-w-3xl px-5 pb-24 pt-12">
        <p className="label-micro text-burnt">Legal</p>
        <h1 className="mt-3 text-4xl font-semibold leading-[1.02] tracking-[-0.04em] sm:text-5xl">
          {title}
        </h1>
        <p className="mt-3 text-sm text-muted-foreground">Last updated: {updated}</p>
        <div
          role="note"
          className="mt-8 rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground"
        >
          Questions about this document? Email{" "}
          <a
            href="mailto:privacy@fitmentor.gt.tc"
            className="font-medium text-foreground underline underline-offset-2"
          >
            privacy@fitmentor.gt.tc
          </a>{" "}
          for privacy matters or{" "}
          <a
            href="mailto:support@fitmentor.gt.tc"
            className="font-medium text-foreground underline underline-offset-2"
          >
            support@fitmentor.gt.tc
          </a>{" "}
          for account help.
        </div>
        <div className="mt-10 space-y-10">{children}</div>
        <div className="mt-14 flex flex-wrap items-center gap-4 border-t border-border pt-6 text-xs text-muted-foreground">
          <Link to="/privacy" className="underline underline-offset-2 hover:text-foreground">
            Privacy Policy
          </Link>
          <Link to="/terms" className="underline underline-offset-2 hover:text-foreground">
            Terms of Service
          </Link>
          <Link to="/" className="ml-auto hover:text-foreground">
            FitMentor
          </Link>
        </div>
      </main>
    </div>
  );
}

export function LegalSection({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-xl font-semibold tracking-[-0.02em]">{heading}</h2>
      <div className="mt-3 space-y-3 text-sm leading-relaxed text-muted-foreground [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5 [&_strong]:font-medium [&_strong]:text-foreground">
        {children}
      </div>
    </section>
  );
}
