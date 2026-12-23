"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Trash2, X } from "lucide-react";
import { Button, Card, PillBadge } from "@/components/ui/primitives";
import { useTRPC } from "@/trpc/client";

interface FormSubmissionsDrawerProps {
  blockId: string;
  profileId: string;
  onClose: () => void;
}

export function FormSubmissionsDrawer({
  blockId,
  profileId,
  onClose,
}: FormSubmissionsDrawerProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const submissionsQuery = useQuery(
    trpc.form.listSubmissions.queryOptions({ blockId, limit: 100 })
  );
  const exportCsvQuery = useQuery({
    ...trpc.form.exportCsv.queryOptions({ blockId }),
    enabled: false,
  });

  const deleteMutation = useMutation(
    trpc.form.deleteSubmission.mutationOptions({
      onSuccess: async () => {
        await queryClient.invalidateQueries({
          queryKey: trpc.form.listSubmissions.queryKey({ blockId, limit: 100 }),
        });
        await queryClient.invalidateQueries({
          queryKey: trpc.form.countsByProfile.queryKey({ profileId }),
        });
      },
    })
  );

  async function handleExportCsv() {
    const res = await exportCsvQuery.refetch();
    if (!res.data) return;
    const blob = new Blob([res.data.csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = res.data.filename;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <Card className="mb-5 p-5 space-y-4 border-[var(--color-ink)]/20">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-bold tracking-[-0.02em]">
            Form responses{submissionsQuery.data?.blockTitle ? ` — ${submissionsQuery.data.blockTitle}` : ""}
          </h3>
          <p className="text-xs text-[var(--color-ink-secondary)]">
            Formula-safe CSV export available anytime.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void handleExportCsv()}
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            <X className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {submissionsQuery.isLoading ? (
        <p className="text-xs text-[var(--color-ink-secondary)]">Loading responses...</p>
      ) : !submissionsQuery.data || submissionsQuery.data.submissions.length === 0 ? (
        <p className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border)] p-4 text-center text-xs text-[var(--color-ink-secondary)]">
          No submissions yet. Share your public page to start collecting responses.
        </p>
      ) : (
        <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {submissionsQuery.data.submissions.map((sub) => (
            <div
              key={sub.id}
              className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] p-3 text-xs space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <PillBadge tone="neutral">{sub.sourceType}</PillBadge>
                  <span className="font-semibold">{sub.email ?? "No email"}</span>
                  <span className="text-[var(--color-ink-secondary)]">
                    {new Date(sub.createdAt).toLocaleString()}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => deleteMutation.mutate({ submissionId: sub.id })}
                  className="text-[var(--color-ink-secondary)] hover:text-[var(--color-danger)] cursor-pointer"
                  title="Delete submission"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="grid gap-1 sm:grid-cols-2">
                {Object.entries(sub.answers).map(([key, val]) => (
                  <div key={key} className="truncate">
                    <span className="font-semibold text-[var(--color-ink-secondary)]">
                      {key}:
                    </span>{" "}
                    <span>{val}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
