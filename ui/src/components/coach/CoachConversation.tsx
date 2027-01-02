import { useRef, type Dispatch, type RefObject, type SetStateAction } from "react";
import ReactMarkdown from "react-markdown";
import {
  ArrowUp,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  Share2,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import {
  VoicePlayer,
  formatDuration,
  formatFileSize,
  summarizeAttachments,
  type LocalAttachment,
  type Msg,
} from "./coach-shared";

export function CoachConversation({
  messages,
  loading,
  uploading,
  slowHint,
  pendingStatus,
  shareMessage,
  starters,
  send,
  input,
  setInput,
  attachLocked,
  openPaywallPro,
  attachBlob,
  toggleRecording,
  recording,
  uploadKind,
  attachments,
  setAttachments,
  endRef,
}: {
  messages: Msg[];
  loading: boolean;
  uploading: boolean;
  slowHint: boolean;
  pendingStatus: string;
  shareMessage: (content: string) => void;
  starters: string[];
  send: (text: string) => void | Promise<void>;
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  attachLocked: boolean;
  openPaywallPro: () => void;
  attachBlob: (blob: Blob, fileName?: string, durationSec?: number) => Promise<void>;
  toggleRecording: () => void | Promise<void>;
  recording: boolean;
  uploadKind: string | null;
  attachments: LocalAttachment[];
  setAttachments: Dispatch<SetStateAction<LocalAttachment[]>>;
  endRef: RefObject<HTMLDivElement | null>;
}) {
  return (
    <section className="flex min-h-[420px] flex-col overflow-hidden rounded-[2rem] border border-border bg-card max-lg:h-[calc(100dvh-15rem)] lg:min-h-[540px]">
      <div className="flex items-center justify-between border-b border-border px-5 py-4 sm:px-6">
        <div className="flex items-center gap-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-orange text-white">
            <Sparkles className="h-4 w-4" />
          </span>
          <div>
            <p className="text-sm font-semibold">FitMentor Coach</p>
            <p className="flex items-center gap-1.5 text-[10px] uppercase tracking-[0.14em] text-muted-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-orange" /> Online
            </p>
          </div>
        </div>
        <span className="hidden text-[10px] uppercase tracking-[0.14em] text-muted-foreground sm:block">
          {messages.length} messages
        </span>
      </div>

      <div className="flex-1 overflow-y-auto overscroll-contain px-5 py-6 sm:px-6">
        {messages.length === 0 ? (
          <div className="mx-auto max-w-lg">
            <p className="text-2xl font-medium leading-snug tracking-[-0.02em] sm:text-3xl">
              What do you want to fix this week?
            </p>
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              Training, food, recovery, or the week you just missed. Start with one of these or type
              your own.
            </p>
            <div className="mt-6 grid gap-2 sm:grid-cols-2">
              {starters.map((s) => (
                <button
                  key={s}
                  onClick={() => send(s)}
                  className="rounded-2xl border border-border px-4 py-3 text-left text-sm transition-colors hover:border-orange hover:bg-orange/5"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {messages.map((m, i) => (
              <div
                key={i}
                className={m.role === "user" ? "flex justify-end" : "flex justify-start"}
              >
                {m.role === "assistant" ? (
                  <div className="min-w-0 max-w-[92%] rounded-2xl rounded-bl-md bg-secondary px-4 py-3 sm:max-w-[85%]">
                    <p className="label-micro mb-2 text-orange">Coach</p>
                    {m.content || !loading ? (
                      <>
                        <div className="space-y-2 text-sm leading-relaxed [&_code]:rounded [&_code]:bg-background [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-xs [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_pre]:overflow-x-auto [&_table]:block [&_table]:overflow-x-auto [&_img]:max-w-full [&_a]:break-all [&_p]:leading-relaxed [&_strong]:font-semibold [&_ul]:list-disc [&_ul]:pl-5">
                          <ReactMarkdown>{m.content}</ReactMarkdown>
                        </div>
                        <div className="mt-1 flex justify-end">
                          <button
                            onClick={() => shareMessage(m.content)}
                            aria-label="Share this coach message"
                            className="flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-orange"
                          >
                            <Share2 className="h-4 w-4" />
                          </button>
                        </div>
                      </>
                    ) : (
                      <p
                        role="status"
                        className="flex items-center gap-2 text-sm text-muted-foreground"
                      >
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-orange" />
                        {pendingStatus}
                        {slowHint ? " — still working, first use can take a minute" : ""}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="max-w-[85%] rounded-2xl rounded-br-md bg-foreground px-4 py-3 text-sm leading-relaxed text-background">
                    {m.attachments?.length ? (
                      <div className="mb-2 space-y-2">
                        {m.attachments.map((att, ai) =>
                          att.kind === "image" && att.previewUrl ? (
                            <img
                              key={ai}
                              src={att.previewUrl}
                              alt={att.label}
                              className="max-h-64 w-auto rounded-xl"
                            />
                          ) : att.kind === "audio" && att.previewUrl ? (
                            <VoicePlayer key={ai} src={att.previewUrl} label={att.label} />
                          ) : (
                            <div
                              key={ai}
                              className="flex items-center gap-2 rounded-xl border border-current/25 bg-background/10 px-3 py-2"
                            >
                              <FileText className="h-5 w-5 shrink-0" />
                              <div className="min-w-0">
                                <p className="truncate text-xs font-semibold">
                                  {att.fileName ?? att.label}
                                </p>
                                <p className="text-[11px] opacity-70">
                                  {[
                                    att.label,
                                    formatDuration(att.durationSec),
                                    formatFileSize(att.fileSize),
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </p>
                              </div>
                            </div>
                          ),
                        )}
                      </div>
                    ) : null}
                    {m.content && m.content !== summarizeAttachments(m.attachments ?? [])
                      ? m.content
                      : null}
                  </div>
                )}
              </div>
            ))}
            <div ref={endRef} />
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(input);
        }}
        className="border-t border-border p-3 sm:p-4"
      >
        <div className="flex items-center gap-2 rounded-full border border-border bg-background p-1.5 pl-4">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-orange" />
          <input
            id="coach-message"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask your coach…"
            className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:text-sm"
          />
          <label
            className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground sm:h-9 sm:w-9"
            aria-label="Attach image, audio or PDF"
            title={
              attachLocked
                ? "Photo attachments are a Pro feature"
                : "Attach a photo, voice note or PDF"
            }
            onClick={(event) => {
              if (attachLocked) {
                event.preventDefault();
                openPaywallPro();
              }
            }}
          >
            <Paperclip className="h-4 w-4" />
            <input
              id="coach-attach-input"
              type="file"
              accept="image/*,audio/*,application/pdf"
              multiple
              className="sr-only"
              disabled={uploading || loading}
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                void (async () => {
                  for (const file of files) await attachBlob(file, file.name);
                })();
                event.currentTarget.value = "";
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => {
              if (attachLocked) {
                openPaywallPro();
                return;
              }
              void toggleRecording();
            }}
            disabled={loading}
            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors sm:h-9 sm:w-9 ${
              recording ? "bg-orange text-white" : "text-muted-foreground hover:text-foreground"
            }`}
            aria-label={
              attachLocked
                ? "Voice notes are a Pro feature"
                : recording
                  ? "Stop recording"
                  : "Record a voice note"
            }
            title={
              attachLocked
                ? "Voice notes are a Pro feature"
                : recording
                  ? "Stop recording"
                  : "Record a voice note"
            }
          >
            {recording ? <Square className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </button>
          <button
            type="submit"
            disabled={loading || uploading || (!input.trim() && attachments.length === 0)}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-orange text-white transition-transform hover:scale-105 disabled:opacity-40 sm:h-9 sm:w-9"
            aria-label="Send message"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        </div>
        {uploading || recording || attachments.length > 0 ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 px-2">
            {recording ? (
              <span className="text-xs font-semibold text-orange">
                Recording… tap stop to attach
              </span>
            ) : null}
            {uploading ? (
              <span className="text-xs text-muted-foreground">
                Uploading your {uploadKind ?? "file"}…
              </span>
            ) : null}
            {attachments.map((attachment, index) => (
              <span
                key={`${attachment.key}-${index}`}
                className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-secondary py-1 pl-2 pr-1 text-xs font-medium"
              >
                {attachment.kind === "image" ? (
                  <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                ) : attachment.kind === "audio" ? (
                  <Mic className="h-3.5 w-3.5 shrink-0" />
                ) : (
                  <FileText className="h-3.5 w-3.5 shrink-0" />
                )}
                <span className="min-w-0 leading-tight">
                  <span className="block truncate">{attachment.fileName ?? attachment.label}</span>
                  <span className="block text-[10px] text-muted-foreground">
                    {[
                      attachment.label,
                      formatDuration(attachment.durationSec),
                      formatFileSize(attachment.fileSize),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${attachment.label} attachment`}
                  onClick={() => {
                    if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
                    setAttachments((prev) => prev.filter((_, i) => i !== index));
                  }}
                  className="shrink-0 rounded-full p-2.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <p className="mt-2 px-2 text-[11px] text-muted-foreground">
          Only attach files you have the right to share. Photos, voice notes, and PDFs can contain
          health information: they are processed once by FitMentor AI and then deleted, while your
          messages and the coach reply are saved to your account.
        </p>
      </form>
    </section>
  );
}
