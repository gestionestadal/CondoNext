/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  allowedDevOrigins: [
    'ais-dev-l7dbzejcvmuhvimtyk52zr-250845071282.us-east5.run.app',
    'ais-pre-l7dbzejcvmuhvimtyk52zr-250845071282.us-east5.run.app',
    '*.run.app',
    '127.0.0.1',
    'localhost',
  ],
  experimental: {
    serverActions: {
      allowedOrigins: [
        "3000-firebase-studio-1755127519376.cluster-joak5ukfbnbyqspg4tewa33d24.cloudworkstations.dev",
        "ais-dev-l7dbzejcvmuhvimtyk52zr-250845071282.us-east5.run.app",
        "ais-pre-l7dbzejcvmuhvimtyk52zr-250845071282.us-east5.run.app",
        "*.run.app"
      ],
    },
  },
  images: {
    // Permite que las imágenes locales y externas carguen sin restricciones de optimización del servidor
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'firebasestorage.googleapis.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'raw.githubusercontent.com',
        port: '',
        pathname: '/**',
      }
    ],
  },
};

export default nextConfig;
