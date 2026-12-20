import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import { readCommunityLedger } from './scripts/check-community';
import { communitySummary } from './src/lib/community-submissions';

export default defineConfig({
  server: { allowedHosts: ['terminal.local'] },
  // Validate even on direct Vite builds. Never import the raw ledger into the client.
  define: {
    __COMMUNITY_QUOTES__: JSON.stringify(readCommunityLedger().submissions.map(communitySummary)),
  },
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
});
