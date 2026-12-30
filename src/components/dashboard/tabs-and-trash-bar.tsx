"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Layers,
  Pencil,
  Plus,
  RotateCcw,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, Card, Input, PillBadge } from "@/components/ui/primitives";
import { useTRPC } from "@/trpc/client";
import type { StudioProfileTab } from "./types";

interface TabsAndTrashBarProps {
  profileId: string;
  profileSlug: string;
  tabs: StudioProfileTab[];
  trashCount: number;
  maxTabs: number;
  retentionDays: number;
  isProPlan: boolean;
  selectedTabId: string | null;
  onSelectTabId: (tabId: string | null) => void;
}

export function TabsAndTrashBar({
  profileId,
  profileSlug,
  tabs,
  trashCount,
  maxTabs,
  retentionDays,
  isProPlan,
  selectedTabId,
  onSelectTabId,
}: TabsAndTrashBarProps) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [showAddTab, setShowAddTab] = useState(false);
  const [newTabLabel, setNewTabLabel] = useState("");
  const [newTabSlug, setNewTabSlug] = useState("");
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editTabLabel, setEditTabLabel] = useState("");
  const [editTabSlug, setEditTabSlug] = useState("");
  const [tabFeedback, setTabFeedback] = useState<string | null>(null);
  const [showTrash, setShowTrash] = useState(false);

  const trashQuery = useQuery({
    ...trpc.block.listTrash.queryOptions({ profileId }),
    enabled: showTrash,
  });

  async function refreshProfile() {
    await queryClient.invalidateQueries({
      queryKey: trpc.profile.byId.queryKey({ profileId }),
    });
    await queryClient.invalidateQueries({
      queryKey: trpc.block.listTrash.queryKey({ profileId }),
    });
  }

  const createTabMutation = useMutation(
    trpc.tab.create.mutationOptions({
      onSuccess: async (created) => {
        setNewTabLabel("");
        setNewTabSlug("");
        setShowAddTab(false);
        setTabFeedback(null);
        await refreshProfile();
        onSelectTabId(created.id);
      },
      onError: (err) => setTabFeedback(err.message),
    })
  );

  const updateTabMutation = useMutation(
    trpc.tab.update.mutationOptions({
      onSuccess: async () => {
        setEditingTabId(null);
        setTabFeedback(null);
        await refreshProfile();
      },
      onError: (err) => setTabFeedback(err.message),
    })
  );

  const reorderTabsMutation = useMutation(
    trpc.tab.reorder.mutationOptions({
      onSuccess: async () => {
        setTabFeedback(null);
        await refreshProfile();
      },
      onError: (err) => setTabFeedback(err.message),
    })
  );

  const deleteTabMutation = useMutation(
    trpc.tab.delete.mutationOptions({
      onSuccess: async (res) => {
        if (selectedTabId === res.deletedId) {
          onSelectTabId(null);
        }
        if (editingTabId === res.deletedId) {
          setEditingTabId(null);
        }
        await refreshProfile();
      },
      onError: (err) => setTabFeedback(err.message),
    })
  );

  const restoreBlockMutation = useMutation(
    trpc.block.restore.mutationOptions({
      onSuccess: async () => {
        await refreshProfile();
      },
    })
  );

  const purgeTrashMutation = useMutation(
    trpc.block.purgeDeleted.mutationOptions({
      onSuccess: async () => {
        await refreshProfile();
      },
    })
  );

  function handleAddTab(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newTabLabel.trim()) return;
    createTabMutation.mutate({
      profileId,
      label: newTabLabel.trim(),
      slug: newTabSlug.trim() || undefined,
    });
  }

  function handleSaveTabEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingTabId || !editTabLabel.trim()) return;
    updateTabMutation.mutate({
      tabId: editingTabId,
      label: editTabLabel.trim(),
      slug: editTabSlug.trim() || undefined,
    });
  }

  function moveTab(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= tabs.length) return;
    const reordered = [...tabs];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);
    reorderTabsMutation.mutate({
      profileId,
      orderedTabIds: reordered.map((t) => t.id),
    });
  }

  return (
    <div className="mb-5 space-y-3">
      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-[var(--color-brand)]" />
            <span className="text-sm font-bold tracking-[-0.015em]">
              Page sections ({tabs.length}/{maxTabs})
            </span>
            {isProPlan && tabs.length >= 2 ? (
              <PillBadge tone="brand">Direct tab URLs active</PillBadge>
            ) : null}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowTrash((open) => !open)}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Trash ({trashCount})
            </Button>

            {tabs.length < maxTabs ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => setShowAddTab((open) => !open)}
              >
                <Plus className="h-3.5 w-3.5" />
                Add tab
              </Button>
            ) : null}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onSelectTabId(null)}
            className={`rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
              selectedTabId === null
                ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] hover:bg-[var(--color-surface)]"
            }`}
          >
            All blocks
          </button>

          {tabs.map((tab, idx) => {
            const isSelected = selectedTabId === tab.id;
            return (
              <div
                key={tab.id}
                className={`inline-flex items-center gap-1 rounded-full border pl-3 pr-1.5 py-1 text-xs font-semibold ${
                  isSelected
                    ? "border-[var(--color-brand)] bg-[var(--color-brand-tint)] text-[var(--color-brand-active)]"
                    : "border-[var(--color-border-strong)] bg-[var(--color-canvas)]"
                } ${!tab.isVisible ? "opacity-60" : ""}`}
              >
                <button
                  type="button"
                  onClick={() => onSelectTabId(tab.id)}
                  className="cursor-pointer pr-1"
                >
                  {tab.label}
                  {tab.isDefault ? " · Main" : ""}
                  {!tab.isVisible ? " · Hidden" : ""}
                </button>
                {isProPlan && !tab.isDefault ? (
                  <span className="hidden text-[10px] font-mono text-[var(--color-ink-secondary)] sm:inline">
                    /{profileSlug}/{tab.slug}
                  </span>
                ) : null}
                {idx > 0 ? (
                  <button
                    type="button"
                    title={`Move ${tab.label} left`}
                    disabled={reorderTabsMutation.isPending}
                    onClick={() => moveTab(idx, -1)}
                    className="rounded-full p-1 text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <ArrowLeft className="h-3 w-3" />
                  </button>
                ) : null}
                {idx < tabs.length - 1 ? (
                  <button
                    type="button"
                    title={`Move ${tab.label} right`}
                    disabled={reorderTabsMutation.isPending}
                    onClick={() => moveTab(idx, 1)}
                    className="rounded-full p-1 text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <ArrowRight className="h-3 w-3" />
                  </button>
                ) : null}
                <button
                  type="button"
                  title={`Rename ${tab.label}`}
                  onClick={() => {
                    if (editingTabId === tab.id) {
                      setEditingTabId(null);
                    } else {
                      setEditingTabId(tab.id);
                      setEditTabLabel(tab.label);
                      setEditTabSlug(tab.slug);
                    }
                  }}
                  className="rounded-full p-1 text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] hover:text-[var(--color-ink)] cursor-pointer"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                {!tab.isDefault ? (
                  <button
                    type="button"
                    title={tab.isVisible ? `Hide tab ${tab.label}` : `Show tab ${tab.label}`}
                    disabled={updateTabMutation.isPending}
                    onClick={() =>
                      updateTabMutation.mutate({
                        tabId: tab.id,
                        isVisible: !tab.isVisible,
                      })
                    }
                    className="rounded-full p-1 text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    {tab.isVisible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                  </button>
                ) : null}
                {!tab.isDefault ? (
                  <button
                    type="button"
                    title="Make default tab"
                    disabled={updateTabMutation.isPending}
                    onClick={() =>
                      updateTabMutation.mutate({ tabId: tab.id, isDefault: true })
                    }
                    className="rounded-full p-1 text-[var(--color-ink-secondary)] hover:bg-[var(--color-surface)] hover:text-[var(--color-ink)] cursor-pointer"
                  >
                    <Star className="h-3 w-3" />
                  </button>
                ) : null}
                <button
                  type="button"
                  title={`Delete tab ${tab.label}`}
                  disabled={deleteTabMutation.isPending}
                  onClick={() => deleteTabMutation.mutate({ tabId: tab.id })}
                  className="rounded-full p-1 text-[var(--color-ink-secondary)] hover:bg-[var(--color-danger-tint)] hover:text-[var(--color-danger)] cursor-pointer"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        {editingTabId ? (
          <form
            onSubmit={handleSaveTabEdit}
            className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--color-border)] pt-3"
          >
            <Input
              className="max-w-[180px]"
              placeholder="Tab label"
              aria-label="Edit tab label"
              value={editTabLabel}
              onChange={(e) => setEditTabLabel(e.target.value)}
              maxLength={32}
              required
            />
            <Input
              className="max-w-[160px]"
              placeholder="URL slug"
              aria-label="Edit tab slug"
              value={editTabSlug}
              onChange={(e) => setEditTabSlug(e.target.value)}
              maxLength={32}
            />
            <Button type="submit" size="sm" disabled={updateTabMutation.isPending}>
              <Check className="h-3.5 w-3.5" />
              {updateTabMutation.isPending ? "Saving..." : "Save tab"}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setEditingTabId(null)}
            >
              Cancel
            </Button>
          </form>
        ) : null}

        {showAddTab ? (
          <form
            onSubmit={handleAddTab}
            className="mt-3 flex flex-wrap items-center gap-2 border-t border-[var(--color-border)] pt-3"
          >
            <Input
              className="max-w-[180px]"
              placeholder="Tab label (e.g. Shop)"
              value={newTabLabel}
              onChange={(e) => setNewTabLabel(e.target.value)}
              maxLength={32}
              required
            />
            <Input
              className="max-w-[160px]"
              placeholder="URL slug (optional)"
              value={newTabSlug}
              onChange={(e) => setNewTabSlug(e.target.value)}
              maxLength={32}
            />
            <Button type="submit" size="sm" disabled={createTabMutation.isPending}>
              {createTabMutation.isPending ? "Adding..." : "Create tab"}
            </Button>
          </form>
        ) : null}

        {tabFeedback ? (
          <p className="mt-2 text-xs text-[var(--color-danger)]">{tabFeedback}</p>
        ) : null}
      </Card>

      {showTrash ? (
        <Card className="p-4 space-y-3 border-[var(--color-border-strong)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold">Recently deleted blocks</h3>
              <p className="text-xs text-[var(--color-ink-secondary)]">
                Deleted blocks stay recoverable here for {retentionDays} days before automatic
                purge.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {trashQuery.data && trashQuery.data.length > 0 ? (
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={purgeTrashMutation.isPending}
                  onClick={() => purgeTrashMutation.mutate({ profileId })}
                >
                  Empty trash
                </Button>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowTrash(false)}
              >
                Close
              </Button>
            </div>
          </div>

          {trashQuery.isLoading ? (
            <p className="text-xs text-[var(--color-ink-secondary)]">Loading trash...</p>
          ) : !trashQuery.data || trashQuery.data.length === 0 ? (
            <p className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-border)] p-4 text-center text-xs text-[var(--color-ink-secondary)]">
              Trash is empty.
            </p>
          ) : (
            <div className="space-y-2">
              {trashQuery.data.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold">
                      {item.title || item.type}
                    </p>
                    <p className="text-[11px] text-[var(--color-ink-secondary)]">
                      {item.type}
                      {item.deletedAt
                        ? ` · Deleted ${new Date(item.deletedAt).toLocaleDateString()}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={restoreBlockMutation.isPending}
                      onClick={() => restoreBlockMutation.mutate({ blockId: item.id })}
                    >
                      <RotateCcw className="h-3 w-3" />
                      Restore
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={purgeTrashMutation.isPending}
                      onClick={() =>
                        purgeTrashMutation.mutate({ profileId, blockId: item.id })
                      }
                    >
                      Delete forever
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
