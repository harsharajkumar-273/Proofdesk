// The server names the built book's start page (it differs between books:
// a modern PreTeXt book starts at index.html, legacy ILA at overview.html).
// Accept only a plain relative path so the value cannot point the frame elsewhere.
const SAFE_ENTRY = /^[A-Za-z0-9_][A-Za-z0-9_./-]*\.html$/;

export const demoEntryFile = (entryFile: unknown): string =>
  typeof entryFile === 'string' && SAFE_ENTRY.test(entryFile) && !entryFile.split('/').includes('..')
    ? entryFile
    : 'index.html';
