"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  Lock,
  MessageSquare,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Type,
  Wand2,
  X,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge, TextArea } from "@/components/ui/primitives";
import { useTRPC } from "@/trpc/client";

type AiSubTab = "editor" | "wordmark" | "chat";

interface AiStudioPanelProps {
  profileId: string;
  profileSlug: string;
  profileDisplayName: string;
  profileTextColor: string;
  profileAccentColor: string;
  isLiteMode: boolean;
  onProfileMutated: () => Promise<void> | void;
  onOpenBilling: () => void;
}

const EDITOR_QUICK_PROMPTS = [
  "Tighten my bio to be punchier and refresh the theme with warm editorial contrast.",
  "Switch to a calm minimalist monochrome style with pill buttons.",
  "Improve my link titles and add clear short subtitles without changing destinations.",
] as const;

function sessionStatusTone(
  status: "PREVIEW" | "APPLIED" | "UNDONE" | "DISCARDED"
): "brand" | "success" | "warning" | "neutral" {
  switch (status) {
    case "PREVIEW":
      return "brand";
    case "APPLIED":
      return "success";
    case "UNDONE":
      return "warning";
    case "DISCARDED":
      return "neutral";
  }
}

export function AiStudioPanel({
  profileId,
  profileSlug,
  profileDisplayName,
  profileTextColor,
  profileAccentColor,
  isLiteMode,
  onProfileMutated,
  onOpenBilling,
}: AiStudioPanelProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [subTab, setSubTab] = useState<AiSubTab>("editor");
  const [feedback, setFeedback] = useState<{ tone: "error" | "success"; text: string } | null>(
    null
  );

  // Page Editor state
  const [editorPrompt, setEditorPrompt] = useState("");

  // Wordmark state
  const [wordmarkTextDraft, setWordmarkTextDraft] = useState<string | null>(null);
  const [wordmarkStyleId, setWordmarkStyleId] = useState<string>("");
  const [generatedWordmarkSvg, setGeneratedWordmarkSvg] = useState<string | null>(null);

  // Visitor Chat draft overrides (null = read from server state)
  const [chatEnabledDraft, setChatEnabledDraft] = useState<boolean | null>(null);
  const [chatGreetingDraft, setChatGreetingDraft] = useState<string | null>(null);
  const [chatInstructionsDraft, setChatInstructionsDraft] = useState<string | null>(null);
  const [chatPromptsDraft, setChatPromptsDraft] = useState<string | null>(null);

  const statusQuery = useQuery(trpc.ai.status.queryOptions({ profileId }));
  const data = statusQuery.data;

  async function refreshAll() {
    await queryClient.invalidateQueries({
      queryKey: trpc.ai.status.queryKey({ profileId }),
    });
    await onProfileMutated();
  }

  const previewEditMutation = useMutation(
    trpc.ai.previewEdit.mutationOptions({
      onSuccess: async (session) => {
        setEditorPrompt("");
        setFeedback({
          tone: "success",
          text: `Preview ready: ${session.summary}`,
        });
        await queryClient.invalidateQueries({
          queryKey: trpc.ai.status.queryKey({ profileId }),
        });
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const applyEditMutation = useMutation(
    trpc.ai.applyEdit.mutationOptions({
      onSuccess: async (session) => {
        setFeedback({
          tone: "success",
          text: `Applied "${session.summary}" to @${profileSlug}. You can 1-click Undo anytime below.`,
        });
        await refreshAll();
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const undoEditMutation = useMutation(
    trpc.ai.undoEdit.mutationOptions({
      onSuccess: async () => {
        setFeedback({
          tone: "success",
          text: `Restored @${profileSlug} to its pre-edit snapshot.`,
        });
        await refreshAll();
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const discardEditMutation = useMutation(
    trpc.ai.discardEdit.mutationOptions({
      onSuccess: async () => {
        setFeedback({ tone: "success", text: "Discarded preview." });
        await queryClient.invalidateQueries({
          queryKey: trpc.ai.status.queryKey({ profileId }),
        });
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const generateWordmarkMutation = useMutation(
    trpc.ai.generateWordmark.mutationOptions({
      onSuccess: async (res) => {
        setGeneratedWordmarkSvg(res.svg);
        setFeedback({
          tone: "success",
          text: "Generated & sanitized SVG wordmark preview. Click Apply to set it in your header.",
        });
        await queryClient.invalidateQueries({
          queryKey: trpc.ai.status.queryKey({ profileId }),
        });
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const saveWordmarkMutation = useMutation(
    trpc.ai.saveWordmark.mutationOptions({
      onSuccess: async (res) => {
        setGeneratedWordmarkSvg(null);
        setFeedback({
          tone: "success",
          text: res.wordmarkEnabled
            ? "Saved sanitized AI wordmark to your profile header."
            : res.wordmarkSvg
              ? "Header wordmark hidden (SVG preserved)."
              : "Removed wordmark from profile header.",
        });
        await refreshAll();
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const saveChatMutation = useMutation(
    trpc.ai.updateChatSettings.mutationOptions({
      onSuccess: async (cfg) => {
        setChatEnabledDraft(null);
        setChatGreetingDraft(null);
        setChatInstructionsDraft(null);
        setChatPromptsDraft(null);
        setFeedback({
          tone: "success",
          text: cfg.enabled
            ? `Visitor AI Chat is live on /${profileSlug} (lazy-loaded & grounded in your public blocks).`
            : "Visitor AI Chat disabled (zero chat code emitted on your public bio).",
        });
        await refreshAll();
      },
      onError: (err) => setFeedback({ tone: "error", text: err.message }),
    })
  );

  const effectiveLite = data?.isLiteMode ?? isLiteMode;
  const aiConfigured = data?.configured ?? false;
  const quota = data?.quota;
  const wordmarkStyles = data?.wordmarkStyles ?? [];
  const activeStyleId = wordmarkStyleId || wordmarkStyles[0]?.id || "";
  const effectiveWordmarkText = wordmarkTextDraft ?? profileDisplayName;
  const maxPromptChars = data?.maxPromptChars ?? 1200;
  const sessions = data?.sessions ?? [];
  const previewSessions = sessions.filter((s) => s.status === "PREVIEW");
  const historySessions = sessions.filter((s) => s.status !== "PREVIEW");

  const savedWordmarkSvg = data?.profileAiState.wordmarkSvg ?? null;
  const savedWordmarkEnabled = data?.profileAiState.wordmarkEnabled ?? false;

  const serverChat = data?.profileAiState.aiChat ?? { enabled: false };
  const effectiveChatEnabled = chatEnabledDraft ?? serverChat.enabled;
  const effectiveChatGreeting = chatGreetingDraft ?? serverChat.greeting ?? "";
  const effectiveChatInstructions = chatInstructionsDraft ?? serverChat.instructions ?? "";
  const effectiveChatPromptsText =
    chatPromptsDraft ?? (serverChat.suggestedPrompts ?? []).join("\n");

  const quotaPercent =
    quota && quota.monthlyLimit > 0
      ? Math.min(100, Math.round((quota.usedTokens / quota.monthlyLimit) * 100))
      : 0;

  function handlePreviewSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFeedback(null);
    if (editorPrompt.trim().length < 3) {
      setFeedback({ tone: "error", text: "Describe the page changes you want to preview." });
      return;
    }
    previewEditMutation.mutate({ profileId, prompt: editorPrompt.trim() });
  }

  function handleGenerateWordmark(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFeedback(null);
    if (!effectiveWordmarkText.trim()) {
      setFeedback({ tone: "error", text: "Enter brand or creator text for the wordmark." });
      return;
    }
    if (!activeStyleId) {
      setFeedback({ tone: "error", text: "Select a wordmark style preset." });
      return;
    }
    generateWordmarkMutation.mutate({
      profileId,
      text: effectiveWordmarkText.trim(),
      styleId: activeStyleId,
      inkColor: profileTextColor,
      accentColor: profileAccentColor,
    });
  }

  function handleSaveChatSettings(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setFeedback(null);
    const suggestedPrompts = effectiveChatPromptsText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 3);

    saveChatMutation.mutate({
      profileId,
      config: {
        enabled: effectiveChatEnabled,
        ...(effectiveChatGreeting.trim() ? { greeting: effectiveChatGreeting.trim() } : {}),
        ...(effectiveChatInstructions.trim()
          ? { instructions: effectiveChatInstructions.trim() }
          : {}),
        ...(suggestedPrompts.length > 0 ? { suggestedPrompts } : {}),
      },
    });
  }

  const generationDisabled = effectiveLite || !aiConfigured;

  return (
    <div className="space-y-5">
      {/* Header & Monthly Quota Meter */}
      <Card className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Sparkles className="h-4 w-4 text-[var(--color-brand)]" />
              <h1 className="text-lg font-bold tracking-[-0.02em]">AI Studio</h1>
              <PillBadge tone={aiConfigured ? "success" : "warning"}>
                {aiConfigured ? data?.model ?? "Configured" : "Provider not configured"}
              </PillBadge>
            </div>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              Preview schema-validated page edits with 1-click undo, generate sanitized SVG
              wordmarks, and configure an opt-in grounded Visitor AI Chat for{" "}
              <span className="font-mono">@{profileSlug}</span>.
            </p>
          </div>

          <div className="inline-flex flex-wrap rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] p-1">
            {(
              [
                { id: "editor", label: "Page Editor", icon: Wand2 },
                { id: "wordmark", label: "SVG Wordmark", icon: Type },
                { id: "chat", label: "Visitor Chat", icon: MessageSquare },
              ] as const
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setSubTab(id);
                  setFeedback(null);
                }}
                className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                  subTab === id
                    ? "bg-[var(--color-ink)] text-white shadow-2xs"
                    : "text-[var(--color-ink-secondary)] hover:text-[var(--color-ink)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Monthly Token Quota Bar */}
        {quota ? (
          <div className="mt-4 space-y-1.5 border-t border-[var(--color-border)] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[var(--color-ink)]">
                Monthly AI token allowance ({quota.periodKey} UTC)
              </span>
              <span className="font-mono text-[var(--color-ink-secondary)]">
                {quota.usedTokens.toLocaleString()} / {quota.monthlyLimit.toLocaleString()} tokens (
                {quota.remainingTokens.toLocaleString()} remaining)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--color-surface)]">
              <div
                className="h-full rounded-full bg-[var(--color-brand)] transition-all"
                style={{ width: `${quotaPercent}%` }}
              />
            </div>
          </div>
        ) : null}
      </Card>

      {/* Unconfigured Provider Notice */}
      {statusQuery.isSuccess && !aiConfigured ? (
        <Card className="flex items-start gap-3 border-[var(--color-brand)]/30 bg-[var(--color-brand-tint)] p-4">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-brand)]" />
          <div className="space-y-1">
            <p className="text-sm font-bold">Connect an OpenAI-compatible AI provider</p>
            <p className="text-xs text-[var(--color-ink-secondary)]">
              Set <code className="font-mono">AI_API_BASE_URL</code>,{" "}
              <code className="font-mono">AI_API_KEY</code>, and{" "}
              <code className="font-mono">AI_MODEL</code> in your server environment to enable AI
              page edits, wordmark generation, and live Visitor AI Chat responses. You can still
              configure Visitor AI Chat preferences below.
            </p>
          </div>
        </Card>
      ) : null}

      {/* Lite Mode Notice */}
      {effectiveLite ? (
        <Card className="flex flex-wrap items-center justify-between gap-4 border-[var(--color-brand)]/30 bg-[var(--color-brand-tint)] p-4">
          <div className="flex items-start gap-3">
            <Lock className="mt-0.5 h-5 w-5 shrink-0 text-[var(--color-brand)]" />
            <div>
              <p className="text-sm font-bold">AI Studio &amp; Visitor AI Chat are paused in Lite mode</p>
              <p className="text-xs text-[var(--color-ink-secondary)]">
                Reactivate your subscription to generate AI edits, show custom wordmarks, and run
                Visitor AI Chat on your live bio.
              </p>
            </div>
          </div>
          <Button type="button" size="sm" onClick={onOpenBilling}>
            Reactivate plan
          </Button>
        </Card>
      ) : null}

      {/* Inline Feedback */}
      {feedback ? (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-medium ${
            feedback.tone === "error"
              ? "border-[var(--color-danger)]/30 bg-[var(--color-danger-soft)] text-[var(--color-danger)]"
              : "border-[var(--color-success)]/30 bg-[var(--color-success-soft)] text-[var(--color-success)]"
          }`}
        >
          {feedback.text}
        </div>
      ) : null}

      {/* SUB-TAB 1: AI PAGE EDITOR */}
      {subTab === "editor" ? (
        <div className="space-y-4">
          <Card className="p-5">
            <form onSubmit={handlePreviewSubmit} className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="ai-editor-prompt"
                  className="text-sm font-bold text-[var(--color-ink)]"
                >
                  Describe how you want to improve @{profileSlug}
                </label>
                <span className="font-mono text-[11px] text-[var(--color-ink-tertiary)]">
                  {editorPrompt.length} / {maxPromptChars}
                </span>
              </div>

              <TextArea
                id="ai-editor-prompt"
                rows={3}
                maxLength={maxPromptChars}
                value={editorPrompt}
                onChange={(e) => setEditorPrompt(e.target.value)}
                placeholder="e.g. Rewrite my bio for a tech podcast host, switch to editorial typography with warm contrast, and tighten my link titles."
                disabled={generationDisabled || previewEditMutation.isPending}
              />

              <div className="flex flex-wrap gap-1.5">
                {EDITOR_QUICK_PROMPTS.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    disabled={generationDisabled}
                    onClick={() => setEditorPrompt(suggestion)}
                    className="rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-1 text-[11px] text-[var(--color-ink-secondary)] transition-colors hover:border-[var(--color-brand)] hover:text-[var(--color-ink)] cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {suggestion}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-3">
                <p className="text-[11px] text-[var(--color-ink-tertiary)]">
                  AI edits are schema-validated, safety-checked, and never modify link destinations or
                  gates. Review the exact diff before applying.
                </p>
                <Button
                  type="submit"
                  size="sm"
                  disabled={generationDisabled || previewEditMutation.isPending}
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  {previewEditMutation.isPending ? "Generating preview..." : "Generate preview"}
                </Button>
              </div>
            </form>
          </Card>

          {/* Pending Previews with Diff Table */}
          {previewSessions.map((session) => (
            <Card key={session.id} className="space-y-3 border-[var(--color-brand)]/40 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <PillBadge tone="brand">Pending preview</PillBadge>
                    <span className="text-xs font-mono text-[var(--color-ink-tertiary)]">
                      {session.model} · {(session.promptTokens + session.completionTokens).toLocaleString()} tokens
                    </span>
                  </div>
                  <p className="text-sm font-bold text-[var(--color-ink)]">{session.summary}</p>
                  <p className="text-xs text-[var(--color-ink-secondary)]">
                    Prompt: &ldquo;{session.prompt}&rdquo;
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    disabled={effectiveLite || applyEditMutation.isPending}
                    onClick={() => applyEditMutation.mutate({ sessionId: session.id })}
                  >
                    <Check className="h-3.5 w-3.5" />
                    {applyEditMutation.isPending ? "Applying..." : "Apply changes"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={discardEditMutation.isPending}
                    onClick={() => discardEditMutation.mutate({ sessionId: session.id })}
                  >
                    <X className="h-3.5 w-3.5" />
                    Discard
                  </Button>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-[var(--color-border)]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--color-border)] bg-[var(--color-surface)] text-[11px] uppercase text-[var(--color-ink-secondary)]">
                    <tr>
                      <th className="px-3 py-2 font-semibold">Field</th>
                      <th className="px-3 py-2 font-semibold">Before</th>
                      <th className="px-3 py-2 font-semibold">After</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--color-border)] bg-[var(--color-canvas)]">
                    {session.diffEntries.map((diff, idx) => (
                      <tr key={`${diff.field}-${idx}`}>
                        <td className="whitespace-nowrap px-3 py-2 font-semibold text-[var(--color-ink)]">
                          {diff.label}
                        </td>
                        <td className="px-3 py-2 text-[var(--color-ink-secondary)] break-words">
                          {diff.before}
                        </td>
                        <td className="px-3 py-2 font-medium text-[var(--color-ink)] break-words">
                          {diff.after}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          ))}

          {/* Edit History with 1-click Undo */}
          <Card className="p-5">
            <h2 className="text-sm font-bold">Recent AI edit sessions</h2>
            {historySessions.length === 0 ? (
              <p className="mt-2 text-xs text-[var(--color-ink-secondary)]">
                No applied or archived AI edit sessions yet.
                {data?.sessionRetentionDays
                  ? ` Sessions are retained for ${data.sessionRetentionDays} days.`
                  : ""}
              </p>
            ) : (
              <div className="mt-3 space-y-2.5">
                {historySessions.map((session) => (
                  <div
                    key={session.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <PillBadge tone={sessionStatusTone(session.status)}>
                          {session.status}
                        </PillBadge>
                        <span className="text-xs font-semibold text-[var(--color-ink)]">
                          {session.summary}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--color-ink-tertiary)]">
                        {new Date(session.createdAt).toLocaleString()} ·{" "}
                        {session.diffEntries.length} change
                        {session.diffEntries.length === 1 ? "" : "s"}
                      </p>
                    </div>

                    {session.status === "APPLIED" && !effectiveLite ? (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        disabled={undoEditMutation.isPending}
                        onClick={() => undoEditMutation.mutate({ sessionId: session.id })}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        1-click Undo
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      ) : null}

      {/* SUB-TAB 2: AI SVG WORDMARK GENERATOR */}
      {subTab === "wordmark" ? (
        <div className="space-y-4">
          <Card className="p-5">
            <form onSubmit={handleGenerateWordmark} className="space-y-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="ai-wordmark-text"
                  className="block text-sm font-bold text-[var(--color-ink)]"
                >
                  Brand or creator name
                </label>
                <Input
                  id="ai-wordmark-text"
                  maxLength={40}
                  value={effectiveWordmarkText}
                  onChange={(e) => setWordmarkTextDraft(e.target.value)}
                  placeholder="Your brand or handle"
                  disabled={generationDisabled || generateWordmarkMutation.isPending}
                />
              </div>

              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-[var(--color-ink)]">Wordmark style</p>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {wordmarkStyles.map((style) => {
                    const selected = activeStyleId === style.id;
                    return (
                      <button
                        key={style.id}
                        type="button"
                        onClick={() => setWordmarkStyleId(style.id)}
                        className={`rounded-xl border p-3 text-left transition-all cursor-pointer ${
                          selected
                            ? "border-[var(--color-brand)] bg-[var(--color-brand-tint)]"
                            : "border-[var(--color-border)] bg-[var(--color-canvas)] hover:border-[var(--color-ink-tertiary)]"
                        }`}
                      >
                        <p className="text-xs font-bold text-[var(--color-ink)]">{style.name}</p>
                        <p className="mt-1 text-[11px] leading-relaxed text-[var(--color-ink-secondary)]">
                          {style.description}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--color-border)] pt-3">
                <p className="text-[11px] text-[var(--color-ink-tertiary)]">
                  Every generated SVG passes strict allowlist sanitization (no scripts, external
                  URLs, or event handlers) before preview or saving.
                </p>
                <Button
                  type="submit"
                  size="sm"
                  disabled={generationDisabled || generateWordmarkMutation.isPending}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  {generateWordmarkMutation.isPending
                    ? "Generating wordmark..."
                    : "Generate wordmark"}
                </Button>
              </div>
            </form>
          </Card>

          {/* Generated Preview or Saved Wordmark */}
          {generatedWordmarkSvg || savedWordmarkSvg ? (
            <Card className="space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold">
                    {generatedWordmarkSvg ? "New sanitized wordmark preview" : "Saved header wordmark"}
                  </h2>
                  <PillBadge
                    tone={
                      generatedWordmarkSvg
                        ? "brand"
                        : savedWordmarkEnabled
                          ? "success"
                          : "neutral"
                    }
                  >
                    {generatedWordmarkSvg
                      ? "Unsaved preview"
                      : savedWordmarkEnabled
                        ? "Live on header"
                        : "Hidden"}
                  </PillBadge>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {generatedWordmarkSvg ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        disabled={effectiveLite || saveWordmarkMutation.isPending}
                        onClick={() =>
                          saveWordmarkMutation.mutate({
                            profileId,
                            wordmarkEnabled: true,
                            wordmarkSvg: generatedWordmarkSvg,
                          })
                        }
                      >
                        <Check className="h-3.5 w-3.5" />
                        Apply to profile header
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setGeneratedWordmarkSvg(null)}
                      >
                        Discard
                      </Button>
                    </>
                  ) : savedWordmarkSvg ? (
                    <>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={effectiveLite || saveWordmarkMutation.isPending}
                        onClick={() =>
                          saveWordmarkMutation.mutate({
                            profileId,
                            wordmarkEnabled: !savedWordmarkEnabled,
                          })
                        }
                      >
                        {savedWordmarkEnabled ? "Hide on header" : "Show on header"}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={effectiveLite || saveWordmarkMutation.isPending}
                        onClick={() =>
                          saveWordmarkMutation.mutate({
                            profileId,
                            wordmarkEnabled: false,
                            wordmarkSvg: null,
                          })
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5 text-[var(--color-danger)]" />
                        Remove
                      </Button>
                    </>
                  ) : null}
                </div>
              </div>

              <div className="flex items-center justify-center rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-6">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(
                    (generatedWordmarkSvg ?? savedWordmarkSvg ?? "").replaceAll(
                      "currentColor",
                      profileTextColor
                    )
                  )}`}
                  alt={`${profileDisplayName} wordmark preview`}
                  className="max-h-20 max-w-xs object-contain"
                />
              </div>
            </Card>
          ) : null}
        </div>
      ) : null}

      {/* SUB-TAB 3: VISITOR AI CHAT SETTINGS */}
      {subTab === "chat" ? (
        <Card className="p-5">
          <form onSubmit={handleSaveChatSettings} className="space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold">Opt-In Visitor AI Chat</h2>
                <p className="text-xs text-[var(--color-ink-secondary)]">
                  Let visitors ask questions grounded strictly in your public bio and visible
                  blocks. Disabled by default so zero chat JS is emitted until you opt in.
                </p>
              </div>
              <PillBadge tone={effectiveChatEnabled ? "success" : "neutral"}>
                {effectiveChatEnabled ? "Enabled" : "Off"}
              </PillBadge>
            </div>

            <label className="flex items-center gap-2.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-sm font-semibold">
              <input
                type="checkbox"
                checked={effectiveChatEnabled}
                onChange={(e) => setChatEnabledDraft(e.target.checked)}
                disabled={effectiveLite}
                className="h-4 w-4 rounded border-[var(--color-border)]"
              />
              Enable Visitor AI Chat launcher on /{profileSlug}
            </label>

            <div className="space-y-1.5">
              <label
                htmlFor="ai-chat-greeting"
                className="block text-xs font-semibold text-[var(--color-ink)]"
              >
                Welcome greeting (optional)
              </label>
              <Input
                id="ai-chat-greeting"
                maxLength={180}
                value={effectiveChatGreeting}
                onChange={(e) => setChatGreetingDraft(e.target.value)}
                placeholder={`Hi! Ask me anything about ${profileDisplayName}'s links, projects, or bookings.`}
                disabled={effectiveLite}
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="ai-chat-instructions"
                className="block text-xs font-semibold text-[var(--color-ink)]"
              >
                Assistant instructions &amp; tone (optional)
              </label>
              <TextArea
                id="ai-chat-instructions"
                rows={3}
                maxLength={600}
                value={effectiveChatInstructions}
                onChange={(e) => setChatInstructionsDraft(e.target.value)}
                placeholder="e.g. Friendly and concise. Always mention my newsletter form if visitors ask about updates."
                disabled={effectiveLite}
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="ai-chat-prompts"
                className="block text-xs font-semibold text-[var(--color-ink)]"
              >
                Suggested visitor prompts (up to 3, one per line)
              </label>
              <TextArea
                id="ai-chat-prompts"
                rows={3}
                value={effectiveChatPromptsText}
                onChange={(e) => setChatPromptsDraft(e.target.value)}
                placeholder={"What services do you offer?\nHow can I book a call?\nWhere can I download your free guide?"}
                disabled={effectiveLite}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-xs text-[var(--color-ink-secondary)]">
              <div className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-brand)]" />
                <span>
                  Protected by per-IP rate limiting
                  {data
                    ? ` (${data.chatRateLimitMax} msgs / ${Math.round(data.chatRateLimitWindowSeconds / 60)}m)`
                    : ""}
                  , monthly workspace token quotas
                  {data?.turnstileEnabled ? ", and lazy-loaded Cloudflare Turnstile" : ""}. Gated
                  URLs, hidden blocks, and private files are never shared with the assistant.
                </span>
              </div>
              <Button
                type="submit"
                size="sm"
                disabled={effectiveLite || saveChatMutation.isPending}
              >
                {saveChatMutation.isPending ? "Saving..." : "Save chat settings"}
              </Button>
            </div>
          </form>
        </Card>
      ) : null}
    </div>
  );
}
