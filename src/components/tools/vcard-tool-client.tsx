"use client";

import { Check, Copy, Download, Mail, MapPin, Phone, Globe } from "lucide-react";
import { useState } from "react";
import { Button, Card, Input, PillBadge, TextArea } from "@/components/ui/primitives";
import { buildVcardContent } from "@/lib/renderer/vcard";
import { getInitials } from "@/lib/renderer/view-model";

export function VcardToolClient({
  publicBaseUrl,
}: {
  publicBaseUrl: string;
}) {
  const [fullName, setFullName] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [organization, setOrganization] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState(false);

  const effectiveName = fullName.trim() || "Your Name";
  const slugSafe =
    effectiveName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "contact";

  const vcfContent = buildVcardContent({
    slug: slugSafe,
    displayName: effectiveName,
    bio: note.trim() || undefined,
    profileUrl: website.trim() || publicBaseUrl,
    config: {
      enabled: true,
      fullName: effectiveName,
      jobTitle: jobTitle.trim() || undefined,
      organization: organization.trim() || undefined,
      phone: phone.trim() || undefined,
      email: email.trim() || undefined,
      website: website.trim() || undefined,
      location: location.trim() || undefined,
      note: note.trim() || undefined,
    },
  });

  function handleDownload() {
    const blob = new Blob([vcfContent], { type: "text/vcard;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${slugSafe}.vcf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(vcfContent);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="grid gap-8 lg:grid-cols-12">
      <Card className="space-y-4 p-6 sm:p-7 lg:col-span-7">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label
              htmlFor="vcard-full-name"
              className="mb-1.5 block text-sm font-semibold text-[var(--color-ink)]"
            >
              Full name
            </label>
            <Input
              id="vcard-full-name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Your full name"
            />
          </div>

          <div>
            <label
              htmlFor="vcard-job-title"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Role / Job title
            </label>
            <Input
              id="vcard-job-title"
              value={jobTitle}
              onChange={(e) => setJobTitle(e.target.value)}
              placeholder="Role or job title"
            />
          </div>

          <div>
            <label
              htmlFor="vcard-org"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Company / Studio
            </label>
            <Input
              id="vcard-org"
              value={organization}
              onChange={(e) => setOrganization(e.target.value)}
              placeholder="Company or studio"
            />
          </div>

          <div>
            <label
              htmlFor="vcard-phone"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Phone number
            </label>
            <Input
              id="vcard-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+1 555 0100"
            />
          </div>

          <div>
            <label
              htmlFor="vcard-email"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Email address
            </label>
            <Input
              id="vcard-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </div>

          <div>
            <label
              htmlFor="vcard-website"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Website or bio link
            </label>
            <Input
              id="vcard-website"
              type="url"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              placeholder={publicBaseUrl}
            />
          </div>

          <div>
            <label
              htmlFor="vcard-location"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              City / Location
            </label>
            <Input
              id="vcard-location"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="City, Country"
            />
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="vcard-note"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-[var(--color-ink-secondary)]"
            >
              Note / Short bio
            </label>
            <TextArea
              id="vcard-note"
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Short bio or contact note"
            />
          </div>
        </div>

        <p className="text-xs text-[var(--color-ink-tertiary)]">
          Generated 100% locally in your browser using RFC 6350 / vCard 3.0 formatting. None of your
          contact details leave your device.
        </p>
      </Card>

      <Card className="flex flex-col justify-between gap-5 p-6 sm:p-7 lg:col-span-5">
        <div className="space-y-5">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold text-[var(--color-ink)]">Contact card preview</span>
            <PillBadge tone="neutral">vCard 3.0 (.vcf)</PillBadge>
          </div>

          <div className="rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-5">
            <div className="flex items-center gap-4">
              <div className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-[var(--color-brand-tint)] text-base font-bold text-[var(--color-brand-active)]">
                {getInitials(effectiveName)}
              </div>
              <div className="min-w-0">
                <p className="truncate text-base font-bold text-[var(--color-ink)]">
                  {effectiveName}
                </p>
                <p className="truncate text-xs text-[var(--color-ink-secondary)]">
                  {[jobTitle.trim(), organization.trim()].filter(Boolean).join(" · ") ||
                    "Role & organization"}
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-2 border-t border-[var(--color-border)] pt-4 text-xs text-[var(--color-ink-secondary)]">
              {phone.trim() ? (
                <div className="flex items-center gap-2">
                  <Phone className="h-3.5 w-3.5 shrink-0 text-[var(--color-brand)]" />
                  <span className="truncate">{phone.trim()}</span>
                </div>
              ) : null}
              {email.trim() ? (
                <div className="flex items-center gap-2">
                  <Mail className="h-3.5 w-3.5 shrink-0 text-[var(--color-brand)]" />
                  <span className="truncate">{email.trim()}</span>
                </div>
              ) : null}
              {website.trim() ? (
                <div className="flex items-center gap-2">
                  <Globe className="h-3.5 w-3.5 shrink-0 text-[var(--color-brand)]" />
                  <span className="truncate">{website.trim()}</span>
                </div>
              ) : null}
              {location.trim() ? (
                <div className="flex items-center gap-2">
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-[var(--color-brand)]" />
                  <span className="truncate">{location.trim()}</span>
                </div>
              ) : null}
              {!phone.trim() && !email.trim() && !website.trim() && !location.trim() ? (
                <p className="text-[var(--color-ink-tertiary)]">
                  Add your phone, email, or website to preview card details.
                </p>
              ) : null}
            </div>
          </div>

          <details className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-canvas)] px-3.5 py-2.5">
            <summary className="cursor-pointer text-xs font-semibold text-[var(--color-ink-secondary)]">
              Inspect raw .vcf output
            </summary>
            <pre
              data-testid="vcard-raw-output"
              className="mt-2.5 overflow-x-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-[var(--color-ink-secondary)]"
            >
              {vcfContent}
            </pre>
          </details>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <Button type="button" onClick={handleDownload}>
            <Download className="h-4 w-4" />
            Download .vcf
          </Button>
          <Button type="button" variant="secondary" onClick={handleCopy}>
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            {copied ? "Copied" : "Copy vCard"}
          </Button>
        </div>
      </Card>
    </div>
  );
}
