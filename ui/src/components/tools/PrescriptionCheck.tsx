import { useEffect, useState } from "react";
import { reviewVision } from "@/services/api-proxy";
import type { PrescriptionReview } from "@/utils/prescription";

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGE_LENGTH = 700_000;

async function prepareDocument(file: File): Promise<string> {
  if (!(file.type.startsWith("image/") || /\.(heic|heif)$/i.test(file.name))) {
    throw new Error("Choose a prescription image.");
  }
  if (file.size > MAX_FILE_BYTES) throw new Error("Choose an image under 15 MB.");
  const url = URL.createObjectURL(file);
  try {
    const photo = new Image();
    await new Promise<void>((resolve, reject) => {
      photo.onload = () => resolve();
      photo.onerror = () => reject(new Error("This image could not be opened. Try a JPEG or PNG."));
      photo.src = url;
    });
    if (!photo.naturalWidth || !photo.naturalHeight) throw new Error("This image is empty.");
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image processing is unavailable on this device.");
    let edge = 1600;
    for (let attempt = 0; attempt < 6; attempt++) {
      const scale = Math.min(1, edge / Math.max(photo.naturalWidth, photo.naturalHeight));
      canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale));
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(photo, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL("image/jpeg", Math.max(0.45, 0.82 - attempt * 0.07));
      if (image.length <= MAX_IMAGE_LENGTH) return image;
      edge = Math.round(edge * 0.8);
    }
    throw new Error("This image is too detailed to analyze. Try a closer photo of the text.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function isReview(value: unknown): value is PrescriptionReview {
  if (!value || typeof value !== "object") return false;
  const result = value as Partial<PrescriptionReview>;
  return (
    typeof result.readable === "boolean" &&
    Array.isArray(result.activityInstructions) &&
    result.activityInstructions.length <= 8 &&
    result.activityInstructions.every((item) => typeof item === "string") &&
    (result.followUp === null || typeof result.followUp === "string")
  );
}

export function PrescriptionCheck() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState("");
  const [review, setReview] = useState<PrescriptionReview | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [consented, setConsented] = useState(false);

  useEffect(() => {
    if (!file) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  async function analyze() {
    if (!file || busy || !consented) return;
    setBusy(true);
    setError("");
    setReview(null);
    setStatus("Reading activity instructions from the image…");
    try {
      const image = await prepareDocument(file);
      const result = await reviewVision({ data: { kind: "prescription", image } });
      if (!isReview(result.prescription)) {
        setError(result.error ?? "Couldn’t read this document. Try a clearer photo.");
        setStatus("");
        return;
      }
      setReview(result.prescription);
      setStatus("Review ready. Compare each line with your document.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn’t analyze this image.");
      setStatus("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-7">
      <h2 className="text-xl font-semibold">Prescription activity check</h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
        Choose a clear photo, then ask AI to find activity instructions written on it. The image is
        sent to OpenRouter and Google only when you press Analyze. FitMentor does not save the image
        or result. The provider may retain it, so cover names and other personal details first.
      </p>
      <label htmlFor="prescription-image" className="mt-5 block text-sm font-semibold">
        Prescription image
      </label>
      <input
        id="prescription-image"
        type="file"
        accept="image/*,.heic,.heif"
        className="mt-2 block min-h-11 w-full rounded-xl border border-border bg-background p-3 text-sm"
        disabled={busy}
        onChange={(event) => {
          const selected = event.currentTarget.files?.[0] ?? null;
          setFile(null);
          setReview(null);
          setStatus("");
          setError("");
          setConsented(false);
          if (!selected) return;
          if (!(selected.type.startsWith("image/") || /\.(heic|heif)$/i.test(selected.name))) {
            setError("Choose an image file.");
          } else if (selected.size > MAX_FILE_BYTES) {
            setError("Choose an image under 15 MB.");
          } else {
            setFile(selected);
          }
        }}
      />
      {preview && !/\.(heic|heif)$/i.test(file?.name ?? "") && (
        <img
          src={preview}
          alt="Selected prescription preview"
          className="mt-4 max-h-96 max-w-full rounded-xl border border-border object-contain"
        />
      )}
      {file && (
        <>
          <label className="mt-4 flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={consented}
              onChange={(event) => setConsented(event.target.checked)}
              disabled={busy}
              className="size-5"
            />
            I agree to send this image to OpenRouter and Google for analysis.
          </label>
          <button
            type="button"
            onClick={() => void analyze()}
            disabled={busy || !consented}
            className="mt-4 min-h-11 rounded-full bg-foreground px-6 text-sm font-semibold text-background disabled:opacity-50"
          >
            {busy ? "Analyzing…" : "Analyze activity instructions"}
          </button>
        </>
      )}
      {status && (
        <p role="status" className="mt-4 text-sm">
          {status}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {error}
        </p>
      )}
      {review && (
        <section
          className="mt-6 border-t border-border pt-6"
          aria-label="Prescription activity notes"
        >
          <h3 className="text-lg font-semibold">What the document says about activity</h3>
          {!review.readable ? (
            <p className="mt-2 text-sm text-muted-foreground">
              The document could not be read reliably. Try a clearer, well-lit photo.
            </p>
          ) : review.activityInstructions.length > 0 ? (
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed">
              {review.activityInstructions.map((instruction, index) => (
                <li key={`${index}-${instruction}`}>{instruction}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              No clear activity instructions were found. This does not mean exercise is safe.
            </p>
          )}
          {review.followUp && (
            <p className="mt-4 text-sm">
              <span className="font-semibold">Follow-up noted:</span> {review.followUp}
            </p>
          )}
          <p className="mt-5 max-w-2xl text-xs leading-relaxed text-muted-foreground">
            AI can misread prescriptions. Check these notes against the original and ask your
            clinician before changing training. This is not a diagnosis or medical clearance.
          </p>
        </section>
      )}
    </div>
  );
}
