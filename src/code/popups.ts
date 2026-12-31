// The popups about a lesson's language. Only their words: src/programs.ts shows them and
// does what the learner chooses.
import { languageName, languageNames } from '../../shared/languages';
import type { Dialog } from '../../shared/messages';
import type { Download, Toolchain } from './common';

type Wanted = Pick<Toolchain, 'languages' | 'programs' | 'needs' | 'site'>;

/** Writes a size in MB for people to read. */
function size(mb: number): string {
  return mb >= 1000 ? `${(mb / 1000).toFixed(1)} GB` : `${mb} MB`;
}

/** Writes how much some downloads are together. */
function downloadSize(downloads: Download[]): string {
  return size(downloads.reduce((sum, d) => sum + d.mb, 0));
}

/** Describes a language's downloads: their size, also on the disk, and where they're from. The last one is its own. */
function describeDownloads(chain: Wanted, name: string, downloads: Download[]): string {
  const own = downloads[downloads.length - 1];
  const other = downloads.length > 1 ? ` It comes with ${languageName(chain.needs!)}, which ${name} needs (${downloads[0].from}).` : '';
  const disk = own.disk ? `, and ${size(downloads.reduce((sum, d) => sum + (d.disk ?? d.mb), 0))} on your disk` : '';
  return `about ${downloadSize(downloads)}, only once${disk} (${own.from}).${other} Later videos in ${languageNames(chain.languages)} use it too.`;
}

/**
 * Asks how to get a language that isn't on this PC. `downloads` are the ones it takes, if any. `problem` says why the last
 * try didn't work.
 */
export function languageDialog(chain: Wanted, downloads: Download[], name: string, use: 'lesson' | 'run', problem?: string): Dialog {
  const download = downloads.length > 0;
  const why = use === 'lesson' ? `This video uses ${name}, which isn’t on this PC. Learn to Code needs it to check the lesson’s code for mistakes, and to run your programs.` : `${name} isn’t on this PC. Learn to Code needs it to run your programs.`;
  return {
    id: 'language',
    title: problem ? `${name} isn’t ready yet` : use === 'lesson' ? `Get ${name} for this lesson?` : `Get ${name} to run this program?`,
    body: problem ?? why,
    items: [
      download
        ? { title: `Download ${name}:`, detail: describeDownloads(chain, name, downloads) }
        : { title: `Get ${name}`, detail: `from ${chain.site}, then click Try Again.` },
      { title: 'I already have it:', detail: `choose its program on this PC, such as ${chain.programs[0]}. Learn to Code uses that one from now on.` },
    ],
    choices: [
      download ? { id: 'download', label: `Download ${name}`, primary: true } : { id: 'again', label: 'Try Again', primary: true },
      { id: 'connect', label: 'I already have it…' },
      { id: 'cancel', label: 'Cancel' },
      ...(use === 'lesson' ? [{ id: 'without', label: 'Build without it', minor: true }] : []),
    ],
    dismiss: 'cancel',
  };
}

/** Warns before a lesson is built without its language: what goes wrong then, and how little it takes to avoid that. */
export function withoutDialog(downloads: Download[], name: string): Dialog {
  const download = downloads.length > 0;
  return {
    id: 'language-without',
    alert: true,
    title: `Build without ${name}?`,
    body: `Don’t do this if you can avoid it. Without ${name}:`,
    items: [
      { title: 'Your lesson can have mistakes in its code.', detail: 'Nothing checks that the code works. When something goes wrong, you won’t know if the mistake is yours or the lesson’s.' },
      { title: 'You can’t run your program.', detail: `You type all of it, but the Run button needs ${name} too.` },
      { title: `Getting ${name} later doesn’t fix this lesson.`, detail: 'You’d have to build the lesson again, which uses more of your Claude plan.' },
    ],
    note: `${name} is free${download ? `, takes about ${downloadSize(downloads)}, and you only download it once` : ''}. We strongly recommend getting it first.`,
    choices: [
      download ? { id: 'download', label: `Download ${name} instead`, primary: true } : { id: 'back', label: 'Go back', primary: true },
      { id: 'anyway', label: 'Build without it anyway', danger: true },
    ],
    dismiss: 'back',
  };
}

/** Asks before the first run of a program from a lesson that wasn't built on this PC. */
export function runDialog(): Dialog {
  return {
    id: 'run',
    title: 'Run this program?',
    body: 'This lesson wasn’t built on this PC, so someone else may have made its code. A program can do anything you can, such as read, change or delete your files. Only run it if you trust the person who gave you the lesson.',
    choices: [
      { id: 'cancel', label: 'Don’t run it', primary: true },
      { id: 'run', label: 'Run it', danger: true },
    ],
    dismiss: 'cancel',
  };
}
