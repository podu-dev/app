const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;

export const cleanText = (raw: unknown): string => (typeof raw === 'string' ? raw.replace(CONTROLS, '').trim() : '');

const ALL_CONTROLS = /[\u0000-\u001f\u007f]/g;

export const cleanSearch = (raw: unknown, max = 100): string => (typeof raw === 'string' ? raw.replace(ALL_CONTROLS, '').trim().slice(0, max) : '');
