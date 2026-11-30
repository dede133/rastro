import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTypeScript from 'eslint-config-next/typescript';
import { getNextDistDir } from './src/config/build.ts';

export default defineConfig([
  ...nextVitals,
  ...nextTypeScript,
  globalIgnores(['.next/**', `${getNextDistDir()}/**`, 'out/**', 'dist/**', 'next-env.d.ts', 'data/**']),
]);
