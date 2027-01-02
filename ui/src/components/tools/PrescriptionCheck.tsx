import { useState } from "react";
import { FileText, ImagePlus, Sparkles } from "lucide-react";
import { reviewAiMedia, uploadAiBlob, type AiAttachment } from "@/services/ai-media";

type PrescriptionResult = {
  extracted_text: string;
  restrictions: string[];
  warnings: string[];
};

export function PrescriptionCheck() {
  const [attachment, setAttachment] = useState<AiAttachment | null>(null);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PrescriptionResult | null>(null);
  const [status, setStatus] = useState("");

  async function stage(file: File) {
    setBusy(true);
    setResult(null);
    setStatus("Uploading…");
    try {
      const uploaded = await uploadAiBlob(file);
      setAttachment(uploaded);
      setFileName(file.name);
      setStatus("Uploaded. Tap Read prescription to extract the activity restrictions.");
    } catch (error) {
      setAttachment(null);
      setStatus(error instanceof Error ? error.message : "Upload failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function readPrescription() {
    if (!attachment || busy) return;
    setBusy(true);
    setStatus("Reading with AI… this can take a minute.");
    try {
      const reviewed = await reviewAiMedia("prescription", [attachment]);
      setResult(reviewed.result as unknown as PrescriptionResult);
      setStatus("");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "AI reading is unavailable right now.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-7">
      <h2 className="text-xl font-semibold">Prescription activity check</h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
        Upload a photo of your prescription (or a PDF with a text layer) and FitMentor AI will
        extract the activity restrictions it can read. Your file is processed once, then deleted —
        always check the original with your clinician or pharmacist before changing training.
      </p>

      <div className="mt-5 flex max-w-2xl flex-wrap items-center gap-3">
        <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full bg-foreground px-5 text-sm font-semibold text-background">
          {attachment ? <FileText className="h-4 w-4" /> : <ImagePlus className="h-4 w-4" />}
          {attachment ? "Choose a different file" : "Upload prescription"}
          <input
            type="file"
            accept="image/*,application/pdf"
            className="sr-only"
            disabled={busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) void stage(file);
              event.currentTarget.value = "";
            }}
          />
        </label>
        {attachment ? (
          <button
            type="button"
            onClick={() => void readPrescription()}
            disabled={busy}
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-orange px-5 text-sm font-semibold text-white disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            {busy ? "Reading…" : "Read prescription"}
          </button>
        ) : null}
        {fileName ? <span className="text-sm text-muted-foreground">{fileName}</span> : null}
      </div>

      {status ? (
        <p role="status" className="mt-4 max-w-2xl text-sm">
          {status}
        </p>
      ) : null}

      {result ? (
        <div className="mt-5 max-w-2xl space-y-4">
          <div className="rounded-2xl border border-border bg-secondary p-4 text-sm leading-relaxed">
            <p className="font-semibold">Activity restrictions found</p>
            {result.restrictions.length > 0 ? (
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {result.restrictions.map((item, index) => (
                  <li key={index}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-muted-foreground">
                No clear restrictions were extracted. Read the original prescription carefully.
              </p>
            )}
            {result.warnings.length > 0 ? (
              <>
                <p className="mt-4 font-semibold">Unclear in the image</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-muted-foreground">
                  {result.warnings.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
          <div className="rounded-2xl border border-border p-4 text-sm leading-relaxed">
            <p className="font-semibold">Extracted text</p>
            <p className="mt-2 whitespace-pre-wrap text-muted-foreground">
              {result.extracted_text}
            </p>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            AI extraction can miss or misread words. FitMentor does not provide diagnosis or medical
            clearance — confirm with your clinician before training.
          </p>
        </div>
      ) : (
        <div className="mt-5 max-w-2xl rounded-2xl border border-border bg-secondary p-4 text-sm leading-relaxed">
          <p className="font-semibold">Before you train</p>
          <ul className="mt-2 list-disc space-y-2 pl-5">
            <li>Note any limits on lifting, running, bending or driving.</li>
            <li>Ask your clinician before changing your training plan or returning to exercise.</li>
          </ul>
        </div>
      )}
    </div>
  );
}
