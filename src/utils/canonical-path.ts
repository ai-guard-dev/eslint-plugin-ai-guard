/**
 * One spelling per directory, so paths from different sources can be compared.
 *
 * On Windows the same folder can be written with long names
 * (`C:\Users\VAISHNAVI\...`) or 8.3 short names (`C:\Users\VAISHN~1\...`),
 * which `os.tmpdir()`, `cmd.exe` and some agents use. Git reports the long
 * form, so `path.relative(gitRoot, shortPath)` gives `..\..\VAISHN~1\...` and a
 * file looks outside the repository. `fs.realpathSync.native` expands short
 * names (and resolves symlinks everywhere); the JavaScript `fs.realpathSync`
 * does not expand them.
 *
 * For a path that does not exist (a deleted file in a diff), the nearest
 * existing ancestor is canonicalized and the rest is appended.
 */
import fs from 'fs';
import path from 'path';

export function canonicalPath(p: string): string {
  const abs = path.resolve(p);
  const rest: string[] = [];
  let current = abs;
  for (;;) {
    try {
      const real = fs.realpathSync.native(current);
      return rest.length > 0 ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return abs;
      rest.push(path.basename(current));
      current = parent;
    }
  }
}
