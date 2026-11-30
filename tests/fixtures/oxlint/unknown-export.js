// no-unknown-export: Node's fs has existsSync, not existSync (checked in JavaScript files only).
import { existSync } from 'node:fs';

export const checkFile = (p) => existSync(p);
