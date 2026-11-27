// Whether `child` is `parent` itself or lies inside it. Compares path segments, never raw text:
// a name such as "..notes" is inside, while "..", "../x" and a path on another drive are not.
import path from 'node:path';

export function isWithin(parent, child, { self = true } = {}) {
  const rel = path.relative(parent, child);
  if (rel === '') return self;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}
