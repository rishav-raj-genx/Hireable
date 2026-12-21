const path = require('node:path') as typeof import('node:path');

module.exports = {
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: { '@': path.resolve(__dirname, '.') } },
  test: { environment: 'jsdom', css: true, setupFiles: ['./vitest.setup.ts'], include: ['tests/**/*.test.ts'] },
};
