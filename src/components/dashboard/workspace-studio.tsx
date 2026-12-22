"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  Link2,
  LogOut,
  Plus,
  Share2,
  Shield,
  Trash2,
  Type,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ProfileRenderer } from "@/components/bio/profile-renderer";
import { Button, Card, Input, PillBadge, TextArea } from "@/components/ui/primitives";
import { authClient } from "@/lib/auth-client";
import type { SocialsBlockData } from "@/lib/schemas/bio";
import { useTRPC } from "@/trpc/client";

interface WorkspaceStudioProps {
  user: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    role: "USER" | "ADMIN";
    twoFactorEnabled: boolean;
  };
  appName: string;
  publicBaseUrl: string;
  liteMaxLinks: number;
}

export function WorkspaceStudio({
  user,
  appName,
  publicBaseUrl,
  liteMaxLinks,
}: WorkspaceStudioProps) {
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const workspaceQuery = useQuery(trpc.workspace.current.queryOptions());
  const profilesQuery = useQuery(trpc.profile.list.queryOptions());

  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const activeProfileId = selectedProfileId ?? profilesQuery.data?.[0]?.id ?? null;

  const activeProfileQuery = useQuery({
    ...trpc.profile.byId.queryOptions({ profileId: activeProfileId ?? "" }),
    enabled: Boolean(activeProfileId),
  });

  // Create profile state
  const [newSlug, setNewSlug] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newBio, setNewBio] = useState("");
  const [profileError, setProfileError] = useState<string | null>(null);

  const slugCheckQuery = useQuery({
    ...trpc.profile.checkSlug.queryOptions({ slug: newSlug.trim() }),
    enabled: newSlug.trim().length >= 3,
  });

  // Add block state
  const [blockType, setBlockType] = useState<"LINK" | "SOCIALS" | "TEXT">("LINK");
  const [blockTitle, setBlockTitle] = useState("");
  const [blockUrl, setBlockUrl] = useState("");
  const [blockSubtitle, setBlockSubtitle] = useState("");
  const [socialPlatform, setSocialPlatform] =
    useState<SocialsBlockData["items"][number]["platform"]>("instagram");
  const [socialUrl, setSocialUrl] = useState("");
  const [textBody, setTextBody] = useState("");
  const [blockError, setBlockError] = useState<string | null>(null);

  // Security / TOTP 2FA state
  const [showSecurity, setShowSecurity] = useState(false);
  const [totpPassword, setTotpPassword] = useState("");
  const [totpSetupUri, setTotpSetupUri] = useState<string | null>(null);
  const [totpVerifyCode, setTotpVerifyCode] = useState("");
  const [totpMessage, setTotpMessage] = useState<string | null>(null);

  const createProfileMutation = useMutation(
    trpc.profile.create.mutationOptions({
      onSuccess: async (created) => {
        setNewSlug("");
        setNewDisplayName("");
        setNewBio("");
        setProfileError(null);
        await queryClient.invalidateQueries({ queryKey: trpc.profile.list.queryKey() });
        await queryClient.invalidateQueries({ queryKey: trpc.workspace.current.queryKey() });
        setSelectedProfileId(created.id);
      },
      onError: (err) => setProfileError(err.message),
    })
  );

  const createBlockMutation = useMutation(
    trpc.block.create.mutationOptions({
      onSuccess: async () => {
        setBlockTitle("");
        setBlockUrl("");
        setBlockSubtitle("");
        setSocialUrl("");
        setTextBody("");
        setBlockError(null);
        if (activeProfileId) {
          await queryClient.invalidateQueries({
            queryKey: trpc.profile.byId.queryKey({ profileId: activeProfileId }),
          });
        }
      },
      onError: (err) => setBlockError(err.message),
    })
  );

  const toggleBlockMutation = useMutation(
    trpc.block.update.mutationOptions({
      onSuccess: async () => {
        if (activeProfileId) {
          await queryClient.invalidateQueries({
            queryKey: trpc.profile.byId.queryKey({ profileId: activeProfileId }),
          });
        }
      },
    })
  );

  const deleteBlockMutation = useMutation(
    trpc.block.delete.mutationOptions({
      onSuccess: async () => {
        if (activeProfileId) {
          await queryClient.invalidateQueries({
            queryKey: trpc.profile.byId.queryKey({ profileId: activeProfileId }),
          });
        }
      },
    })
  );

  async function handleSignOut() {
    await authClient.signOut();
    router.push("/");
    router.refresh();
  }

  function handleCreateProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProfileError(null);
    createProfileMutation.mutate({
      slug: newSlug.trim(),
      displayName: newDisplayName.trim(),
      bio: newBio.trim(),
    });
  }

  function handleAddBlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeProfileId) return;
    setBlockError(null);

    if (blockType === "LINK") {
      createBlockMutation.mutate({
        profileId: activeProfileId,
        type: "LINK",
        title: blockTitle.trim(),
        url: blockUrl.trim(),
        data: {
          v: 1,
          subtitle: blockSubtitle.trim() || undefined,
          openInNewTab: true,
        },
      });
      return;
    }

    if (blockType === "SOCIALS") {
      createBlockMutation.mutate({
        profileId: activeProfileId,
        type: "SOCIALS",
        title: "Socials",
        data: {
          v: 1,
          items: [{ platform: socialPlatform, url: socialUrl.trim() }],
        },
      });
      return;
    }

    createBlockMutation.mutate({
      profileId: activeProfileId,
      type: "TEXT",
      title: blockTitle.trim(),
      data: {
        v: 1,
        body: textBody.trim(),
        align: "left",
      },
    });
  }

  async function handleEnableTotp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTotpMessage(null);
    const result = await authClient.twoFactor.enable({
      password: totpPassword,
    });
    if (result.error) {
      setTotpMessage(result.error.message ?? "Unable to enable TOTP.");
      return;
    }
    setTotpSetupUri(
      result.data && "totpURI" in result.data ? result.data.totpURI : null
    );
    setTotpPassword("");
  }

  async function handleVerifyTotpSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTotpMessage(null);
    const result = await authClient.twoFactor.verifyTotp({
      code: totpVerifyCode.trim(),
    });
    if (result.error) {
      setTotpMessage(result.error.message ?? "Code did not match.");
      return;
    }
    setTotpSetupUri(null);
    setTotpVerifyCode("");
    setTotpMessage("Two-factor authentication is active.");
    router.refresh();
  }

  const workspaceData = workspaceQuery.data;
  const activeProfile = activeProfileQuery.data;
  const liveProfilePath = activeProfile ? `/${activeProfile.slug}` : null;

  return (
    <div className="min-h-screen bg-[var(--color-surface)] text-[var(--color-ink)]">
      <header className="sticky top-0 z-20 border-b border-[var(--color-border)] bg-[var(--color-canvas)]">
        <div className="mx-auto flex h-18 max-w-7xl items-center justify-between gap-4 px-6">
          <div className="flex items-center gap-4">
            <Link
              href="/"
              className="inline-flex items-center gap-2.5 text-base font-bold tracking-[-0.025em]"
            >
              <span className="h-2.5 w-2.5 rounded-full bg-[var(--color-brand)]" aria-hidden="true" />
              <span>{appName}</span>
            </Link>

            {workspaceData ? (
              <PillBadge tone={workspaceData.accessMode === "FULL" ? "brand" : "warning"}>
                {workspaceData.workspace.subscriptionStatus} &middot;{" "}
                {workspaceData.profileCount}/{workspaceData.workspace.profileLimit} profiles
              </PillBadge>
            ) : null}

            {!user.emailVerified ? (
              <PillBadge tone="warning">Verify email to enable search indexing</PillBadge>
            ) : (
              <PillBadge tone="success">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Verified
              </PillBadge>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setShowSecurity((open) => !open)}
            >
              <Shield className="h-4 w-4" />
              {user.twoFactorEnabled ? "2FA on" : "2FA setup"}
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={handleSignOut}>
              <LogOut className="h-4 w-4" />
              Sign out
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-8">
        {showSecurity ? (
          <Card className="mb-8 p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-lg font-bold tracking-[-0.02em]">
                  Authenticator app security (TOTP)
                </h2>
                <p className="text-sm text-[var(--color-ink-secondary)]">
                  Required for admin accounts and recommended for every creator workspace.
                </p>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setShowSecurity(false)}>
                Close
              </Button>
            </div>

            {user.twoFactorEnabled ? (
              <p className="mt-4 text-sm font-medium text-[var(--color-success)]">
                Two-factor authentication is enabled on {user.email}.
              </p>
            ) : totpSetupUri ? (
              <form onSubmit={handleVerifyTotpSetup} className="mt-4 space-y-4">
                <div className="rounded-[var(--radius-md)] bg-[var(--color-surface)] p-4 text-xs font-mono break-all text-[var(--color-ink-secondary)]">
                  {totpSetupUri}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <Input
                    className="max-w-xs"
                    placeholder="Enter 6-digit code to confirm"
                    value={totpVerifyCode}
                    onChange={(e) => setTotpVerifyCode(e.target.value)}
                    required
                  />
                  <Button type="submit" size="sm">
                    Verify TOTP
                  </Button>
                </div>
              </form>
            ) : (
              <form onSubmit={handleEnableTotp} className="mt-4 flex flex-wrap items-center gap-3">
                <Input
                  type="password"
                  className="max-w-xs"
                  placeholder="Confirm your password"
                  value={totpPassword}
                  onChange={(e) => setTotpPassword(e.target.value)}
                  required
                />
                <Button type="submit" size="sm">
                  Generate authenticator secret
                </Button>
              </form>
            )}

            {totpMessage ? (
              <p className="mt-3 text-sm text-[var(--color-ink-secondary)]">{totpMessage}</p>
            ) : null}
          </Card>
        ) : null}

        <div className="grid items-start gap-8 lg:grid-cols-12">
          <div className="space-y-6 lg:col-span-7">
            <Card className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-xl font-bold tracking-[-0.025em]">Your profiles</h1>
                  <p className="text-sm text-[var(--color-ink-secondary)]">
                    Switch profiles or claim a new handle within your workspace quota.
                  </p>
                </div>
              </div>

              {profilesQuery.data && profilesQuery.data.length > 0 ? (
                <div className="mt-4 flex flex-wrap gap-2">
                  {profilesQuery.data.map((profile) => {
                    const isSelected = profile.id === activeProfileId;
                    return (
                      <button
                        key={profile.id}
                        type="button"
                        onClick={() => setSelectedProfileId(profile.id)}
                        className={`rounded-full border px-4 py-2 text-sm font-semibold transition-all cursor-pointer ${
                          isSelected
                            ? "border-[var(--color-ink)] bg-[var(--color-ink)] text-white"
                            : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)] hover:bg-[var(--color-surface)]"
                        }`}
                      >
                        @{profile.slug}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {!workspaceData ||
              workspaceData.profileCount < workspaceData.workspace.profileLimit ? (
                <form
                  onSubmit={handleCreateProfile}
                  className="mt-6 space-y-4 border-t border-[var(--color-border)] pt-6"
                >
                  <p className="text-sm font-semibold">Create a profile</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label htmlFor="new-slug" className="block text-xs font-medium text-[var(--color-ink-secondary)]">
                        Handle
                      </label>
                      <Input
                        id="new-slug"
                        placeholder="riyafit"
                        value={newSlug}
                        onChange={(e) => setNewSlug(e.target.value)}
                        required
                      />
                      {newSlug.trim().length >= 3 && slugCheckQuery.data ? (
                        <p
                          className={`text-xs ${
                            slugCheckQuery.data.valid
                              ? "text-[var(--color-success)]"
                              : "text-[var(--color-danger)]"
                          }`}
                        >
                          {slugCheckQuery.data.valid
                            ? `@${slugCheckQuery.data.normalized} is available`
                            : slugCheckQuery.data.message}
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-1">
                      <label htmlFor="new-name" className="block text-xs font-medium text-[var(--color-ink-secondary)]">
                        Display name
                      </label>
                      <Input
                        id="new-name"
                        placeholder="Riya Sharma"
                        value={newDisplayName}
                        onChange={(e) => setNewDisplayName(e.target.value)}
                        required
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="new-bio" className="block text-xs font-medium text-[var(--color-ink-secondary)]">
                      Short bio
                    </label>
                    <TextArea
                      id="new-bio"
                      rows={2}
                      placeholder="Strength coach & mobility programs"
                      value={newBio}
                      onChange={(e) => setNewBio(e.target.value)}
                    />
                  </div>

                  {profileError ? (
                    <p className="text-sm text-[var(--color-danger)]">{profileError}</p>
                  ) : null}

                  <Button type="submit" disabled={createProfileMutation.isPending}>
                    <Plus className="h-4 w-4" />
                    {createProfileMutation.isPending ? "Creating..." : "Create profile"}
                  </Button>
                </form>
              ) : null}
            </Card>

            {activeProfile ? (
              <Card className="p-6">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold tracking-[-0.02em]">
                      Blocks for @{activeProfile.slug}
                    </h2>
                    <p className="text-sm text-[var(--color-ink-secondary)]">
                      Add links, social links, or text notes. Every outbound URL is scanned.
                    </p>
                  </div>
                </div>

                <div className="mt-5 flex flex-wrap gap-2">
                  {(
                    [
                      { id: "LINK", label: "Link", icon: Link2 },
                      { id: "SOCIALS", label: "Social", icon: Share2 },
                      { id: "TEXT", label: "Text", icon: Type },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setBlockType(id)}
                      className={`inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold transition-colors cursor-pointer ${
                        blockType === id
                          ? "border-[var(--color-brand)] bg-[var(--color-brand-tint)] text-[var(--color-brand-active)]"
                          : "border-[var(--color-border-strong)] bg-[var(--color-canvas)] text-[var(--color-ink)] hover:bg-[var(--color-surface)]"
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                      {label}
                    </button>
                  ))}
                </div>

                <form onSubmit={handleAddBlock} className="mt-4 space-y-3">
                  {blockType === "LINK" ? (
                    <>
                      <Input
                        placeholder="Link title"
                        value={blockTitle}
                        onChange={(e) => setBlockTitle(e.target.value)}
                        required
                      />
                      <Input
                        type="url"
                        placeholder="https://example.com"
                        value={blockUrl}
                        onChange={(e) => setBlockUrl(e.target.value)}
                        required
                      />
                      <Input
                        placeholder="Optional caption"
                        value={blockSubtitle}
                        onChange={(e) => setBlockSubtitle(e.target.value)}
                      />
                    </>
                  ) : null}

                  {blockType === "SOCIALS" ? (
                    <div className="grid gap-3 sm:grid-cols-3">
                      <select
                        value={socialPlatform}
                        onChange={(e) =>
                          setSocialPlatform(
                            e.target.value as SocialsBlockData["items"][number]["platform"]
                          )
                        }
                        className="h-11 rounded-[var(--radius-md)] border border-[var(--color-border-strong)] bg-[var(--color-canvas)] px-3 text-sm"
                      >
                        <option value="instagram">Instagram</option>
                        <option value="youtube">YouTube</option>
                        <option value="tiktok">TikTok</option>
                        <option value="x">X</option>
                        <option value="linkedin">LinkedIn</option>
                        <option value="github">GitHub</option>
                        <option value="spotify">Spotify</option>
                        <option value="website">Website</option>
                      </select>
                      <Input
                        type="url"
                        className="sm:col-span-2"
                        placeholder="https://instagram.com/handle"
                        value={socialUrl}
                        onChange={(e) => setSocialUrl(e.target.value)}
                        required
                      />
                    </div>
                  ) : null}

                  {blockType === "TEXT" ? (
                    <>
                      <Input
                        placeholder="Optional heading"
                        value={blockTitle}
                        onChange={(e) => setBlockTitle(e.target.value)}
                      />
                      <TextArea
                        rows={3}
                        placeholder="Write a short note for visitors..."
                        value={textBody}
                        onChange={(e) => setTextBody(e.target.value)}
                        required
                      />
                    </>
                  ) : null}

                  {blockError ? (
                    <p className="text-sm text-[var(--color-danger)]">{blockError}</p>
                  ) : null}

                  <Button type="submit" disabled={createBlockMutation.isPending}>
                    <Plus className="h-4 w-4" />
                    {createBlockMutation.isPending ? "Saving..." : "Add block"}
                  </Button>
                </form>

                <div className="mt-6 space-y-2.5 border-t border-[var(--color-border)] pt-6">
                  {activeProfile.blocks.length === 0 ? (
                    <p className="text-sm text-[var(--color-ink-secondary)]">
                      No blocks yet. Add your first link above.
                    </p>
                  ) : (
                    activeProfile.blocks.map((block) => (
                      <div
                        key={block.id}
                        className="flex items-center justify-between gap-3 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-canvas)] px-4 py-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <PillBadge>{block.type}</PillBadge>
                            <p className="truncate text-sm font-semibold">
                              {block.title || block.url || "Untitled block"}
                            </p>
                          </div>
                          {block.url ? (
                            <p className="mt-1 truncate text-xs text-[var(--color-ink-secondary)]">
                              {block.url}
                            </p>
                          ) : null}
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label={block.isHidden ? "Show block" : "Hide block"}
                            onClick={() =>
                              toggleBlockMutation.mutate({
                                blockId: block.id,
                                isHidden: !block.isHidden,
                              })
                            }
                          >
                            {block.isHidden ? (
                              <EyeOff className="h-4 w-4 text-[var(--color-ink-secondary)]" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            aria-label="Delete block"
                            onClick={() => deleteBlockMutation.mutate({ blockId: block.id })}
                          >
                            <Trash2 className="h-4 w-4 text-[var(--color-danger)]" />
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </Card>
            ) : null}
          </div>

          <div className="lg:sticky lg:top-24 lg:col-span-5">
            <Card className="overflow-hidden shadow-[var(--shadow-elevated)]">
              <div className="flex items-center justify-between border-b border-[var(--color-border)] bg-[var(--color-canvas)] px-5 py-3.5">
                <span className="text-xs font-semibold uppercase tracking-[0.06em] text-[var(--color-ink-secondary)]">
                  Live preview
                </span>
                {liveProfilePath ? (
                  <a
                    href={liveProfilePath}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--color-brand)] hover:underline"
                  >
                    Open /{activeProfile?.slug}
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                ) : null}
              </div>

              {activeProfile ? (
                <div className="ll-bio-preview-frame">
                  <ProfileRenderer
                    profile={{
                      id: activeProfile.id,
                      slug: activeProfile.slug,
                      displayName: activeProfile.displayName,
                      bio: activeProfile.bio,
                      avatarUrl: null,
                      theme: activeProfile.theme,
                      liteLinkIds: activeProfile.liteLinkIds,
                      showShareButton: activeProfile.settings.showShareButton,
                      showReportLink: activeProfile.settings.showReportLink,
                    }}
                    blocks={activeProfile.blocks}
                    mode={workspaceData?.accessMode ?? "FULL"}
                    appName={appName}
                    publicBaseUrl={publicBaseUrl}
                    liteMaxLinks={liteMaxLinks}
                    isPreview
                  />
                </div>
              ) : (
                <div className="p-12 text-center text-sm text-[var(--color-ink-secondary)]">
                  Create your first profile on the left to preview your live page here.
                </div>
              )}
            </Card>
          </div>
        </div>
      </main>
    </div>
  );
}
