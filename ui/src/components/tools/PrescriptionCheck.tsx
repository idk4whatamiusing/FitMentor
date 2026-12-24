export function PrescriptionCheck() {
  return (
    <div className="mt-7">
      <h2 className="text-xl font-semibold">Prescription activity check</h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
        Automatic prescription reading is unavailable. FitMentor does not upload or analyze
        prescription images.
      </p>
      <div className="mt-5 max-w-2xl rounded-2xl border border-border bg-secondary p-4 text-sm leading-relaxed">
        <p className="font-semibold">Review activity instructions manually</p>
        <ul className="mt-2 list-disc space-y-2 pl-5">
          <li>Read the original prescription or ask your pharmacist which activities are restricted.</li>
          <li>Note any limits on lifting, running, bending or driving.</li>
          <li>Ask your clinician before changing your training plan or returning to exercise.</li>
        </ul>
      </div>
      <p className="mt-5 max-w-2xl text-xs leading-relaxed text-muted-foreground">
        FitMentor does not provide diagnosis or medical clearance.
      </p>
    </div>
  );
}
