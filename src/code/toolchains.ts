// Every language with a code check and Run.
import { c, csharp, dart, go, java, kotlin, rust } from './compiled';
import type { Toolchain } from './common';
import { bash, julia, lua, php, powershell, python, r, ruby, sql, typescript } from './scripts';

export const TOOLCHAINS: readonly Toolchain[] = [python, typescript, sql, powershell, bash, c, java, csharp, go, php, ruby, lua, rust, kotlin, r, julia, dart];

/** Returns what checks and runs a language, or undefined for one that Learn to Code only teaches. */
export function toolchainOf(language: string): Toolchain | undefined {
  return TOOLCHAINS.find((t) => t.languages.includes(language) || t.alsoRuns?.includes(language));
}
