/** C0 control characters other than tab (U+0009), newline (U+000A) and carriage return (U+000D). */
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

/**
 * Free text from a person (reasons, notes, report details), ready for the length rules and the database: C0 control
 * characters other than tab, newline and CR are dropped (Postgres text and jsonb can't hold NUL, and the rest has no
 * use in a note), then the ends are trimmed. Anything that isn't a string reads as ''.
 */
export const cleanText = (raw: unknown): string => (typeof raw === 'string' ? raw.replace(CONTROLS, '').trim() : '');

/** Every C0 control character and DEL. */
const ALL_CONTROLS = /[\u0000-\u001f\u007f]/g;

/**
 * A search box's text from the URL (admin lists): every control character is dropped (a NUL would make Postgres
 * refuse the ILIKE and fail the page), the ends are trimmed and the result is capped at `max` characters. Anything
 * that isn't a string reads as ''.
 */
export const cleanSearch = (raw: unknown, max = 100): string => (typeof raw === 'string' ? raw.replace(ALL_CONTROLS, '').trim().slice(0, max) : '');
