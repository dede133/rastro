// Shared by Next and server-side storage validation, including custom distDir.
export function getNextDistDir(): string {
  return process.env.NEXT_DIST_DIR ?? '.next';
}
