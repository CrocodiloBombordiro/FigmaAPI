// Keep persisted paths portable and reject traversal before touching the filesystem.
export function isSafeRelativePath(path: string): boolean {
  if (!path || path.includes('\\') || /[\p{Cc}<>:"|?*]/u.test(path) || path.startsWith('/'))
    return false;
  return path
    .split('/')
    .every(
      (segment) =>
        segment !== '' &&
        segment !== '.' &&
        segment !== '..' &&
        !/[. ]$/.test(segment) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment),
    );
}

export function hasPortableNameLengths(path: string): boolean {
  return path.split('/').every((segment) => Buffer.byteLength(segment, 'utf8') <= 255);
}

export function pathKey(path: string): string {
  return path.toLowerCase();
}

export function indexDirectoryCasing(
  directories: readonly string[],
  filePaths: readonly string[],
): ReadonlyMap<string, string | null> {
  const casing = new Map<string, string | null>();
  const add = (path: string) => {
    const key = pathKey(path);
    const existing = casing.get(key);
    casing.set(key, existing === undefined || existing === path ? path : null);
  };
  directories.forEach(add);
  for (const path of filePaths) parentDirectories(path).forEach(add);
  return casing;
}

export function hasDirectoryCaseConflict(
  path: string,
  casing: ReadonlyMap<string, string | null>,
): boolean {
  return parentDirectories(path).some((directory) => {
    const existing = casing.get(pathKey(directory));
    return existing !== undefined && existing !== directory;
  });
}

function parentDirectories(path: string): string[] {
  const directories: string[] = [];
  for (let end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1)) {
    directories.push(path.slice(0, end));
  }
  return directories;
}
