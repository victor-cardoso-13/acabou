import { defineConfig } from 'vitest/config';

// Configuração própria: sem ela o Vitest subiria até o vite.config.ts do app.
export default defineConfig({ test: { include: ['testes/**/*.test.ts'] } });
