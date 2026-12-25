import path from 'path';
import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'index.html'),
        staff: path.resolve(__dirname, 'staff.html'),
        admin: path.resolve(__dirname, 'admin.html'),
      },
    },
  },
});
