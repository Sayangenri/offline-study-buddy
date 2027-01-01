// Where a student's notes are kept: one small file in this browser's private storage. Nothing is uploaded.
import { cutPassages } from './notes.js';

const FILE = 'study-notes.json';
let notes = []; // { id, name, pages }
let passages = [];

const refresh = () => { passages = notes.flatMap((note) => cutPassages(note.name, note.pages)); };

async function save() {
  const folder = await navigator.storage.getDirectory();
  const writer = await (await folder.getFileHandle(FILE, { create: true })).createWritable();
  await writer.write(JSON.stringify(notes));
  await writer.close();
}

export async function openLibrary() {
  try {
    const folder = await navigator.storage.getDirectory();
    notes = JSON.parse(await (await (await folder.getFileHandle(FILE)).getFile()).text());
  } catch (error) {
    if (error.name !== 'NotFoundError') console.warn('Could not read the saved notes:', error);
  }
  refresh();
}

export const allNotes = () => notes;
export const allPassages = () => passages;

export async function addNote(name, pages) {
  if (!pages.some((page) => /\p{L}{2}/u.test(page))) {
    throw new Error(`There is no text in ${name}. If it is a scan or a photo, this app can’t read it yet.`);
  }
  notes = [...notes.filter((note) => note.name !== name), { id: crypto.randomUUID(), name, pages }];
  refresh();
  await save();
}

export async function removeNote(id) {
  notes = notes.filter((note) => note.id !== id);
  refresh();
  await save();
}

/** Page texts of a PDF or text file. */
export async function readFile(file, onPage) {
  if (/\.(txt|md)$/i.test(file.name) || file.type.startsWith('text/')) return [await file.text()];
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') {
    throw new Error(`${file.name} isn’t a PDF or a text file. Save it as a PDF first.`);
  }
  // The older-browser build, because the phones this is for may not be new.
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.min.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      onPage(number, pdf.numPages);
      const { items } = await (await pdf.getPage(number)).getTextContent();
      pages.push(items.map((item) => (item.str ?? '') + (item.hasEOL ? '\n' : '')).join(''));
    }
    return pages;
  } catch (error) {
    throw new Error(error.name === 'PasswordException' ? `${file.name} is locked with a password.` : `${file.name} could not be read.`, { cause: error });
  } finally {
    await task.destroy();
  }
}
