import type { NextConfig } from 'next';
import { getNextDistDir } from './src/config/build.ts';

const nextConfig: NextConfig = {
  distDir: getNextDistDir(),
  poweredByHeader: false,
  turbopack: { root: process.cwd() },
};

export default nextConfig;
