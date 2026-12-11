import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"
import { toast } from "sonner"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Standard display reference for an entity: `type_name:entity_id`.
 * Falls back to `#<numeric id>` (or the bare entity id) when parts are missing.
 */
export function formatEntityRef(entity: { entity_id?: string | null; type_name?: string | null; id?: number | null }): string {
  const idPart = entity.entity_id ?? (entity.id != null ? `#${entity.id}` : '');
  const typePart = entity.type_name ? `${entity.type_name}:` : '';
  return `${typePart}${idPart}`;
}

/** Sanitize a string so it can be used as a file name base. */
export function sanitizeFilenameBase(name: string): string {
  return name.replace(/[^a-zA-Z0-9\\-_]/g, '_').slice(0, 50);
}

/** Trigger a markdown download with a sanitized filename and a success toast. */
export function downloadMarkdown(markdown: string, title: string) {
  const date = new Date().toISOString().split('T')[0];
  const filename = `${sanitizeFilenameBase(title)}-${date}.md`;
  const blob = new Blob([markdown], { type: 'text/markdown' });
  downloadBlob(blob, filename);
  toast.success(`Downloaded as ${filename}`);
}

/** Trigger a file download from a Blob and a sanitized filename. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  // Defer cleanup so the click has time to register in all browsers.
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 0);
}
