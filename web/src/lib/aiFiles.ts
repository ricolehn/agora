// What the AI chat can do on this server, and the pictures and PDFs a question takes along (DRAGON BONE CATACOMBS).
// Pure functions, tested in tests/frontend.test.js.

/** Which files a question may take along (sizes in bytes). */
export interface AiFileLimits {
    /** The model reads pictures. */
    images: boolean;
    /** The model reads PDFs. */
    pdf: boolean;
    perQuestion: number;
    imageBytes: number;
    pdfBytes: number;
    /** All files of a question together. */
    totalBytes: number;
}
/** The assistant of this server: whether it is on, stores the conversations and takes files (null: none). */
export interface AiStatus {
    enabled: boolean;
    conversations: boolean;
    files: AiFileLimits | null;
}
export const NO_AI: AiStatus = { enabled: false, conversations: false, files: null };

const MB = 1024 * 1024;
const positive = (value: unknown, fallback: number) => (typeof value === 'number' && value > 0 ? value : fallback);

/** The answer of GET /api/admin/ai-status. Servers of earlier versions say only whether the assistant is on: the chat
 *  then is the one they know, without stored conversations and files. */
export function aiStatusOf(answer: unknown): AiStatus {
    const { enabled, conversations, files } = (answer || {}) as Record<string, unknown>;
    const allowed = files && typeof files === 'object' ? (files as Record<string, unknown>) : null;
    const images = allowed?.images === true;
    const pdf = allowed?.pdf === true;
    return {
        enabled: enabled === true,
        conversations: conversations === true,
        files: allowed && (images || pdf) ? {
            images,
            pdf,
            perQuestion: positive(allowed.perQuestion, 5),
            imageBytes: positive(allowed.imageBytes, 7 * MB),
            pdfBytes: positive(allowed.pdfBytes, 20 * MB),
            totalBytes: positive(allowed.totalBytes, 20 * MB)
        } : null
    };
}

export type AiFileKind = 'image' | 'pdf';

/** What a chosen file is to the chat: a picture, a PDF, or nothing it takes (null). Some files come without a type (an
 *  iPhone's HEIC on Windows): then their name says it. */
export function aiFileKind(file: { name?: string; type?: string }): AiFileKind | null {
    const type = (file.type || '').toLowerCase();
    const name = file.name || '';
    if (type === 'application/pdf' || (!type && /\.pdf$/i.test(name))) return 'pdf';
    if (type.startsWith('image/') || (!type && /\.(?:hei[cf]|jpe?g|png|webp|gif|avif|bmp)$/i.test(name))) return 'image';
    return null;
}

/** The size of a picture made smaller until neither side is longer than [side] (never larger than it is). */
export function fitInside(width: number, height: number, side: number): { width: number; height: number } {
    const scale = Math.min(1, side / Math.max(width, height, 1));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Which file types the chooser offers. */
export const acceptedFiles = (limits: Pick<AiFileLimits, 'images' | 'pdf'>): string =>
    [limits.images ? 'image/*,.heic,.heif' : '', limits.pdf ? 'application/pdf,.pdf' : ''].filter(Boolean).join(',');

/** When a conversation went on last, for the list: 'today', 'yesterday', this 'year' or 'earlier'. */
export function daysAgo(then: Date, now: Date): 'today' | 'yesterday' | 'year' | 'earlier' {
    if (then.toDateString() === now.toDateString()) return 'today';
    if (then.toDateString() === new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString()) return 'yesterday';
    return then.getFullYear() === now.getFullYear() ? 'year' : 'earlier';
}
